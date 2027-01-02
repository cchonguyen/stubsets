import { handleAsNodeRequest } from 'cloudflare:node';
import { settledOnce } from '../src/server/settledOnce';
import { createApiApp, healthStatus } from '../src/server/app';
import { PipelineDeps, isRequeueTime, requeueFailedResolveArtists } from '../src/server/lineup/pipeline';
import { createDeps, createStore } from '../src/server/lineup/service';
import { withR2ResponseCache } from '../src/server/lineup/responseCache';
import { withR2DocumentStorage } from '../src/server/lineup/documentStorage';
import { startTrace } from '../src/server/telemetry/trace';
import { runCanonBackfill } from '../src/server/canon/backfill';
import { recheckProvisionalEditions } from '../src/server/canon/autoVerifyRun';
import { backfillEntities, backfillVenuePlaces } from '../src/server/entities/linkingStore';
import { frontDoor, isSignedIn } from '../src/server/share/door';
import { accessConfigFromEnv } from '../src/server/share/access';
import { movedHostRedirect } from '../src/server/site/publicPaths';
import { isRetentionTime, runRetention } from '../src/server/events/retention';
import { accessGateFromEnv, multiUserFromEnv, workerSettings } from '../src/server/auth/config';
import { supabaseMemberDirectory, supabaseMemberStores } from '../src/server/auth/members';
import { MEMBER_BACKFILL_OVERRIDE_SETTING, overrideActive, runMemberBackfill } from '../src/server/canon/memberBackfill';
import { dedupeProvisionalEditions } from '../src/server/canon/dedupeProvisional';
import { getSupabaseClient } from '../src/server/supabase';
import { createEmailNotifier, isDigestTime } from '../src/server/email/notifier';
import { resendFromEnv } from '../src/server/email/sender';
import { supabaseEmailPreferences } from '../src/server/email/store';
import { unsubscribeSecretFromEnv } from '../src/server/email/unsubscribe';
import { redactSecrets } from '../src/server/lineup/http';
import type { EventsRunner } from '../src/server/events/routes';
import { defaultFinders } from '../src/server/events/details';
import { membersResearchOn, RESEARCH_BUDGET_USED_CEILING, RESEARCH_MEMBERS_SETTING, runResearchBackfill } from '../src/server/events/backfillResearch';
import { currentBudget, makeBudget, runReserved, runWithBudget } from '../src/server/lineup/budget';
import { runAutoLink } from '../src/server/canon/autoLink';
import { handlePortraitAssetRequest } from '../src/server/portraits/routes';
import { createR2PortraitStorage } from '../src/server/portraits/storage';
import { handleLogoAssetRequest } from '../src/server/logos/routes';
import { createR2LogoStorage } from '../src/server/logos/storage';
import { enqueuePortraitResolution } from '../src/server/portraits/job';
import { parseDailyBudget } from '../src/server/portraits/spotify';
import type { PortraitImagesBinding } from '../src/server/portraits/resize';
import { handleWorkerFetch } from '../src/server/worker/fetchHandler';
import { handleQueueMessage, type LookupMessage } from '../src/server/worker/queueHandler';

// Cloudflare Worker entry. Static files are served from ./dist by Workers
// static assets (wrangler.jsonc); only /api/*, the share page (/s/*) and the
// pages listed in run_worker_first reach this code. frontDoor runs first: it
// answers share page paths and old app addresses itself and, once
// ACCESS_TEAM_DOMAIN and ACCESS_AUD are set, refuses any request that is not a
// public page without a valid Cloudflare Access token. Pages the Worker lets
// through are served from the static assets (ASSETS), and /api goes to Express.
//
// There is no long-lived process, so the Node LookupWorker is replaced by:
// - a Queue: "start" and "try now" send the job id, and the consumer runs it;
// - a Cron Trigger: every minute, jobs that are due (queued or past their
//   quota pause, or cut off while running) are sent to the queue. Duplicate
//   messages are harmless because runJob skips a job that is no longer
//   queued or waiting.
// Each message runs one stage and sends the job back to the queue for the
// next, so every invocation stays within the Workers subrequest limit.

interface Env {
  LOOKUP_QUEUE?: Queue<LookupMessage>;
  ASSETS: Fetcher;
  PORTRAITS_BUCKET?: R2Bucket;
  IMAGES?: ImagesBinding;
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_CLIENT_SECRET?: string;
  SPOTIFY_PORTRAIT_DAILY_BUDGET?: string;
}

const PORT = 8080;

// Built once per isolate. process.env is populated from vars and secrets by
// nodejs_compat. A failed start is retried on the next request. With
// multi-user on, a job whose member is blocked or removed is parked (runJob).
// Only finished values are shared between requests (settledOnce), never a
// promise another request is still running.
const depsOnce = settledOnce(async (env: Env): Promise<PipelineDeps> => {
  const rawStore = await createStore({ requireSupabase: true });
  const store = env.PORTRAITS_BUCKET
    ? withR2DocumentStorage(withR2ResponseCache(rawStore, env.PORTRAITS_BUCKET), env.PORTRAITS_BUCKET)
    : rawStore;
  const deps = await createDeps(store);
  const settings = workerSettings(env as unknown as Record<string, unknown>, process.env);
  const portraitDeps: Partial<PipelineDeps> = {
    portraitStorage: env.PORTRAITS_BUCKET ? createR2PortraitStorage(env.PORTRAITS_BUCKET) : null,
    portraitImages: (env.IMAGES as unknown as PortraitImagesBinding) ?? null,
    spotifyClientId: (env.SPOTIFY_CLIENT_ID ?? settings.SPOTIFY_CLIENT_ID)?.trim() || undefined,
    spotifyClientSecret: (env.SPOTIFY_CLIENT_SECRET ?? settings.SPOTIFY_CLIENT_SECRET)?.trim() || undefined,
    spotifyDailyBudget: parseDailyBudget(env.SPOTIFY_PORTRAIT_DAILY_BUDGET ?? settings.SPOTIFY_PORTRAIT_DAILY_BUDGET),
    // createDeps already wraps fetcher in cachingFetcher when SOURCE_CACHE=on.
    portraitCacheResponses: process.env.SOURCE_CACHE !== 'on',
  };
  if (settings.MULTI_USER?.trim().toLowerCase() !== 'on') return { ...deps, ...portraitDeps };
  const members = supabaseMemberStores(getSupabaseClient()!);
  return { ...deps, ...portraitDeps, hasActiveUser: (userId: string) => members.hasActiveUser(userId) };
});
const getDeps = (env: Env): Promise<PipelineDeps> => depsOnce.get(env);

const serverOnce = settledOnce(async (env: Env): Promise<void> => {
    const deps = await getDeps(env);
    // Who may use /api (src/server/auth/config.ts). Read from the bindings as
    // well as the process environment, so MULTI_USER cannot be on in one and
    // missing from the other. Anything that cannot be read is closed, not open.
    const settings = workerSettings(env as unknown as Record<string, unknown>, process.env);
    const gate = accessGateFromEnv(settings, () => supabaseMemberStores(getSupabaseClient()!));
    const runner: EventsRunner = {
      kick: async (jobId, force) => {
        await env.LOOKUP_QUEUE?.send({ jobId, force });
      },
      // Stage 1 research for a saved event runs from the queue (rungs 1 to 3, no reader model).
      kickResearch: async (eventId, actor) => {
        await env.LOOKUP_QUEUE?.send({ type: 'research', eventId, userId: actor?.userId, role: actor?.role });
      },
    };
    const app = createApiApp(deps, runner, gate, undefined, {
      portraitStorage: deps.portraitStorage,
      portraitImages: deps.portraitImages,
      logoStorage: env.PORTRAITS_BUCKET ? createR2LogoStorage(env.PORTRAITS_BUCKET) : null,
      spotifyClientId: deps.spotifyClientId,
      spotifyClientSecret: deps.spotifyClientSecret,
      spotifyDailyBudget: deps.spotifyDailyBudget,
      kickPortraits: async (jobId) => {
        await env.LOOKUP_QUEUE?.send({ type: 'lookup', jobId });
      },
    });
    await new Promise<void>((resolve, reject) => {
      let started = false;
      const server = app.listen(PORT, () => {
        started = true;
        resolve();
      });
      server.on('error', (err) => {
        serverOnce.reset();
        try { server.close(); } catch {}
        if (!started) reject(err);
        else console.error('Server runtime error:', err);
      });
    });
});
const ensureServer = (env: Env): Promise<void> => serverOnce.get(env);

// The Cron Trigger's work (scheduled below), run inside one subrequest budget.
async function runCron(env: Env): Promise<void> {
  const deps = await getDeps(env);
  // Once, after 0014: point events saved before it at their records. Not with
  // multi-user on: each member's saves link into their own records, and this
  // global pass would link everyone's events into the old shared tables.
  try {
    if (!multiUserFromEnv(workerSettings(env as unknown as Record<string, unknown>, process.env))) {
      const done = await backfillEntities(deps.store);
      if (done) console.log(`Entity backfill: ${done.events} events, ${done.entities} records, ${done.aliases} aliases.`);
      // The next minute: venues whose events share one city are put in it.
      else {
        const venues = await backfillVenuePlaces(deps.store);
        if (venues) console.log(`Venue places: ${venues.venues} venues, ${venues.events} events.`);
      }
    }
  } catch (err) {
    console.error('Entity backfill failed:', err instanceof Error ? err.message : String(err));
  }
  // Once a day, at 03:00 UTC: erase trash past 90 days and Log rows past a year.
  const now = deps.now();
  if (isRetentionTime(now)) {
    try {
      const purged = await runRetention(deps.store, now);
      console.log(`Retention: ${purged.events} deleted shows, ${purged.activity} log rows, ${purged.cache} cached responses erased.`);
    } catch (err) {
      console.error('Retention failed:', err instanceof Error ? err.message : String(err));
    }
  }
  // Daily (05:00 UTC): re-check a few provisional editions for verification, owner only (docs/specs/verify-by-default.md).
  if (now.getUTCHours() === 5 && now.getUTCMinutes() === 0) {
    try {
      let store: typeof deps.store | null = deps.store;
      if (multiUserFromEnv(workerSettings(env as unknown as Record<string, unknown>, process.env))) {
        const ownerId = await deps.store.ownerUserId?.();
        store = ownerId && deps.store.forUser ? deps.store.forUser({ userId: ownerId, role: 'owner' }) : null;
      }
      const recheck = store ? await recheckProvisionalEditions(store, { now }) : null;
      if (recheck && (recheck.verified.length > 0 || recheck.checked > 0)) {
        console.log(`Re-check provisional: ${recheck.checked} checked, ${recheck.verified.length} verified.`);
      }
    } catch (err) {
      console.error('Re-check provisional failed:', err instanceof Error ? err.message : String(err));
    }
  }
  // Once a day, at 16:00 UTC (8:00 AM PST): send at most 1 digest email of new access requests to the owner.
  const settings = workerSettings(env as unknown as Record<string, unknown>, process.env);
  if (isDigestTime(now) && multiUserFromEnv(settings)) {
    try {
      const db = getSupabaseClient();
      if (db) {
        const stores = supabaseMemberStores(db);
        const notifier = createEmailNotifier({
          sender: resendFromEnv(settings),
          prefs: stores,
          requests: stores,
          ownerEmail: settings.OWNER_EMAIL ?? null,
          secret: unsubscribeSecretFromEnv(settings),
          now: () => now,
        });
        const digest = await notifier.runDigest(now);
        if (digest.sent) console.log(`Request digest: sent (${digest.count} new requests).`);
      }
    } catch (err) {
      console.error('Request digest failed:', err instanceof Error ? err.message : String(err));
    }
  }
  // Daily (04:00 UTC): put artist-resolution jobs that failed on a MusicBrainz 503 back to waiting. Idempotent (log marker).
  if (now.getUTCHours() === 4 && isRequeueTime(now)) {
    try {
      const ids = await requeueFailedResolveArtists(deps);
      if (ids.length) console.log(`Re-queued ${ids.length} artist-resolution job(s) that failed on a MusicBrainz 503.`);
    } catch (err) {
      console.error('Artist-resolution re-queue failed:', err instanceof Error ? err.message : String(err));
    }
  }
  // Runs before the owner backfill: that backfill spends the whole subrequest budget every minute, so a
  // member backfill placed after it never got a call through.
  // Backfill provisional shared editions from members' existing dated events (accepted notice v2 only),
  // a few per run, cursor per member in that member's settings. Multi-user only; counts are all that is logged.
  try {
    // Daily (03:30 UTC): staggered on the 30-minute cron grid to keep idle DB load minimal.
    const db = multiUserFromEnv(settings) && now.getUTCHours() === 3 && now.getUTCMinutes() === 30 ? getSupabaseClient() : null;
    if (db) {
      const members = await supabaseMemberDirectory(db).listMembers();
      const trace = startTrace('backfill');
      const overrideValue = await deps.store.getSetting<{ until?: string }>(MEMBER_BACKFILL_OVERRIDE_SETTING);
      const anyNotice = overrideActive(overrideValue, now);
      // Duplicate provisional editions first (KREAM incident): one key, one edition, before the backfill adds more.
      try {
        const dedupe = await dedupeProvisionalEditions(deps.store);
        if (dedupe) console.log(`Provisional duplicates: ${JSON.stringify(dedupe)}`);
      } catch (err) {
        console.error('Provisional dedupe failed:', err instanceof Error ? err.message : String(err));
      }
      const report = await runMemberBackfill(deps.store, members, { anyNotice });
      const b = currentBudget();
      if (report) {
        console.log(`Member backfill (notice override ${anyNotice ? 'on' : 'off'}): ${JSON.stringify(report)}`);
        trace.step('member_backfill', { ...report });
        if (b) trace.subrequests(b.used);
        await trace.finish(deps.store); // +1 subrequest, only when the run did something
      } else if (anyNotice) {
        // While the override is on, a run that did nothing still leaves counts (no ids) so the cause shows.
        const walkable = members.filter((m) => m.role !== 'owner' && !m.blocked && m.userId).length;
        const detail = { listed: members.length, walkable, budgetUsed: b?.used ?? -1, budgetLimit: b?.limit ?? -1 };
        console.log(`Member backfill idle: ${JSON.stringify(detail)}`);
        trace.step('member_backfill_idle', detail);
        if (b) trace.subrequests(b.used);
        await trace.finish(deps.store);
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Member backfill failed:', message);
    try {
      // Leave the error text (no ids; store errors name tables, not people) where it can be read.
      const t = startTrace('backfill');
      t.step('member_backfill_error', { message: message.slice(0, 200) } as any);
      const b = currentBudget();
      if (b) t.subrequests(b.used);
      await t.finish(deps.store);
    } catch {
      // Best effort: the budget may be spent.
    }
  }
  // Daily (05:30 UTC): link each member's events (owner included) that match exactly one
  // verified edition by date, name and venue, then give a draft shared edition to the rest (docs/specs/series-sync.md).
  // Each link is recorded on the event and undone by Unlink.
  try {
    const db = multiUserFromEnv(settings) && now.getUTCHours() === 5 && now.getUTCMinutes() === 30 ? getSupabaseClient() : null;
    if (db) {
      const members = await supabaseMemberDirectory(db).listMembers();
      const report = await runAutoLink(deps.store, members, { now });
      if (report) console.log(`Auto-link: ${JSON.stringify(report)}`);
    }
  } catch (err) {
    console.error('Auto-link failed:', err instanceof Error ? err.message : String(err));
  }
  // Daily (04:30 UTC): backfill shared editions from the owner's events and email imports.
  if (now.getUTCHours() === 4 && now.getUTCMinutes() === 30) {
    try {
      let store: typeof deps.store | null = deps.store;
      if (multiUserFromEnv(settings)) {
        const ownerId = await deps.store.ownerUserId?.();
        store = ownerId && deps.store.forUser ? deps.store.forUser({ userId: ownerId, role: 'owner' }) : null;
      }
      const trace = startTrace('backfill');
      const backfill = store ? await runCanonBackfill(store) : null;
      if (backfill) {
        console.log(`Canon backfill: ${JSON.stringify(backfill)}`);
        if (backfill.created > 0 || backfill.matched > 0 || backfill.venue_set > 0 || backfill.subject_set > 0) {
          trace.step('canon_backfill', Object.fromEntries(Object.entries(backfill).filter(([, v]) => typeof v === 'number')));
          const b = currentBudget();
          if (b) trace.subrequests(b.used);
          await trace.finish(deps.store); // +1 subrequest, only when the run did something
        }
      }
    } catch (err) {
      console.error('Canon backfill failed:', err instanceof Error ? err.message : String(err));
    }
  }
  // Research up to 5 events still 'pending' (rungs 1 and 2, no Brave, no reader), owner only, as many
  // as the subrequest budget allows (worst case 3 + 5 * 25 = 128; backfillResearch.ts).
  // Runs every 4 hours at :30 (02:30, 06:30, 10:30, 14:30, 18:30, 22:30 UTC), never colliding with daily sweeps.
  if (now.getUTCHours() % 4 === 2 && now.getUTCMinutes() === 30) {
    let pendingUsers: Set<string> | null = null;
    try {
      pendingUsers =
        typeof deps.store.listPendingResearchUserIds === 'function'
          ? new Set(await deps.store.listPendingResearchUserIds())
          : null;
      let store: typeof deps.store | null = deps.store;
      let ownerId: string | undefined;
      if (multiUserFromEnv(settings)) {
        ownerId = (await deps.store.ownerUserId?.()) ?? undefined;
        const skipOwner = pendingUsers && (!ownerId || !pendingUsers.has(ownerId));
        store = !skipOwner && ownerId && deps.store.forUser ? deps.store.forUser({ userId: ownerId, role: 'owner' }) : null;
      } else if (pendingUsers && pendingUsers.size === 0) {
        store = null;
      }
      const researched = store
        ? await runResearchBackfill(store, defaultFinders(), deps.fetcher, now, {
            role: ownerId ? 'owner' : undefined,
            userId: ownerId,
            catalogStore: deps.store,
            maxBudgetUsed: RESEARCH_BUDGET_USED_CEILING,
          })
        : null;
      if (researched?.researched) {
        console.log(`Research backfill: ${JSON.stringify(researched)}`);
        const trace = startTrace('research_backfill');
        trace.step('research_backfill', { researched: researched.researched });
        const b = currentBudget();
        if (b) trace.subrequests(b.used);
        await trace.finish(deps.store); // +1 subrequest, only when the run researched something
      }
    } catch (err) {
      console.error('Research backfill failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
    }
    // Once the owner batch has worked, the same batch runs for each accepted member, scoped to that member's
    // own store, only while the setting is on. Members get no shared-catalog writes beyond their own entry (role 'member').
    try {
      const membersOn =
        multiUserFromEnv(settings) &&
        (!pendingUsers || pendingUsers.size > 0) &&
        membersResearchOn(await deps.store.getSetting<{ on?: boolean }>(RESEARCH_MEMBERS_SETTING));
      if (membersOn) {
        const db = getSupabaseClient();
        const members = db ? await supabaseMemberDirectory(db).listMembers() : [];
        for (const m of members) {
          if ((currentBudget()?.used ?? 0) >= RESEARCH_BUDGET_USED_CEILING) break;
          if (m.role === 'owner' || m.blocked || !m.userId) continue;
          if (pendingUsers && !pendingUsers.has(m.userId)) continue;
          const scoped = deps.store.forUser?.({ userId: m.userId, role: 'member' });
          if (!scoped) continue;
          const r = await runResearchBackfill(scoped, defaultFinders(), deps.fetcher, now, {
            role: 'member',
            userId: m.userId,
            catalogStore: deps.store,
            maxBudgetUsed: RESEARCH_BUDGET_USED_CEILING,
          });
          if (r?.researched) console.log(`Member research backfill: ${JSON.stringify(r)}`);
        }
      }
    } catch (err) {
      console.error('Member research backfill failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
    }
  }
  // Daily (06:00 UTC): enqueue canonical artist portrait resolution when eligible artists exist (docs/specs/artist-portraits.md §7.2).
  if (
    now.getUTCHours() === 6 &&
    now.getUTCMinutes() === 0 &&
    env.PORTRAITS_BUCKET &&
    deps.spotifyClientId &&
    deps.spotifyClientSecret
  ) {
    try {
      const needing = await deps.store.listArtistsNeedingPortraits(1, now);
      if (needing.length > 0) {
        const job = await enqueuePortraitResolution(deps.store, now);
        if (job.status === 'queued' && !job.nextAttemptAt) {
          await env.LOOKUP_QUEUE?.send({ type: 'lookup', jobId: job.id });
        }
      }
    } catch (err) {
      console.error('Portrait resolution sweep failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
    }
  }
  try {
    const due = await runReserved(() => deps.store.dueJobs(deps.now(), 5));
    if (due.length) await env.LOOKUP_QUEUE?.sendBatch(due.map((job) => ({ body: { jobId: job.id } })));
  } catch (err) {
    console.error('Due jobs dispatch failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
  }
}

export default {
  async fetch(request, env, ctx) {
    const settings = workerSettings(env as unknown as Record<string, unknown>, process.env);
    const access = accessConfigFromEnv(settings);
    return handleWorkerFetch(request, {
      movedHostRedirect: (url, method) => movedHostRedirect(new URL(request.url), request.method),
      frontDoor: (req) =>
        frontDoor(req, {
          store: () => getDeps(env).then((d) => d.store),
          access,
          emailPrefs: async () => {
            await getDeps(env);
            const db = getSupabaseClient();
            return db ? supabaseEmailPreferences(db) : null;
          },
          unsubscribeSecret: unsubscribeSecretFromEnv(settings),
          shareCards: () => (env.PORTRAITS_BUCKET ? createR2PortraitStorage(env.PORTRAITS_BUCKET) : null),
        }),
      handlePortraitAsset: (req) =>
        handlePortraitAssetRequest(req, env.PORTRAITS_BUCKET ? createR2PortraitStorage(env.PORTRAITS_BUCKET) : null),
      handleLogoAsset: (req) =>
        handleLogoAssetRequest(req, env.PORTRAITS_BUCKET ? createR2LogoStorage(env.PORTRAITS_BUCKET) : null),
      isSignedIn: (req) => isSignedIn(req, access),
      markSignedInHtml: (page) =>
        new HTMLRewriter()
          .on('html', {
            element: (el) => {
              el.setAttribute('data-signed-in', '');
            },
          })
          .transform(page),
      assetsFetch: (req) => env.ASSETS.fetch(req),
      healthStatus,
      ensureServer: () => ensureServer(env),
      handleNodeApi: (req) => handleAsNodeRequest(PORT, req, env, ctx),
    });
  },

  async scheduled(_controller, env) {
    // One subrequest budget for the whole cron run (src/server/lineup/budget.ts).
    await runWithBudget(makeBudget(), () => runCron(env));
  },

  // max_concurrency 1 and max_batch_size 1 keep jobs one at a time, which the
  // per-host rate limiter in http.ts relies on.
  async queue(batch, env) {
    const deps = await getDeps(env);
    for (const message of batch.messages) {
      await handleQueueMessage(message, {
        pipelineDeps: deps,
        send: env.LOOKUP_QUEUE
          ? async (msg) => {
              await env.LOOKUP_QUEUE!.send(msg);
            }
          : undefined,
        braveSearchApiKey: process.env.BRAVE_SEARCH_API_KEY,
      });
    }
  },
} satisfies ExportedHandler<Env, LookupMessage>;

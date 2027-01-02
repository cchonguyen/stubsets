import { Router } from 'express';
import { createLookup, dismissDoneCanonicalJobs, dismissJob, enqueueArtistResolution, InputError, PipelineDeps, requeueFailedResolveArtists, stopJob } from './pipeline';
import { confirmLookup, confirmLookupForMember, ConfirmRequest } from './learning';
import { currentMember } from '../auth/requestScope';
import { isOwner } from '../entities/canonicalManage';
import { configuredSources, JobRunner } from './service';
import { logServerError, redactSecrets } from './http';
import { LookupJob } from './types';
import { MUSE_FREE_UNTIL, readReaderConfig } from '../reader/config';
import { REFRESH_BATCH, planReaderRefresh, refreshJob } from './readerRefresh';
import { BREAKER_KEY, callsMonthKey, dayKey, monthKey } from '../reader/guard';
import { EditionOccurrenceConflictError, isEditionSuggestQuery } from './store/types';
import { canonReviewRouter } from '../canon/reviewRoutes';
import { finderReadout } from '../telemetry/finderReadout';
import { clashfinderCandidates } from './adapters/clashfinder';
import { findLineupRequest, pasteLineupRequest } from './canonicalIngest';
import { refreshEditionWeather } from '../events/editionWeather';
import { parseEventInput } from '../events/parse';
import type { LineupStore } from './store/types';
import { adjacentDates, placeKey, splitArtistAndPlace, type TourStopCandidate } from '../tours/match';
import { normalizeName } from './text';

// Tour stops for the capture bar (docs/specs/tour-ingestion-v1.md, Feature 2). Choices only: nothing links here.
// tourStops: the typed date (or year). nearbyTourStops: one day either side, offered only when the exact date finds none.
// The artist a capture line names ("Max Styler at Shrine Oct 3" gives max styler), when it is a known artist.
// Read in code from what was typed, never guessed.
export async function typedArtistKey(store: LineupStore, typed: string): Promise<string | null> {
  const parsed = parseEventInput(typed);
  const split = parsed.venue ? { artist: parsed.name, place: parsed.venue } : splitArtistAndPlace(parsed.name);
  if (!split) return null;
  const norm = normalizeName(split.artist);
  if (!norm) return null;
  if (store.resolveArtistKey) return store.resolveArtistKey(norm);
  const aliases = await store.getAliases();
  const target = aliases[norm] ? normalizeName(aliases[norm]) || norm : norm;
  const [hit] = await store.getArtists([target]);
  return hit?.key ?? null;
}

export async function tourStopChoices(
  store: LineupStore,
  typed: string,
  excludeIds: string[],
): Promise<{ tourStops: TourStopCandidate[]; nearbyTourStops: TourStopCandidate[]; artistKey?: string }> {
  const none = { tourStops: [], nearbyTourStops: [] };
  const parsed = parseEventInput(typed);
  const split = parsed.venue ? { artist: parsed.name, place: parsed.venue } : splitArtistAndPlace(parsed.name);
  if (!split || (!parsed.startDate && !parsed.year)) return none;
  const artistKey = await typedArtistKey(store, typed);
  if (!artistKey) return none;
  const base = {
    artistKeys: [artistKey],
    place: placeKey(split.place),
    exclude: excludeIds,
    limit: 5,
  };
  const tourStops = await store.tourSuggest({ ...base, ...(parsed.startDate ? { startDate: parsed.startDate } : { year: parsed.year }) });
  let nearbyTourStops: TourStopCandidate[] = [];
  if (parsed.startDate && tourStops.length === 0) {
    const days = await Promise.all(adjacentDates(parsed.startDate).map((d) => store.tourSuggest({ ...base, startDate: d })));
    const seen = new Set<string>();
    nearbyTourStops = days.flat().filter((c) => (seen.has(c.editionId) ? false : (seen.add(c.editionId), true)));
  }
  return { tourStops, nearbyTourStops, artistKey };
}

// Older log entries were written before redaction existed.
const safeJob = (job: LookupJob): LookupJob => ({
  ...job,
  lastError: job.lastError && redactSecrets(job.lastError),
  log: job.log.map((e) => ({ ...e, message: redactSecrets(e.message) })),
});

// Owner view of the reader (docs/archive/ai-reader-spec.md "Owner view"). Counts, sizes and codes only:
// never page text, prompts, quotes or names. Members get the summary without spend, caps, log or recent.
export async function readerStatus(
  deps: PipelineDeps,
  owner: boolean,
  env: Record<string, unknown> = process.env,
  preloadedQuota?: Awaited<ReturnType<NonNullable<PipelineDeps['quota']>['status']>> | null,
) {
  const reader = deps.reader;
  if (!reader) return null;
  const now = deps.now();
  const config = readReaderConfig(env);
  const used = async (key: string): Promise<number> => {
    try {
      return (await deps.store.getQuota(key))?.used ?? 0;
    } catch (err) {
      console.warn('readerStatus: quota read failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
      return 0;
    }
  };
  const breakerPromise = (async () => {
    let breaker: { open: boolean; until?: string; failures: number } = { open: false, failures: 0 };
    try {
      const b = await deps.store.getQuota(BREAKER_KEY);
      const open = Boolean(b?.exhaustedUntil && new Date(b.exhaustedUntil) > now);
      breaker = { open, ...(open ? { until: b!.exhaustedUntil } : {}), failures: b?.used ?? 0 };
    } catch (err) {
      console.warn('readerStatus: breaker read failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
      // unreadable: report closed
    }
    return breaker;
  })();
  const quotaPromise =
    preloadedQuota !== undefined
      ? Promise.resolve(preloadedQuota)
      : deps.quota
        ? deps.quota.status(now).catch(() => null)
        : Promise.resolve(null);
  const recentPromise = owner
    ? deps.store
        .listAiCalls(20)
        .then((rows) =>
          rows.map((r) => ({
            createdAt: r.createdAt,
            feature: r.feature,
            provider: r.provider,
            model: r.model,
            outcome: r.outcome,
            reason: r.guardReason ?? r.errorCode ?? null,
            inputTokens: r.inputTokens,
            outputTokens: r.outputTokens,
            estCostUsd: r.estCostUsd,
          })),
        )
        .catch(() => [] as Array<Record<string, unknown>>)
    : Promise.resolve([] as Array<Record<string, unknown>>);

  const [breaker, quotaSnap, callsMonth, recent, spendTodayMicro, spendMonthMicro, logWriteFailuresToday] = await Promise.all([
    breakerPromise,
    quotaPromise,
    used(callsMonthKey(now)),
    recentPromise,
    owner ? used(dayKey(now)) : Promise.resolve(0),
    owner ? used(monthKey(now)) : Promise.resolve(0),
    owner ? used(`reader:logfail:${now.toISOString().slice(0, 10)}`) : Promise.resolve(0),
  ]);
  const callsToday = quotaSnap?.used ?? 0;
  const base = {
    provider: reader.provider,
    model: reader.model,
    thinkingLevel: config.thinkingLevel,
    enabled: config.enabled,
    breaker,
    callsToday,
    callsMonth,
  };
  if (!owner) return base;
  return {
    ...base,
    spendTodayUsd: spendTodayMicro / 1_000_000,
    spendMonthUsd: spendMonthMicro / 1_000_000,
    caps: {
      dayUsd: config.maxSpendDayUsd,
      monthUsd: config.maxSpendMonthUsd,
      perJob: config.maxCallsPerJob,
      inputChars: config.maxInputChars,
      outputTokens: config.maxOutputTokens,
    },
    logWriteFailuresToday,
    recent,
  };
}

export function lineupRouter(deps: PipelineDeps, runner: JobRunner): Router {
  const router = Router();
  const fail = (res: any, err: unknown, status = 500) => {
    const code = err instanceof InputError ? 400 : status;
    if (code >= 500) logServerError('lineupRouter', err);
    return res.status(code).json({ error: err instanceof Error ? err.message : String(err) });
  };

  router.get('/lineup/status', async (_req, res) => {
    try {
      const quota = deps.quota ? await deps.quota.status() : null;
      const reader = await readerStatus(deps, isOwner(currentMember()), process.env, quota);
      res.json({ ...configuredSources(deps), quota, ...(reader ? { reader } : {}) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Owner only (Stage 1.2): per-finder runs, hits and timings for research over the last 30 days.
  router.get('/lineup/finder-readout', async (_req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      const traces = await deps.store.listIngestTraces(2000);
      res.json({ days: 30, finders: finderReadout(traces, deps.now()) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/lookups', async (_req, res) => {
    try {
      const jobs = await deps.store.listJobs(30);
      res.json({ jobs: jobs.filter((j) => j.kind === 'lineup').map(safeJob) });
    } catch (err) {
      fail(res, err);
    }
  });

  // One-time Muse refresh (docs/specs/muse-free-week.md). GET: what is left and how the queued jobs are doing.
  // POST: queues the next REFRESH_BATCH jobs; the client calls again while `remaining` is above 0.
  router.get('/lookups/reader-refresh', async (_req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      if (!deps.store.readerRefreshSources) return res.status(501).json({ error: 'The refresh is not available on this store.' });
      const plan = planReaderRefresh(await deps.store.readerRefreshSources());
      res.json({
        museLive: deps.reader?.provider === 'muse',
        museUntil: MUSE_FREE_UNTIL.toISOString(),
        remaining: plan.targets.length,
        counts: plan.counts,
        progress: plan.progress,
        deepSearches: plan.deepSearches,
      });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/lookups/reader-refresh', async (_req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      if (!deps.store.readerRefreshSources) return res.status(501).json({ error: 'The refresh is not available on this store.' });
      if (deps.reader?.provider !== 'muse') {
        return res.status(409).json({ error: 'Muse is not live, so the refresh does not run (it never spends on another model).' });
      }
      const plan = planReaderRefresh(await deps.store.readerRefreshSources());
      const batch = plan.targets.slice(0, REFRESH_BATCH);
      const now = deps.now();
      for (const t of batch) {
        const job = refreshJob(t, now);
        await deps.store.createJob(job);
        await runner.kick(job.id);
      }
      res.status(201).json({ queued: batch.length, remaining: plan.targets.length - batch.length });
    } catch (err) {
      fail(res, err);
    }
  });

  // Lookups with no saved event are the owner's canonical ingest (Phase 2b). Members use /events/:id/lineup.
  router.post('/lookups', async (req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      const job = await createLookup(deps, req.body ?? {});
      if (job.status === 'queued') await runner.kick(job.id);
      res.status(201).json({ job });
    } catch (err) {
      fail(res, err);
    }
  });

  // The owner's canonical ingest queue: recent lineup jobs with no saved event (excluding dismissed), newest first.
  // Owner only; members never see the archive.
  router.get('/manage/canonical/lookups', async (_req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      const jobs = await deps.store.listCanonicalJobs(50);
      res.json({ jobs: jobs.map(safeJob) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Bulk-dismiss finished canonical lineup lookups (confirmed, failed, or no_data). Owner only.
  router.post('/manage/canonical/lookups/dismiss-done', async (req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      const rawIds = req.body?.ids;
      const ids = Array.isArray(rawIds) ? rawIds.filter((x): x is string => typeof x === 'string') : undefined;
      res.json(await dismissDoneCanonicalJobs(deps, ids));
    } catch (err) {
      fail(res, err, 400);
    }
  });

  // One-time repair: artist-resolution jobs that failed on a MusicBrainz 503 go back to waiting.
  // Owner only and idempotent: a job already re-queued once is skipped.
  router.post('/manage/requeue-resolve-artists', async (_req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      const ids = await requeueFailedResolveArtists(deps);
      res.json({ requeued: ids.length, ids });
    } catch (err) {
      fail(res, err);
    }
  });

  // Canonical ingest (Phase 2b): a lookup for an edition with no saved event.
  // Owner only. The job has no eventId, so confirming it writes only the shared
  // catalog (POST /api/manage/canonical/confirm), never a personal log.
  router.post('/manage/canonical/ingest', async (req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      const { name, year, startDate, endDate, venue, city, country, lineupUrl } = (req.body ?? {}) as Record<string, unknown>;
      const job = await createLookup(deps, {
        eventName: name as string,
        year: year as number,
        startDate: startDate as string | undefined,
        endDate: endDate as string | undefined,
        venue: venue as string | undefined,
        city: city as string | undefined,
        country: country as string | undefined,
        lineupUrl: lineupUrl as string | undefined,
      });
      if (job.status === 'queued') await runner.kick(job.id);
      res.status(201).json({ job: safeJob(job) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Clashfinder "Find lineup" / "Reload lineup" on one edition. Owner only. Starts the same owner lookup as
  // the ingest route, with no event attached, so the result goes to Lookups for review.
  router.post('/manage/canonical/editions/:id/find-lineup', async (req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      const edition = await deps.store.getEdition(req.params.id);
      const series = edition?.seriesSlug ? await deps.store.getSeries(edition.seriesSlug) : null;
      // An optional lineup page the owner knows (the official page, or a Clashfinder link) wins over the stored slug.
      const lineupUrl = typeof req.body?.lineupUrl === 'string' && /^https?:\/\/\S+$/i.test(req.body.lineupUrl.trim()) ? req.body.lineupUrl.trim() : undefined;
      const request = findLineupRequest(edition, series?.clashfinderSlugs?.[String(edition?.year)] ?? null, {
        allowExisting: true,
        hasLineupUrl: Boolean(lineupUrl),
      });
      if (!request.ok) return res.status(edition ? 400 : 404).json({ error: request.error });
      const { ok: _ok, ...input } = request;
      const replaceConfirmed = req.body?.replaceConfirmed === true || Boolean(edition && edition.performances.length > 0);
      const job = await createLookup(
        deps,
        { ...input, ...(lineupUrl ? { lineupUrl } : {}) },
        {
          replaceConfirmed,
          editionId: edition!.id,
          editionKey: edition!.key,
        },
      );
      await runner.kick(job.id, true);
      res.status(201).json({ job: safeJob(job) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Paste set times on one edition: { url, text }. Owner only. The link is never requested; the lookup runs only the
  // pasted source and keeps the edition's acts, and the result goes to Lookups for review (docs/specs/pasted-set-times.md).
  router.post('/manage/canonical/editions/:id/paste-sets', async (req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      if (!/^https?:\/\/\S+$/i.test(url)) throw new InputError('Add the link of the page you copied the set times from.');
      if (!text.trim()) throw new InputError('Paste the set times text.');
      const edition = await deps.store.getEdition(req.params.id);
      const request = pasteLineupRequest(edition);
      if (!request.ok) return res.status(edition ? 400 : 404).json({ error: request.error });
      const { ok: _ok, ...input } = request;
      const job = await createLookup(deps, { ...input, pasted: { url, text } });
      await runner.kick(job.id, true);
      res.status(201).json({ job: safeJob(job) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Canonical ingest: every Clashfinder version that matches a name and year, for
  // the Lineup URL field. Owner only; nothing is saved.
  router.get('/manage/canonical/versions', async (req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
      const year = Number(req.query.year);
      if (!name || !Number.isInteger(year)) throw new InputError('Enter the name and a four-digit year first.');
      res.json({ versions: await clashfinderCandidates(deps.fetcher, { eventName: name, year }) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/lookups/:id', async (req, res) => {
    try {
      const job = await deps.store.getJob(req.params.id);
      if (!job) return res.status(404).json({ error: 'Lookup not found.' });
      res.json({ job: safeJob(job) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Retry now, e.g. after quota came back early. A job still out of quota
  // simply parks again.
  router.post('/lookups/:id/run', async (req, res) => {
    try {
      const job = await deps.store.getJob(req.params.id);
      if (!job) return res.status(404).json({ error: 'Lookup not found.' });
      // A lookup with no saved event feeds the shared catalog: only the owner may run it.
      if (!job.eventId && !isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
      await runner.kick(job.id, true);
      res.json({ job: safeJob(job) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Stop a queued or parked lookup (owner only), so it never runs a search again on its own.
  router.post('/lookups/:id/stop', async (req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      const job = await stopJob(deps, req.params.id);
      if (!job) return res.status(404).json({ error: 'Lookup not found.' });
      res.json({ job: safeJob(job) });
    } catch (err) {
      fail(res, err, 400);
    }
  });

  // Dismiss a finished canonical lookup from the Lineup Lookups queue without deleting history. Owner only.
  router.post('/lookups/:id/dismiss', async (req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      const job = await dismissJob(deps, req.params.id);
      if (!job) return res.status(404).json({ error: 'Lookup not found.' });
      res.json({ job: safeJob(job) });
    } catch (err) {
      fail(res, err, 400);
    }
  });

  router.post('/lookups/:id/confirm', async (req, res) => {
    try {
      const job = await deps.store.getJob(req.params.id);
      if (!job) return res.status(404).json({ error: 'Lookup not found.' });
      if (!job.eventId && !isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
      // A member's review changes only their own event; the owner's writes the shared lineup.
      if (currentMember()?.role === 'member') return res.json(await confirmLookupForMember(deps.store, job, req.body as ConfirmRequest));
      const result = await confirmLookup(deps.store, job, req.body as ConfirmRequest);
      if ((await deps.store.listUnresolvedArtists(1)).length) await enqueueArtistResolution(deps);
      res.json(result);
    } catch (err) {
      if (err instanceof EditionOccurrenceConflictError || (err instanceof Error && err.name === 'EditionOccurrenceConflictError')) {
        const conflictingEdition = (err as EditionOccurrenceConflictError).conflictingEdition;
        return res.status(409).json({ error: err.message, ...(conflictingEdition ? { conflictingEdition } : {}) });
      }
      fail(res, err, 400);
    }
  });

  router.get('/editions', async (_req, res) => {
    if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
    try {
      res.json({ editions: await deps.store.listEditions(100) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Canonical edition suggestions for the capture bar. Any signed-in member. Editions linked to
  // the caller's live events are left out; deleted events are not in listEvents(), so they do not hide one.
  router.get('/editions/suggest', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      if (!isEditionSuggestQuery(q)) return res.json({ editions: [] });
      const live = deps.store.listLoggedEditionWeekends
        ? await deps.store.listLoggedEditionWeekends()
        : (await deps.store.listEvents())
            .filter((e) => Boolean(e.editionId))
            .map((e) => ({ editionId: e.editionId!, weekend: e.weekend ?? null }));
      const excludeIds = [...new Set(live.map((e) => e.editionId))];
      const loggedWeekendsByEdition: Record<string, Array<number | null>> = {};
      for (const e of live) {
        (loggedWeekendsByEdition[e.editionId] ??= []).push(e.weekend ?? null);
      }
      const editions = await deps.store.suggestEditions(q, { excludeIds, limit: 5, loggedWeekendsByEdition });
      const tours = await tourStopChoices(deps.store, q, excludeIds);
      res.json({ editions, ...tours });
    } catch (err) {
      fail(res, err);
    }
  });

  // The owner refreshes an edition's weather record. The change is in the
  // edition history, so it can be undone there. Under /manage/canonical like the other owner-only edition calls.
  router.post('/manage/canonical/editions/:id/weather/refresh', async (req, res) => {
    try {
      if (!isOwner(currentMember())) return res.status(403).json({ error: 'Only the owner can do this.' });
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(req.params.id)) return res.status(400).json({ error: 'That is not a valid edition id.' });
      const edition = await deps.store.getEdition(req.params.id);
      if (!edition) return res.status(404).json({ error: 'No such edition.' });
      res.json(await refreshEditionWeather(deps.store, edition, deps.fetcher, deps.now(), 'owner'));
    } catch (err) {
      fail(res, err);
    }
  });

  router.use(canonReviewRouter(deps.store));

  return router;
}

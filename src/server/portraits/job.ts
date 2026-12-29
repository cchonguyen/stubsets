import { randomUUID } from 'node:crypto';
import { BudgetExhausted, runReserved } from '../lineup/budget';
import {
  fetchBinary,
  redactSecrets,
  type FetchBinaryOptions,
  type FetchBinaryResponse,
} from '../lineup/http';
import { cachingFetcher } from '../lineup/responseCache';
import type { LineupStore } from '../lineup/store/types';
import type { ArtistPortrait, Fetcher, JobLogEntry, LookupJob } from '../lineup/types';
import {
  PortraitResizeError,
  prepareLargePortraitVariant,
  preparePortraitVariants,
  type PortraitImagesBinding,
} from './resize';
import { resolveArtistPortraitBatch, type PortraitResolveTrace } from './resolve';
import {
  fetchSpotifyArtistsBatch,
  nextUtcMidnightIso,
  SPOTIFY_BREAKER_MIN_COOLDOWN_SEC,
  type PortraitQuotaStore,
} from './spotify';
import type { PortraitStorage } from './storage';

// Bounded batch size per queue invocation (docs/specs/artist-portraits.md §7.1):
// <=37 subrequests worst case with single-artist Spotify calls.
export const PORTRAITS_PER_RUN = 5;

const HOUR_MS = 3_600_000;
const FAILED_RETRY_LADDER_MS = [
  1 * HOUR_MS,
  6 * HOUR_MS,
  24 * HOUR_MS,
  72 * HOUR_MS,
  168 * HOUR_MS, // 7 days cap
] as const;

const MB_PARK_BASE_MS = 5 * 60_000;
const MB_PARK_CAP_MS = 6 * HOUR_MS;
const STORAGE_UNCONFIGURED_RETRY_MS = 60 * 60_000;

export interface PortraitJobContext {
  store: LineupStore;
  fetcher: Fetcher;
  now: () => Date;
  portraitStorage?: PortraitStorage | null;
  portraitImages?: PortraitImagesBinding | null;
  spotifyClientId?: string;
  spotifyClientSecret?: string;
  spotifyDailyBudget?: number;
  binaryFetcher?: (url: string, opts?: FetchBinaryOptions) => Promise<FetchBinaryResponse>;
  tokenFetch?: typeof fetch;
  waitTurn?: (host: string) => Promise<void>;
  // Wraps fetcher with store-backed responseCache when true (default true).
  useResponseCache?: boolean;
  // When true (default), runResolvePortraits saves job state inside runReserved() and invokes onRequeue.
  // pipeline.runJob passes false because runJob performs the final updateJob itself.
  persistJob?: boolean;
  onRequeue?: (jobId: string) => Promise<void>;
}

function appendLog(job: LookupJob, message: string, now: Date): void {
  const entry: JobLogEntry = { at: now.toISOString(), message: redactSecrets(message) };
  job.log = [...job.log, entry].slice(-100);
}

export function nextPortraitRetryAfter(now: Date, prior?: ArtistPortrait | null): string {
  let delayMs: number = FAILED_RETRY_LADDER_MS[0];
  if (prior?.portraitStatus === 'failed' && prior.retryAfter && prior.updatedAt) {
    const prevGap = Date.parse(prior.retryAfter) - Date.parse(prior.updatedAt);
    if (Number.isFinite(prevGap) && prevGap > 0) {
      const next = FAILED_RETRY_LADDER_MS.find((ms) => ms > prevGap + 1_000);
      delayMs = next ?? FAILED_RETRY_LADDER_MS[FAILED_RETRY_LADDER_MS.length - 1];
    }
  }
  return new Date(now.getTime() + delayMs).toISOString();
}

function consecutiveMbParks(job: LookupJob): number {
  let n = 0;
  for (let i = job.log.length - 1; i >= 0; i--) {
    const m = job.log[i].message;
    if (m.startsWith('Resolved ')) break;
    if (m.startsWith('Paused: MusicBrainz')) n++;
  }
  return n;
}

function mbBackoffRetryAt(job: LookupJob, now: Date, hintRetryAt?: string): string {
  const backoffMs = Math.min(MB_PARK_BASE_MS * 2 ** consecutiveMbParks(job), MB_PARK_CAP_MS);
  const backoffAt = now.getTime() + backoffMs;
  const hintMs = hintRetryAt ? Date.parse(hintRetryAt) : NaN;
  const chosenMs = Number.isFinite(hintMs) ? Math.max(backoffAt, Math.min(hintMs, now.getTime() + MB_PARK_CAP_MS)) : backoffAt;
  return new Date(chosenMs).toISOString();
}

function isBudgetErrorDetail(detail?: string): boolean {
  return Boolean(detail && /Subrequest budget exhausted/i.test(detail));
}

export interface LargeVariantFields {
  portraitKeyLg?: string;
  lgWidth?: number;
}

// Stores the large (640 px) variant when the bytes are big enough (docs/specs/artist-photo-showcase.md §1).
// Returns { lgWidth: 0 } when the image is too small ("checked, none"), and {} when storing failed,
// so the backfill pass can try again. Never throws except for BudgetExhausted.
export async function storeLargeVariant(
  bytes: Uint8Array | undefined,
  mime: string | undefined,
  source: 'spotify' | 'manual',
  deps: { portraitStorage?: PortraitStorage | null; portraitImages?: PortraitImagesBinding | null; maxInputBytes?: number },
): Promise<LargeVariantFields> {
  if (!bytes || !deps.portraitStorage) return {};
  try {
    const large = await prepareLargePortraitVariant(
      { bytes, mime, source },
      { images: deps.portraitImages ?? null, ...(deps.maxInputBytes ? { maxInputBytes: deps.maxInputBytes } : {}) },
    );
    if (!large) return { lgWidth: 0 };
    await deps.portraitStorage.put(large.key, large.bytes, large.contentType);
    return { portraitKeyLg: large.key, lgWidth: large.width };
  } catch (err) {
    if (err instanceof BudgetExhausted) throw err;
    return {};
  }
}

export interface LargeBackfillResult {
  saved: number;
  hasMore: boolean;
  paused?: { reason: string; retryAt?: string; detail: string };
}

// Large-variant backfill (docs/specs/artist-photo-showcase.md §1): ready, unlocked Spotify portraits with
// no large key, most-seen first, PORTRAITS_PER_RUN per run, inside the Spotify daily budget and 429 breaker.
// Never changes portrait_key, and never touches suppressed or locked rows.
export async function runLargePortraitBackfill(ctx: PortraitJobContext): Promise<LargeBackfillResult> {
  const store = ctx.store;
  if (!ctx.portraitStorage || typeof store.listPortraitsNeedingLarge !== 'function') {
    return { saved: 0, hasMore: false };
  }
  const rows = await store.listPortraitsNeedingLarge(PORTRAITS_PER_RUN);
  if (rows.length === 0) return { saved: 0, hasMore: false };

  const sp = await fetchSpotifyArtistsBatch(
    rows.map((r) => r.spotifyId),
    {
      fetcher: ctx.fetcher,
      quotaStore: { getQuota: (key) => store.getQuota(key), setQuota: (usage) => store.setQuota(usage) },
      clientId: ctx.spotifyClientId,
      clientSecret: ctx.spotifyClientSecret,
      dailyBudget: ctx.spotifyDailyBudget,
      tokenFetch: ctx.tokenFetch,
      waitTurn: ctx.waitTurn,
      now: ctx.now,
    },
  );

  const priors = new Map((await store.getArtistPortraits(rows.map((r) => r.artistKey))).map((p) => [p.artistKey, p]));
  const binaryFetcher = ctx.binaryFetcher ?? fetchBinary;
  const updates: ArtistPortrait[] = [];
  const nowIso = ctx.now().toISOString();

  for (const row of rows) {
    const candidate = sp.artists.get(row.spotifyId);
    const prior = priors.get(row.artistKey);
    if (!candidate || !prior) continue; // paused or unreached: try again next run
    if (prior.portraitStatus !== 'ready' || prior.portraitLocked || prior.portraitKeyLg) continue;
    let fields: LargeVariantFields = { lgWidth: 0 };
    if (candidate.largeImage) {
      try {
        const bin = await binaryFetcher(candidate.largeImage.url, ctx.waitTurn ? { waitTurn: ctx.waitTurn } : undefined);
        fields = await storeLargeVariant(bin.bytes, bin.contentType, 'spotify', ctx);
      } catch (err) {
        if (err instanceof BudgetExhausted) throw err;
        fields = {};
      }
      // A failed download or store is marked checked so one bad image cannot block the queue;
      // the owner's "Fetch again" retries it.
      if (fields.lgWidth == null) fields = { lgWidth: 0 };
    }
    updates.push({ ...prior, ...fields, updatedAt: nowIso });
  }

  if (updates.length > 0) {
    await runReserved(() => store.upsertArtistPortraits(updates));
  }

  if (sp.status === 'paused') {
    return { saved: updates.length, hasMore: true, paused: { reason: sp.reason, retryAt: sp.retryAt, detail: sp.detail } };
  }
  return { saved: updates.length, hasMore: rows.length === PORTRAITS_PER_RUN && updates.length > 0 };
}

function isActivePortraitJob(job: LookupJob): boolean {
  return (
    job.kind === 'resolve_portraits' &&
    (job.status === 'queued' || job.status === 'running' || job.status === 'waiting_quota')
  );
}

// Idempotently enqueues a resolve_portraits LookupJob: if an active queued, running, or
// waiting_quota portrait job already exists, returns it without creating a duplicate.
export async function enqueuePortraitResolution(
  store: LineupStore,
  now: Date = new Date(),
): Promise<LookupJob> {
  const existing = store.findJobs
    ? await store.findJobs({ kind: 'resolve_portraits', statuses: ['queued', 'running', 'waiting_quota'], limit: 5 })
    : await store.listJobs(100);
  const active = existing.find(isActivePortraitJob);
  if (active) return active;

  const ts = now.toISOString();
  const job: LookupJob = {
    id: randomUUID(),
    kind: 'resolve_portraits',
    input: { eventName: 'portrait resolution', year: now.getUTCFullYear() },
    editionKey: '*',
    status: 'queued',
    stage: 'collect',
    attempts: 0,
    pendingExtraction: [],
    discoveryDone: true,
    facts: {},
    log: [],
    createdAt: ts,
    updatedAt: ts,
  };
  await store.createJob(job);
  return job;
}

// Executes one bounded batch of canonical artist portrait resolution (docs/specs/artist-portraits.md §7.1).
// Never marks paused/unreached artists as missing or failed; flushes completed work inside runReserved().
export async function runResolvePortraits(
  job: LookupJob,
  ctx: PortraitJobContext,
): Promise<LookupJob> {
  const now = ctx.now();
  const nowIso = now.toISOString();
  const persistJob = ctx.persistJob !== false;

  // Guard for environments without portrait object storage (e.g. PR previews):
  // park cleanly without calling upstreams or falsely marking artists missing.
  if (!ctx.portraitStorage) {
    job.status = 'waiting_quota';
    job.stage = 'collect';
    job.nextAttemptAt = new Date(now.getTime() + STORAGE_UNCONFIGURED_RETRY_MS).toISOString();
    job.waitingReason = 'Portrait storage is not configured; paused without modifying artist portraits.';
    appendLog(job, `Paused: ${job.waitingReason}`, now);
    job.updatedAt = ctx.now().toISOString();
    if (persistJob) await runReserved(() => ctx.store.updateJob(job));
    return job;
  }

  const toPersist: ArtistPortrait[] = [];
  let shouldRequeue = false;

  try {
    // Prioritize large-variant backfill (most-seen artists first) ahead of unfetched artists so
    // already-resolved high-frequency artists get wide-display photos without waiting for the full backlog.
    const lg = await runLargePortraitBackfill(ctx);
    if (lg.paused || lg.hasMore || lg.saved > 0) {
      job.stage = 'collect';
      job.nextAttemptAt = undefined;
      job.waitingReason = undefined;
      if (lg.paused) {
        const detail = redactSecrets(lg.paused.detail);
        job.status = 'waiting_quota';
        job.nextAttemptAt =
          lg.paused.retryAt ??
          (lg.paused.reason === 'budget_exhausted'
            ? nextUtcMidnightIso(now)
            : new Date(now.getTime() + SPOTIFY_BREAKER_MIN_COOLDOWN_SEC * 1000).toISOString());
        job.waitingReason = detail;
        appendLog(job, `Paused: ${detail} Saved ${lg.saved} large portrait(s) before pausing.`, now);
      } else if (lg.hasMore) {
        job.status = 'queued';
        appendLog(job, `Added large portraits for ${lg.saved} artist(s); more to do.`, now);
        shouldRequeue = true;
      } else {
        const remaining = await ctx.store.listArtistsNeedingPortraits(1, now);
        if (remaining.length > 0) {
          job.status = 'queued';
          appendLog(job, `Added large portraits for ${lg.saved} artist(s); continuing portrait resolution.`, now);
          shouldRequeue = true;
        } else {
          job.stage = 'done';
          job.status = 'confirmed';
          appendLog(job, `Added large portraits for ${lg.saved} artist(s).`, now);
        }
      }
      job.updatedAt = ctx.now().toISOString();
      if (persistJob) {
        await runReserved(() => ctx.store.updateJob(job));
        if (shouldRequeue && ctx.onRequeue) await ctx.onRequeue(job.id);
      }
      return job;
    }

    const artists = await ctx.store.listArtistsNeedingPortraits(PORTRAITS_PER_RUN, now);
    if (artists.length === 0) {
      job.stage = 'done';
      job.status = 'confirmed';
      job.nextAttemptAt = undefined;
      job.waitingReason = undefined;
      appendLog(job, 'No eligible artists need portraits.', now);
      job.updatedAt = ctx.now().toISOString();
      if (persistJob) await runReserved(() => ctx.store.updateJob(job));
      return job;
    }
    const fetcher =
      ctx.useResponseCache !== false && typeof ctx.store.getCachedResponse === 'function'
        ? cachingFetcher(ctx.fetcher, ctx.store, ctx.now)
        : ctx.fetcher;

    const quotaStore: PortraitQuotaStore = {
      getQuota: (key) => ctx.store.getQuota(key),
      setQuota: (usage) => ctx.store.setQuota(usage),
    };

    const batch = await resolveArtistPortraitBatch(
      artists.map((a) => ({ key: a.key, name: a.name, mbid: a.mbid })),
      {
        fetcher,
        quotaStore,
        downloadImages: true,
        binaryFetcher: ctx.binaryFetcher,
        tokenFetch: ctx.tokenFetch,
        spotifyClientId: ctx.spotifyClientId,
        spotifyClientSecret: ctx.spotifyClientSecret,
        spotifyDailyBudget: ctx.spotifyDailyBudget,
        waitTurn: ctx.waitTurn,
        now: ctx.now,
      },
    );

    const pendingFailures: Array<{
      trace: PortraitResolveTrace;
      errorCode: string;
      errorDetail?: string;
    }> = [];

    let readyCount = 0;
    let missingCount = 0;
    let budgetHit = false;

    for (const trace of batch.results) {
      if (trace.status === 'paused') {
        // Never overwrite or mark paused/unreached artists as missing or failed.
        continue;
      }

      if (trace.status === 'missing') {
        missingCount++;
        toPersist.push({
          artistKey: trace.key,
          ...(trace.mbid ? { mbid: trace.mbid } : {}),
          portraitStatus: 'missing',
          portraitSource: 'none',
          ...(trace.spotifyId ? { spotifyId: trace.spotifyId } : {}),
          portraitLocked: false,
          portraitFetchedAt: nowIso,
          ...(trace.error ? { portraitError: trace.error } : {}),
          updatedAt: nowIso,
        });
        continue;
      }

      if (trace.status === 'failed') {
        if (isBudgetErrorDetail(trace.errorDetail)) {
          budgetHit = true;
          continue;
        }
        pendingFailures.push({
          trace,
          errorCode: trace.error ?? 'fetch_error',
          errorDetail: trace.errorDetail,
        });
        continue;
      }

      // trace.status === 'ready'
      if (!trace.imageBytes) {
        pendingFailures.push({
          trace,
          errorCode: 'missing_image_bytes',
        });
        continue;
      }

      try {
        const prepared = await preparePortraitVariants(
          {
            bytes: trace.imageBytes,
            mime: trace.mime,
            source: 'spotify',
          },
          { images: ctx.portraitImages ?? null },
        );
        for (const variant of prepared.variants) {
          await ctx.portraitStorage.put(variant.key, variant.bytes, variant.contentType);
        }
        // Large variant: "checked, none" when Spotify has no image >= 600 px; left unset on a failed
        // download so the backfill pass retries it.
        const large: LargeVariantFields = trace.largeImageBytes
          ? await storeLargeVariant(trace.largeImageBytes, trace.largeMime, 'spotify', ctx)
          : trace.largeImageUrl
            ? {}
            : { lgWidth: 0 };
        readyCount++;
        toPersist.push({
          artistKey: trace.key,
          ...(trace.mbid ? { mbid: trace.mbid } : {}),
          portraitStatus: 'ready',
          portraitKey: prepared.portraitKey,
          ...(prepared.portraitKey96 ? { portraitKey96: prepared.portraitKey96 } : {}),
          portraitSource: 'spotify',
          ...(trace.spotifyId ? { spotifyId: trace.spotifyId } : {}),
          portraitLocked: false,
          portraitFetchedAt: nowIso,
          ...(trace.imageUrl ? { sourceUrl: trace.imageUrl } : {}),
          width: prepared.width,
          height: prepared.height,
          mime: prepared.mime,
          ...large,
          updatedAt: nowIso,
        });
      } catch (err) {
        if (err instanceof BudgetExhausted) throw err;
        const code = err instanceof PortraitResizeError ? err.code : 'storage_error';
        const detail = err instanceof Error ? err.message : String(err);
        pendingFailures.push({ trace, errorCode: code, errorDetail: detail });
      }
    }

    // Lazily read prior failed rows only when failures exist (0 extra subrequests on happy path).
    if (pendingFailures.length > 0) {
      const priorByKey = new Map<string, ArtistPortrait>();
      try {
        const priors = await ctx.store.getArtistPortraits(pendingFailures.map((f) => f.trace.key));
        for (const p of priors) priorByKey.set(p.artistKey, p);
      } catch (err) {
        if (err instanceof BudgetExhausted) {
          // Fall back to first backoff rung rather than losing completed results.
          budgetHit = true;
        } else {
          throw err;
        }
      }
      for (const { trace, errorCode } of pendingFailures) {
        toPersist.push({
          artistKey: trace.key,
          ...(trace.mbid ? { mbid: trace.mbid } : {}),
          portraitStatus: 'failed',
          ...(trace.spotifyId ? { spotifyId: trace.spotifyId } : {}),
          portraitLocked: false,
          portraitError: errorCode,
          ...(trace.imageUrl ? { sourceUrl: trace.imageUrl } : {}),
          retryAfter: nextPortraitRetryAfter(now, priorByKey.get(trace.key)),
          updatedAt: nowIso,
        });
      }
    }

    if (toPersist.length > 0) {
      await runReserved(() => ctx.store.upsertArtistPortraits(toPersist));
    }

    const failedCount = pendingFailures.length;
    if (isBudgetErrorDetail(batch.paused?.detail)) {
      budgetHit = true;
    }

    if (budgetHit) {
      job.status = 'queued';
      job.stage = 'collect';
      job.nextAttemptAt = undefined;
      job.waitingReason = undefined;
      appendLog(
        job,
        `Subrequest budget reached; saved ${toPersist.length} portrait(s) and re-queued remaining artists.`,
        now,
      );
      shouldRequeue = true;
    } else if (batch.paused) {
      const pause = batch.paused;
      let retryAt: string;
      if (pause.reason === 'mb_unavailable') {
        retryAt = mbBackoffRetryAt(job, now, pause.retryAt);
      } else if (pause.retryAt) {
        retryAt = pause.retryAt;
      } else if (pause.reason === 'budget_exhausted') {
        retryAt = nextUtcMidnightIso(now);
      } else {
        retryAt = new Date(now.getTime() + SPOTIFY_BREAKER_MIN_COOLDOWN_SEC * 1000).toISOString();
      }
      const detail = redactSecrets(pause.detail || `Paused (${pause.reason}).`);
      job.status = 'waiting_quota';
      job.stage = 'collect';
      job.nextAttemptAt = retryAt;
      job.waitingReason = detail;
      const prefix = pause.reason === 'mb_unavailable' && !detail.startsWith('MusicBrainz') ? 'MusicBrainz: ' : '';
      appendLog(
        job,
        `Paused: ${prefix}${detail} Saved ${toPersist.length} portrait(s) before pausing.`,
        now,
      );
      shouldRequeue = false;
    } else {
      let hasMore = false;
      if (artists.length === PORTRAITS_PER_RUN && toPersist.length > 0) {
        try {
          const remaining = await ctx.store.listArtistsNeedingPortraits(1, now);
          hasMore = remaining.length > 0;
        } catch (err) {
          if (err instanceof BudgetExhausted) {
            hasMore = true;
          } else {
            throw err;
          }
        }
      }

      if (hasMore) {
        job.status = 'queued';
        job.stage = 'collect';
        job.nextAttemptAt = undefined;
        job.waitingReason = undefined;
        shouldRequeue = true;
      } else {
        job.status = 'confirmed';
        job.stage = 'done';
        job.nextAttemptAt = undefined;
        job.waitingReason = undefined;
        shouldRequeue = false;
      }
      const firstFailure = pendingFailures[0];
      let failureSummary = '';
      if (firstFailure) {
        const cleanDetail = firstFailure.errorDetail
          ? redactSecrets(firstFailure.errorDetail).trim().replace(/\.+$/, '')
          : '';
        failureSummary = cleanDetail
          ? ` (${firstFailure.errorCode}: ${cleanDetail})`
          : ` (${firstFailure.errorCode})`;
      }
      appendLog(
        job,
        `Resolved ${readyCount} portrait(s), ${missingCount} missing, ${failedCount} failed${failureSummary}.`,
        now,
      );
    }
  } catch (err) {
    if (err instanceof BudgetExhausted) {
      if (toPersist.length > 0) {
        await runReserved(() => ctx.store.upsertArtistPortraits(toPersist));
      }
      job.status = 'queued';
      job.stage = 'collect';
      job.nextAttemptAt = undefined;
      job.waitingReason = undefined;
      appendLog(
        job,
        `Subrequest budget exhausted; saved ${toPersist.length} portrait(s) and re-queued.`,
        now,
      );
      shouldRequeue = true;
    } else {
      if (toPersist.length > 0) {
        try {
          await runReserved(() => ctx.store.upsertArtistPortraits(toPersist));
        } catch {
          // Best-effort flush before propagating unexpected error.
        }
      }
      throw err;
    }
  }

  job.updatedAt = ctx.now().toISOString();
  if (persistJob) {
    await runReserved(() => ctx.store.updateJob(job));
    if (shouldRequeue && ctx.onRequeue) {
      await ctx.onRequeue(job.id);
    }
  }
  return job;
}

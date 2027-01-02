import { Router, type NextFunction, type Request, type Response } from 'express';
import { currentMember } from '../auth/requestScope';
import { isOwner } from '../entities/canonicalManage';
import {
  ALLOWED_IMAGE_MIMES,
  BinaryFetchError,
  detectImageMime,
  fetchBinary,
  logServerError,
  redactSecrets,
  type AllowedImageMime,
  type FetchBinaryOptions,
  type FetchBinaryResponse,
} from '../lineup/http';
import type { LineupStore } from '../lineup/store/types';
import type { ArtistPortrait, Fetcher } from '../lineup/types';
import { enqueuePortraitResolution, nextPortraitRetryAfter, storeLargeVariant } from './job';
import {
  PortraitResizeError,
  preparePortraitVariants,
  type PortraitImagesBinding,
} from './resize';
import { resolveArtistPortraitBatch } from './resolve';
import {
  fetchSpotifyArtistsBatch,
  parseSpotifyArtistId,
  type PortraitQuotaStore,
} from './spotify';
import type { PortraitStorage } from './storage';

export const MAX_PORTRAIT_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB

export interface PortraitAdminDeps {
  store: LineupStore;
  fetcher: Fetcher;
  now: () => Date;
  portraitStorage?: PortraitStorage | null;
  portraitImages?: PortraitImagesBinding | null;
  spotifyClientId?: string;
  spotifyClientSecret?: string;
  spotifyDailyBudget?: number;
  kickPortraits?: (jobId: string) => Promise<void> | void;
  // Optional overrides for deterministic tests.
  binaryFetcher?: (url: string, opts?: FetchBinaryOptions) => Promise<FetchBinaryResponse>;
  tokenFetch?: typeof fetch;
  waitTurn?: (host: string) => Promise<void>;
}

const DATA_URL_RE = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function parseUploadBody(
  body: unknown,
): { ok: true; declaredMime: AllowedImageMime; bytes: Uint8Array } | { ok: false; status: number; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'Send { dataUrl } or { base64, mime }.' };
  }
  const fields = body as Record<string, unknown>;
  let rawMime: string;
  let rawBase64: string;

  if (typeof fields.dataUrl === 'string') {
    const match = DATA_URL_RE.exec(fields.dataUrl.trim());
    if (!match) {
      return { ok: false, status: 400, error: 'Invalid image data URL.' };
    }
    rawMime = match[1].trim().toLowerCase();
    rawBase64 = match[2].replace(/\s+/g, '');
  } else if (typeof fields.base64 === 'string' && typeof fields.mime === 'string') {
    rawMime = fields.mime.split(';')[0].trim().toLowerCase();
    rawBase64 = fields.base64.replace(/\s+/g, '');
  } else {
    return { ok: false, status: 400, error: 'Send { dataUrl } or { base64, mime }.' };
  }

  if (!ALLOWED_IMAGE_MIMES.has(rawMime as AllowedImageMime)) {
    return { ok: false, status: 400, error: 'Only JPEG, PNG, and WebP images are supported.' };
  }
  if (!rawBase64 || rawBase64.length % 4 !== 0 || !BASE64_RE.test(rawBase64)) {
    return { ok: false, status: 400, error: 'Invalid base64 image payload.' };
  }

  const padding = rawBase64.endsWith('==') ? 2 : rawBase64.endsWith('=') ? 1 : 0;
  const estimatedBytes = Math.floor((rawBase64.length * 3) / 4) - padding;
  if (estimatedBytes > MAX_PORTRAIT_UPLOAD_BYTES) {
    return { ok: false, status: 413, error: 'Image upload exceeds the 5 MiB limit.' };
  }

  const decoded = Buffer.from(rawBase64, 'base64');
  if (decoded.byteLength === 0) {
    return { ok: false, status: 400, error: 'Image payload is empty.' };
  }
  if (decoded.byteLength > MAX_PORTRAIT_UPLOAD_BYTES) {
    return { ok: false, status: 413, error: 'Image upload exceeds the 5 MiB limit.' };
  }

  const bytes = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
  return { ok: true, declaredMime: rawMime as AllowedImageMime, bytes };
}

function makeQuotaStore(store: LineupStore): PortraitQuotaStore {
  return {
    getQuota: (key) => store.getQuota(key),
    setQuota: (usage) => store.setQuota(usage),
  };
}

// Owner-only portrait curation routes (docs/specs/artist-portraits.md §9).
// Every route is strictly behind ownerOnly (403 for non-owner members).
export function portraitAdminRouter(deps: PortraitAdminDeps): Router {
  const router = Router();
  const { store } = deps;
  const binaryFetcher = deps.binaryFetcher ?? fetchBinary;

  const ownerOnly = (_req: Request, res: Response, next: NextFunction) =>
    isOwner(currentMember()) ? next() : res.status(403).json({ error: 'Only the owner can do this.' });

  // Owner portrait health counts (used by DataHealth without loading the full artist list).
  router.get('/manage/canonical/portraits/health', ownerOnly, async (_req, res) => {
    try {
      const health = await store.portraitHealthCounts();
      res.json({ health });
    } catch (err) {
      logServerError('portraitAdminRouter', err);
      res.status(500).json({ error: redactSecrets(err instanceof Error ? err.message : String(err)) });
    }
  });

  // Enqueues (or kicks) a resolve_portraits job for all eligible artists with mbid IS NOT NULL.
  router.post('/manage/canonical/portraits/backfill', ownerOnly, async (_req, res) => {
    try {
      const now = deps.now();
      const [health, existingJobs] = await Promise.all([
        store.portraitHealthCounts(),
        store.findJobs
          ? store.findJobs({ kind: 'resolve_portraits', statuses: ['queued', 'running', 'waiting_quota'], limit: 5 })
          : store.listJobs(100),
      ]);
      const hadActive = existingJobs.some(
        (j) =>
          j.kind === 'resolve_portraits' &&
          (j.status === 'queued' || j.status === 'running' || j.status === 'waiting_quota'),
      );
      const job = await enqueuePortraitResolution(store, now);
      if (job.status === 'queued' && !job.nextAttemptAt) {
        await deps.kickPortraits?.(job.id);
      }
      const eligibleCount = health.unfetched + health.failed;
      res.json({
        jobId: job.id,
        queued: !hadActive,
        eligibleCount,
        health,
      });
    } catch (err) {
      logServerError('portraitAdminRouter', err);
      res.status(500).json({ error: redactSecrets(err instanceof Error ? err.message : String(err)) });
    }
  });

  // Immediate single-artist MB url-rels -> Spotify -> download -> normalize -> store.
  router.post('/manage/canonical/artists/:key/portrait/refetch', ownerOnly, async (req, res) => {
    try {
      const key = String(req.params.key);
      const artist = await store.getArtist(key);
      if (!artist) return res.status(404).json({ error: 'Artist not found.' });
      if (!artist.mbid) return res.status(400).json({ error: 'Artist has no MusicBrainz ID.' });

      const existing = await store.getArtistPortrait(key);
      const unlock = req.body?.unlock === true;
      if (existing?.portraitLocked && !unlock) {
        return res.status(409).json({
          error: 'Portrait is locked. Pass { unlock: true } to replace it from MusicBrainz.',
        });
      }
      if (!deps.portraitStorage) {
        return res.status(503).json({ error: 'Portrait storage is not configured.' });
      }

      const now = deps.now();
      const nowIso = now.toISOString();
      const batch = await resolveArtistPortraitBatch(
        [{ key: artist.key, name: artist.name, mbid: artist.mbid }],
        {
          fetcher: deps.fetcher,
          quotaStore: makeQuotaStore(store),
          downloadImages: true,
          binaryFetcher,
          tokenFetch: deps.tokenFetch,
          spotifyClientId: deps.spotifyClientId,
          spotifyClientSecret: deps.spotifyClientSecret,
          spotifyDailyBudget: deps.spotifyDailyBudget,
          waitTurn: deps.waitTurn,
          now: deps.now,
        },
      );

      const trace = batch.results[0];
      if (!trace) {
        return res.status(500).json({ error: 'Portrait resolution produced no result.' });
      }

      if (trace.status === 'paused') {
        const status = trace.error === 'upstream_429' ? 429 : 503;
        return res.status(status).json({
          error: redactSecrets(trace.errorDetail || 'Portrait lookup is currently paused.'),
          reason: trace.error,
          ...(trace.retryAt ? { retryAt: trace.retryAt } : {}),
        });
      }

      if (trace.status === 'missing') {
        const portrait: ArtistPortrait = {
          artistKey: artist.key,
          mbid: artist.mbid,
          portraitStatus: 'missing',
          portraitSource: 'none',
          ...(trace.spotifyId ? { spotifyId: trace.spotifyId } : {}),
          portraitLocked: false,
          portraitFetchedAt: nowIso,
          ...(trace.error ? { portraitError: trace.error } : {}),
          updatedAt: nowIso,
        };
        await store.upsertArtistPortrait(portrait);
        return res.json({ portrait });
      }

      if (trace.status === 'failed' || !trace.imageBytes) {
        const portrait: ArtistPortrait = {
          artistKey: artist.key,
          mbid: artist.mbid,
          portraitStatus: 'failed',
          ...(trace.spotifyId ? { spotifyId: trace.spotifyId } : {}),
          portraitLocked: false,
          portraitError: trace.error ?? 'fetch_error',
          ...(trace.spotifyUrl ?? trace.imageUrl ? { sourceUrl: trace.spotifyUrl ?? trace.imageUrl } : {}),
          retryAfter: nextPortraitRetryAfter(now, existing),
          updatedAt: nowIso,
        };
        await store.upsertArtistPortrait(portrait);
        return res.json({ portrait });
      }

      try {
        const prepared = await preparePortraitVariants(
          {
            bytes: trace.imageBytes,
            mime: trace.mime,
            source: 'spotify',
          },
          { images: deps.portraitImages ?? null },
        );
        for (const variant of prepared.variants) {
          await deps.portraitStorage.put(variant.key, variant.bytes, variant.contentType);
        }
        const large = trace.largeImageBytes
          ? await storeLargeVariant(trace.largeImageBytes, trace.largeMime, 'spotify', deps)
          : trace.largeImageUrl
            ? {}
            : { lgWidth: 0 };
        const portrait: ArtistPortrait = {
          artistKey: artist.key,
          mbid: artist.mbid,
          portraitStatus: 'ready',
          portraitKey: prepared.portraitKey,
          ...(prepared.portraitKey96 ? { portraitKey96: prepared.portraitKey96 } : {}),
          portraitSource: 'spotify',
          ...(trace.spotifyId ? { spotifyId: trace.spotifyId } : {}),
          portraitLocked: false,
          portraitFetchedAt: nowIso,
          ...(trace.spotifyUrl ?? trace.imageUrl ? { sourceUrl: trace.spotifyUrl ?? trace.imageUrl } : {}),
          width: prepared.width,
          height: prepared.height,
          mime: prepared.mime,
          ...large,
          ...(existing?.portraitKeepSmall ? { portraitKeepSmall: true } : {}),
          updatedAt: nowIso,
        };
        await store.upsertArtistPortrait(portrait);
        return res.json({ portrait });
      } catch (err) {
        const code = err instanceof PortraitResizeError ? err.code : 'storage_error';
        const portrait: ArtistPortrait = {
          artistKey: artist.key,
          mbid: artist.mbid,
          portraitStatus: 'failed',
          ...(trace.spotifyId ? { spotifyId: trace.spotifyId } : {}),
          portraitLocked: false,
          portraitError: code,
          ...(trace.spotifyUrl ?? trace.imageUrl ? { sourceUrl: trace.spotifyUrl ?? trace.imageUrl } : {}),
          retryAfter: nextPortraitRetryAfter(now, existing),
          updatedAt: nowIso,
        };
        await store.upsertArtistPortrait(portrait);
        return res.json({ portrait });
      }
    } catch (err) {
      logServerError('portraitAdminRouter', err);
      res.status(500).json({ error: redactSecrets(err instanceof Error ? err.message : String(err)) });
    }
  });

  // Link a Spotify artist URL / URI / 22-char ID directly and lock the resulting portrait.
  router.post('/manage/canonical/artists/:key/portrait/spotify', ownerOnly, async (req, res) => {
    try {
      const key = String(req.params.key);
      const artist = await store.getArtist(key);
      if (!artist) return res.status(404).json({ error: 'Artist not found.' });

      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!rawUrl) {
        return res.status(400).json({ error: 'Spotify artist URL or ID is required.' });
      }
      const spotifyId = parseSpotifyArtistId(rawUrl);
      if (!spotifyId) {
        return res.status(400).json({ error: 'Enter a valid Spotify artist URL, URI, or 22-character ID.' });
      }
      if (!deps.portraitStorage) {
        return res.status(503).json({ error: 'Portrait storage is not configured.' });
      }

      const spotifyRes = await fetchSpotifyArtistsBatch([spotifyId], {
        fetcher: deps.fetcher,
        quotaStore: makeQuotaStore(store),
        clientId: deps.spotifyClientId,
        clientSecret: deps.spotifyClientSecret,
        dailyBudget: deps.spotifyDailyBudget,
        tokenFetch: deps.tokenFetch,
        waitTurn: deps.waitTurn,
        now: deps.now,
      });

      if (spotifyRes.status === 'paused') {
        const status = spotifyRes.reason === 'upstream_429' ? 429 : 503;
        return res.status(status).json({
          error: redactSecrets(spotifyRes.detail),
          reason: spotifyRes.reason,
          ...(spotifyRes.retryAt ? { retryAt: spotifyRes.retryAt } : {}),
        });
      }
      if (spotifyRes.status === 'error') {
        return res.status(502).json({ error: redactSecrets(spotifyRes.detail) });
      }

      const sp = spotifyRes.artists.get(spotifyId);
      if (!sp || !sp.image) {
        return res.status(422).json({ error: 'That Spotify artist has no usable portrait image.' });
      }

      let bin: FetchBinaryResponse;
      try {
        bin = await binaryFetcher(sp.image.url, deps.waitTurn ? { waitTurn: deps.waitTurn } : undefined);
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err));
        const status =
          err instanceof BinaryFetchError && (err.code === 'download_too_large' || err.code === 'invalid_mime')
            ? 422
            : 502;
        return res.status(status).json({ error: msg });
      }

      let prepared;
      try {
        prepared = await preparePortraitVariants(
          {
            bytes: bin.bytes,
            mime: bin.contentType,
            source: 'spotify',
          },
          { images: deps.portraitImages ?? null },
        );
      } catch (err) {
        if (err instanceof PortraitResizeError) {
          return res.status(err.code === 'transform_failed' ? 500 : 422).json({ error: err.message });
        }
        throw err;
      }

      for (const variant of prepared.variants) {
        await deps.portraitStorage.put(variant.key, variant.bytes, variant.contentType);
      }

      let large: { portraitKeyLg?: string; lgWidth?: number } = { lgWidth: 0 };
      if (sp.largeImage) {
        try {
          const largeBin =
            sp.largeImage.url === sp.image.url
              ? bin
              : await binaryFetcher(sp.largeImage.url, deps.waitTurn ? { waitTurn: deps.waitTurn } : undefined);
          large = await storeLargeVariant(largeBin.bytes, largeBin.contentType, 'spotify', deps);
        } catch (err) {
          console.warn('portraitsAdmin: large variant failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
          large = {};
        }
      }

      const nowIso = deps.now().toISOString();
      const portrait: ArtistPortrait = {
        artistKey: artist.key,
        ...(artist.mbid ? { mbid: artist.mbid } : {}),
        portraitStatus: 'ready',
        portraitKey: prepared.portraitKey,
        ...(prepared.portraitKey96 ? { portraitKey96: prepared.portraitKey96 } : {}),
        ...large,
        portraitSource: 'spotify',
        spotifyId,
        portraitLocked: true,
        portraitFetchedAt: nowIso,
        sourceUrl: `https://open.spotify.com/artist/${spotifyId}`,
        width: prepared.width,
        height: prepared.height,
        mime: prepared.mime,
        updatedAt: nowIso,
      };
      await store.upsertArtistPortrait(portrait);
      return res.json({ portrait });
    } catch (err) {
      logServerError('portraitAdminRouter', err);
      res.status(500).json({ error: redactSecrets(err instanceof Error ? err.message : String(err)) });
    }
  });

  // Upload a custom portrait image (<= 5 MiB, JPEG/PNG/WebP, >= 64x64) and lock it as manual.
  router.post('/manage/canonical/artists/:key/portrait/upload', ownerOnly, async (req, res) => {
    try {
      const key = String(req.params.key);
      const artist = await store.getArtist(key);
      if (!artist) return res.status(404).json({ error: 'Artist not found.' });
      if (!deps.portraitStorage) {
        return res.status(503).json({ error: 'Portrait storage is not configured.' });
      }

      const parsed = parseUploadBody(req.body);
      if (!parsed.ok) {
        return res.status(parsed.status).json({ error: parsed.error });
      }

      const detected = detectImageMime(parsed.bytes);
      if (!detected || detected !== parsed.declaredMime) {
        return res.status(400).json({
          error: 'Image signature does not match declared MIME type (JPEG, PNG, or WebP required).',
        });
      }

      let prepared;
      try {
        prepared = await preparePortraitVariants(
          {
            bytes: parsed.bytes,
            mime: detected,
            source: 'manual',
          },
          {
            images: deps.portraitImages ?? null,
            maxInputBytes: MAX_PORTRAIT_UPLOAD_BYTES,
          },
        );
      } catch (err) {
        if (err instanceof PortraitResizeError) {
          const status =
            err.code === 'download_too_large' ? 413 : err.code === 'transform_failed' ? 500 : 400;
          return res.status(status).json({ error: err.message });
        }
        throw err;
      }

      for (const variant of prepared.variants) {
        await deps.portraitStorage.put(variant.key, variant.bytes, variant.contentType);
      }

      // Owner uploads get a 640 variant when the upload is at least 600 px on its short side.
      const large = await storeLargeVariant(parsed.bytes, detected, 'manual', {
        ...deps,
        maxInputBytes: MAX_PORTRAIT_UPLOAD_BYTES,
      });

      const nowIso = deps.now().toISOString();
      const portrait: ArtistPortrait = {
        artistKey: artist.key,
        ...(artist.mbid ? { mbid: artist.mbid } : {}),
        portraitStatus: 'ready',
        portraitKey: prepared.portraitKey,
        ...(prepared.portraitKey96 ? { portraitKey96: prepared.portraitKey96 } : {}),
        ...large,
        portraitSource: 'manual',
        portraitLocked: true,
        portraitFetchedAt: nowIso,
        width: prepared.width,
        height: prepared.height,
        mime: prepared.mime,
        updatedAt: nowIso,
      };
      await store.upsertArtistPortrait(portrait);
      return res.json({ portrait });
    } catch (err) {
      logServerError('portraitAdminRouter', err);
      res.status(500).json({ error: redactSecrets(err instanceof Error ? err.message : String(err)) });
    }
  });

  // "Keep small (not a photo)": the owner marks a portrait that must never be shown large
  // (docs/specs/artist-photo-showcase.md §1). Toggling it back undoes it; the image is untouched.
  router.post('/manage/canonical/artists/:key/portrait/keep-small', ownerOnly, async (req, res) => {
    try {
      const key = String(req.params.key);
      if (typeof req.body?.keepSmall !== 'boolean') {
        return res.status(400).json({ error: 'keepSmall (boolean) is required.' });
      }
      const existing = await store.getArtistPortrait(key);
      if (!existing || existing.portraitStatus !== 'ready') {
        return res.status(404).json({ error: 'This artist has no portrait to change.' });
      }
      const portrait: ArtistPortrait = {
        ...existing,
        portraitKeepSmall: req.body.keepSmall,
        updatedAt: deps.now().toISOString(),
      };
      if (!req.body.keepSmall) delete portrait.portraitKeepSmall;
      await store.upsertArtistPortrait(portrait);
      return res.json({ portrait });
    } catch (err) {
      logServerError('portraitAdminRouter', err);
      res.status(500).json({ error: redactSecrets(err instanceof Error ? err.message : String(err)) });
    }
  });

  // Suppress (lock to monogram) or restore (unlock and delete suppressed row so auto-fetch resumes).
  router.post('/manage/canonical/artists/:key/portrait/suppress', ownerOnly, async (req, res) => {
    try {
      const key = String(req.params.key);
      const artist = await store.getArtist(key);
      if (!artist) return res.status(404).json({ error: 'Artist not found.' });
      if (typeof req.body?.suppressed !== 'boolean') {
        return res.status(400).json({ error: 'suppressed (boolean) is required.' });
      }

      const existing = await store.getArtistPortrait(key);
      if (req.body.suppressed) {
        const nowIso = deps.now().toISOString();
        const portrait: ArtistPortrait = {
          artistKey: artist.key,
          ...(artist.mbid ? { mbid: artist.mbid } : existing?.mbid ? { mbid: existing.mbid } : {}),
          portraitStatus: 'suppressed',
          portraitSource: 'none',
          ...(existing?.spotifyId ? { spotifyId: existing.spotifyId } : {}),
          portraitLocked: true,
          updatedAt: nowIso,
        };
        await store.upsertArtistPortrait(portrait);
        return res.json({ portrait });
      }

      await store.deleteArtistPortrait(key);
      return res.json({ portrait: null });
    } catch (err) {
      logServerError('portraitAdminRouter', err);
      res.status(500).json({ error: redactSecrets(err instanceof Error ? err.message : String(err)) });
    }
  });

  return router;
}

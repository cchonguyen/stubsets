import {
  BinaryFetchError,
  fetchBinary,
  redactSecrets,
  type AllowedImageMime,
  type FetchBinaryOptions,
  type FetchBinaryResponse,
} from '../lineup/http';
import { artistUrlRels, MusicBrainzUnavailableError } from '../lineup/musicbrainz';
import type { Fetcher } from '../lineup/types';
import {
  fetchSpotifyArtistsBatch,
  type PortraitQuotaStore,
  type SpotifyPauseReason,
} from './spotify';

export interface PortraitResolveInput {
  key: string;
  name: string;
  mbid?: string | null;
}

export type PortraitResolveStatus = 'ready' | 'missing' | 'failed' | 'paused';

export type PortraitResolveError =
  | 'no_mbid'
  | 'no_spotify_rel'
  | 'spotify_no_image'
  | 'upstream_429'
  | 'budget_exhausted'
  | 'spotify_unconfigured'
  | 'mb_unavailable'
  | 'mb_error'
  | 'spotify_error'
  | 'download_too_large'
  | 'invalid_mime'
  | 'download_timeout'
  | 'fetch_error';

export interface PortraitResolveTrace {
  key: string;
  name: string;
  mbid?: string;
  status: PortraitResolveStatus;
  error?: PortraitResolveError;
  errorDetail?: string;
  // Passive zero-extra-request diagnostic from MusicBrainz url-rels.
  hasWikidataRel: boolean;
  steps: string[];
  spotifyId?: string;
  spotifyUrl?: string;
  imageUrl?: string;
  width?: number;
  height?: number;
  mime?: AllowedImageMime;
  bytes?: number;
  imageBytes?: Uint8Array;
  retryAt?: string;
  // Preview of whether the downloaded Spotify image qualifies for the §5.2 store-as-is fast path.
  fastPathEligible?: boolean;
  // Large variant source (docs/specs/artist-photo-showcase.md §1). Best effort: a failed
  // large download never fails the trace; the backfill pass retries it later.
  largeImageUrl?: string;
  largeImageBytes?: Uint8Array;
  largeMime?: AllowedImageMime;
}

export interface ResolvePortraitsOptions {
  fetcher: Fetcher;
  quotaStore?: PortraitQuotaStore;
  // When true (default), downloads image bytes via fetchBinary to validate MIME, magic bytes, and 10 MiB cap.
  downloadImages?: boolean;
  binaryFetcher?: (url: string, opts?: FetchBinaryOptions) => Promise<FetchBinaryResponse>;
  tokenFetch?: typeof fetch;
  spotifyClientId?: string;
  spotifyClientSecret?: string;
  spotifyDailyBudget?: number;
  waitTurn?: (host: string) => Promise<void>;
  now?: () => Date;
}

export interface ResolvePortraitsResult {
  results: PortraitResolveTrace[];
  paused?: {
    reason: 'mb_unavailable' | SpotifyPauseReason;
    retryAt?: string;
    detail?: string;
  };
  spotifyCallsMade: number;
}

export interface PortraitFunnelSummary {
  totalSampled: number;
  noMbid: number;
  mbDirectSpotifyLink: number;
  spotifyPortraitFound: number;
  missingNoSpotifyRel: number;
  missingNoSpotifyRelWithWikidata: number;
  missingSpotifyNoImage: number;
  errorsAndPaused: number;
  failed: number;
  paused: number;
  fastPathEligible: number;
}

export const FAST_PATH_MAX_BYTES = 153_600; // 150 KB (docs/specs/artist-portraits.md §5.2)

export function isFastPathEligible(params: {
  mime?: string;
  width?: number;
  height?: number;
  bytes?: number;
}): boolean {
  const { mime, width, height, bytes } = params;
  if (mime !== 'image/jpeg' && mime !== 'image/webp') return false;
  if (typeof width !== 'number' || typeof height !== 'number' || width <= 0 || height <= 0) return false;
  if (typeof bytes !== 'number' || bytes <= 0 || bytes > FAST_PATH_MAX_BYTES) return false;
  const min = Math.min(width, height);
  const max = Math.max(width, height);
  if (min < 96 || max > 640) return false;
  return max / min <= 1.05;
}

const DEFAULT_MB_RETRY_MS = 5 * 60 * 1000;

interface StageBEntry {
  index: number;
  input: PortraitResolveInput;
  mbid: string;
  spotifyId: string;
  spotifyUrl: string;
  hasWikidataRel: boolean;
}

function mapBinaryError(err: unknown): { code: PortraitResolveError; detail: string } {
  if (err instanceof BinaryFetchError) {
    if (err.code === 'download_too_large') return { code: 'download_too_large', detail: redactSecrets(err.message) };
    if (err.code === 'invalid_mime') return { code: 'invalid_mime', detail: redactSecrets(err.message) };
    if (err.code === 'timeout') return { code: 'download_timeout', detail: redactSecrets(err.message) };
    return { code: 'fetch_error', detail: redactSecrets(err.message) };
  }
  return {
    code: 'fetch_error',
    detail: redactSecrets(err instanceof Error ? err.message : String(err)),
  };
}

// Orchestrates Option B portrait resolution:
// Eligibility (mbid required) -> Stage A (MusicBrainz url-rels) -> Stage B (batched Spotify /v1/artists) ->
// optional fetchBinary validation -> Stage C (silent missing).
// Zero Wikidata or Wikimedia HTTP fetches.
export async function resolveArtistPortraitBatch(
  inputs: PortraitResolveInput[],
  opts: ResolvePortraitsOptions,
): Promise<ResolvePortraitsResult> {
  const now = opts.now ?? (() => new Date());
  const downloadImages = opts.downloadImages ?? true;
  const binaryFetcher = opts.binaryFetcher ?? fetchBinary;

  const results: Array<PortraitResolveTrace | undefined> = new Array(inputs.length);
  const eligible: Array<{ index: number; input: PortraitResolveInput; mbid: string }> = [];

  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    const mbid = input.mbid?.trim() ?? '';
    if (!mbid) {
      results[i] = {
        key: input.key,
        name: input.name,
        status: 'missing',
        error: 'no_mbid',
        hasWikidataRel: false,
        steps: [],
      };
      continue;
    }
    eligible.push({ index: i, input, mbid });
  }

  let paused: ResolvePortraitsResult['paused'];
  const stageBQueue: StageBEntry[] = [];

  // Stage A: MusicBrainz url-rels (direct Spotify artist ID + passive hasWikidataRel).
  for (let pos = 0; pos < eligible.length; pos++) {
    const { index, input, mbid } = eligible[pos];
    try {
      const rels = await artistUrlRels(opts.fetcher, mbid);
      if (!rels.spotifyId || !rels.spotifyUrl) {
        results[index] = {
          key: input.key,
          name: input.name,
          mbid,
          status: 'missing',
          error: 'no_spotify_rel',
          hasWikidataRel: rels.hasWikidataRel,
          steps: ['mb_url_rels'],
        };
        continue;
      }
      stageBQueue.push({
        index,
        input,
        mbid,
        spotifyId: rels.spotifyId,
        spotifyUrl: rels.spotifyUrl,
        hasWikidataRel: rels.hasWikidataRel,
      });
    } catch (err) {
      if (err instanceof MusicBrainzUnavailableError) {
        const retryMs = err.retryAfterSeconds ? err.retryAfterSeconds * 1000 : DEFAULT_MB_RETRY_MS;
        const retryAt = new Date(now().getTime() + retryMs).toISOString();
        const detail = redactSecrets(err.message);
        paused = { reason: 'mb_unavailable', retryAt, detail };
        for (let rem = pos; rem < eligible.length; rem++) {
          const r = eligible[rem];
          results[r.index] = {
            key: r.input.key,
            name: r.input.name,
            mbid: r.mbid,
            status: 'paused',
            error: 'mb_unavailable',
            errorDetail: detail,
            retryAt,
            hasWikidataRel: false,
            steps: rem === pos ? ['mb_url_rels'] : [],
          };
        }
        break;
      }
      results[index] = {
        key: input.key,
        name: input.name,
        mbid,
        status: 'failed',
        error: 'mb_error',
        errorDetail: redactSecrets(err instanceof Error ? err.message : String(err)),
        hasWikidataRel: false,
        steps: ['mb_url_rels'],
      };
    }
  }

  let spotifyCallsMade = 0;

  // Stage B: Batched Spotify /v1/artists?ids=
  if (stageBQueue.length > 0) {
    const spotifyResult = await fetchSpotifyArtistsBatch(
      stageBQueue.map((e) => e.spotifyId),
      {
        fetcher: opts.fetcher,
        quotaStore: opts.quotaStore,
        clientId: opts.spotifyClientId,
        clientSecret: opts.spotifyClientSecret,
        dailyBudget: opts.spotifyDailyBudget,
        tokenFetch: opts.tokenFetch,
        waitTurn: opts.waitTurn,
        now,
      },
    );
    spotifyCallsMade = spotifyResult.callsMade;

    if (spotifyResult.status === 'paused' && !paused) {
      paused = {
        reason: spotifyResult.reason,
        retryAt: spotifyResult.retryAt,
        detail: spotifyResult.detail,
      };
    }

    const downloadCache = new Map<string, FetchBinaryResponse>();

    for (const entry of stageBQueue) {
      const sp = spotifyResult.artists.get(entry.spotifyId);
      if (!sp) {
        if (spotifyResult.status === 'paused') {
          results[entry.index] = {
            key: entry.input.key,
            name: entry.input.name,
            mbid: entry.mbid,
            status: 'paused',
            error: spotifyResult.reason,
            errorDetail: spotifyResult.detail,
            retryAt: spotifyResult.retryAt,
            hasWikidataRel: entry.hasWikidataRel,
            spotifyId: entry.spotifyId,
            spotifyUrl: entry.spotifyUrl,
            steps: ['mb_url_rels', 'spotify_batch'],
          };
        } else {
          results[entry.index] = {
            key: entry.input.key,
            name: entry.input.name,
            mbid: entry.mbid,
            status: 'failed',
            error: 'spotify_error',
            errorDetail: spotifyResult.status === 'error' ? spotifyResult.detail : 'Spotify batch returned no entry.',
            hasWikidataRel: entry.hasWikidataRel,
            spotifyId: entry.spotifyId,
            spotifyUrl: entry.spotifyUrl,
            steps: ['mb_url_rels', 'spotify_batch'],
          };
        }
        continue;
      }

      if (!sp.image) {
        results[entry.index] = {
          key: entry.input.key,
          name: entry.input.name,
          mbid: entry.mbid,
          status: 'missing',
          error: 'spotify_no_image',
          hasWikidataRel: entry.hasWikidataRel,
          spotifyId: entry.spotifyId,
          spotifyUrl: sp.spotifyUrl,
          steps: ['mb_url_rels', 'spotify_batch'],
        };
        continue;
      }

      const width = sp.image.width ?? undefined;
      const height = sp.image.height ?? undefined;

      if (!downloadImages) {
        results[entry.index] = {
          key: entry.input.key,
          name: entry.input.name,
          mbid: entry.mbid,
          status: 'ready',
          hasWikidataRel: entry.hasWikidataRel,
          spotifyId: entry.spotifyId,
          spotifyUrl: sp.spotifyUrl,
          imageUrl: sp.image.url,
          width,
          height,
          steps: ['mb_url_rels', 'spotify_batch'],
        };
        continue;
      }

      try {
        let bin = downloadCache.get(sp.image.url);
        if (!bin) {
          bin = await binaryFetcher(sp.image.url, opts.waitTurn ? { waitTurn: opts.waitTurn } : undefined);
          downloadCache.set(sp.image.url, bin);
        }
        const fastPathEligible = isFastPathEligible({
          mime: bin.contentType,
          width,
          height,
          bytes: bin.bytes.byteLength,
        });
        results[entry.index] = {
          key: entry.input.key,
          name: entry.input.name,
          mbid: entry.mbid,
          status: 'ready',
          hasWikidataRel: entry.hasWikidataRel,
          spotifyId: entry.spotifyId,
          spotifyUrl: sp.spotifyUrl,
          imageUrl: sp.image.url,
          width,
          height,
          mime: bin.contentType,
          bytes: bin.bytes.byteLength,
          imageBytes: bin.bytes,
          fastPathEligible,
          steps: ['mb_url_rels', 'spotify_batch', 'download'],
        };
        const large = sp.largeImage;
        if (large) {
          const trace = results[entry.index]!;
          trace.largeImageUrl = large.url;
          let largeBin: FetchBinaryResponse | undefined = downloadCache.get(large.url);
          if (!largeBin) {
            try {
              largeBin = await binaryFetcher(large.url, opts.waitTurn ? { waitTurn: opts.waitTurn } : undefined);
              downloadCache.set(large.url, largeBin);
            } catch (err) {
              console.warn('portraits: large image download failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
              largeBin = undefined;
            }
          }
          if (largeBin) {
            trace.largeImageBytes = largeBin.bytes;
            trace.largeMime = largeBin.contentType;
            trace.steps.push('download_large');
          }
        }
      } catch (err) {
        const mapped = mapBinaryError(err);
        results[entry.index] = {
          key: entry.input.key,
          name: entry.input.name,
          mbid: entry.mbid,
          status: 'failed',
          error: mapped.code,
          errorDetail: mapped.detail,
          hasWikidataRel: entry.hasWikidataRel,
          spotifyId: entry.spotifyId,
          spotifyUrl: sp.spotifyUrl,
          imageUrl: sp.image.url,
          width,
          height,
          steps: ['mb_url_rels', 'spotify_batch', 'download'],
        };
      }
    }
  }

  return {
    results: results as PortraitResolveTrace[],
    ...(paused ? { paused } : {}),
    spotifyCallsMade,
  };
}

export function summarizeResolutionFunnel(results: PortraitResolveTrace[]): PortraitFunnelSummary {
  let noMbid = 0;
  let mbDirectSpotifyLink = 0;
  let spotifyPortraitFound = 0;
  let missingNoSpotifyRel = 0;
  let missingNoSpotifyRelWithWikidata = 0;
  let missingSpotifyNoImage = 0;
  let failed = 0;
  let paused = 0;
  let fastPathEligible = 0;

  for (const r of results) {
    if (r.spotifyId) mbDirectSpotifyLink++;
    if (r.status === 'ready') {
      spotifyPortraitFound++;
      if (r.fastPathEligible) fastPathEligible++;
    } else if (r.status === 'missing') {
      if (r.error === 'no_mbid') {
        noMbid++;
      } else if (r.error === 'no_spotify_rel') {
        missingNoSpotifyRel++;
        if (r.hasWikidataRel) missingNoSpotifyRelWithWikidata++;
      } else if (r.error === 'spotify_no_image') {
        missingSpotifyNoImage++;
      }
    } else if (r.status === 'failed') {
      failed++;
    } else if (r.status === 'paused') {
      paused++;
    }
  }

  return {
    totalSampled: results.length,
    noMbid,
    mbDirectSpotifyLink,
    spotifyPortraitFound,
    missingNoSpotifyRel,
    missingNoSpotifyRelWithWikidata,
    missingSpotifyNoImage,
    errorsAndPaused: failed + paused,
    failed,
    paused,
    fastPathEligible,
  };
}

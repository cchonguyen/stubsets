import { currentBudget } from '../lineup/budget';
import { HOST_INTERVAL_MS, redactSecrets, userAgent } from '../lineup/http';
import type { Fetcher, QuotaUsage } from '../lineup/types';

export const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
export const SPOTIFY_ARTISTS_URL = 'https://api.spotify.com/v1/artists';
export const SPOTIFY_BATCH_SIZE = 50;
export const DEFAULT_SPOTIFY_DAILY_BUDGET = 100;
export const SPOTIFY_BREAKER_MIN_COOLDOWN_SEC = 900; // 15 minutes
export const SPOTIFY_BREAKER_KEY = 'spotify:portraits:breaker';
const TOKEN_REFRESH_MARGIN_MS = 60_000;
const SPOTIFY_TIMEOUT_MS = 10_000;

export interface PortraitQuotaStore {
  getQuota(key: string): Promise<QuotaUsage | null>;
  setQuota(usage: QuotaUsage): Promise<void>;
}

export function createInMemoryQuotaStore(initial?: Record<string, QuotaUsage>): PortraitQuotaStore {
  const map = new Map<string, QuotaUsage>(Object.entries(initial ?? {}));
  return {
    async getQuota(key: string): Promise<QuotaUsage | null> {
      const found = map.get(key);
      return found ? { ...found } : null;
    },
    async setQuota(usage: QuotaUsage): Promise<void> {
      map.set(usage.key, { ...usage });
    },
  };
}

export function spotifyDailyBudgetKey(now: Date): string {
  return `spotify:portraits:day:${now.toISOString().slice(0, 10)}`;
}

export function nextUtcMidnightIso(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

export function parseDailyBudget(raw?: string): number {
  if (!raw) return DEFAULT_SPOTIFY_DAILY_BUDGET;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_SPOTIFY_DAILY_BUDGET;
}

export function parseRetryAfterSeconds(raw: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) return Math.ceil(numeric);
  const parsedDate = Date.parse(trimmed);
  if (Number.isNaN(parsedDate)) return undefined;
  const diffSec = Math.ceil((parsedDate - nowMs) / 1000);
  return diffSec > 0 ? diffSec : undefined;
}

const SPOTIFY_ID_RAW_RE = /^[A-Za-z0-9]{22}$/;
const SPOTIFY_URI_RE = /^spotify:artist:([A-Za-z0-9]{22})$/i;
const SPOTIFY_URL_RE = /^https?:\/\/(?:open|play)\.spotify\.com\/artist\/([A-Za-z0-9]{22})(?:[/?#]|$)/i;

export function parseSpotifyArtistId(input: string): string | null {
  const trimmed = input.trim();
  if (SPOTIFY_ID_RAW_RE.test(trimmed)) return trimmed;
  const uriMatch = SPOTIFY_URI_RE.exec(trimmed);
  if (uriMatch) return uriMatch[1];
  const urlMatch = SPOTIFY_URL_RE.exec(trimmed);
  if (urlMatch) return urlMatch[1];
  return null;
}

export interface SpotifyImage {
  url: string;
  width: number | null;
  height: number | null;
}

export interface SpotifyArtistPortraitCandidate {
  id: string;
  name?: string;
  spotifyUrl: string;
  image: SpotifyImage | null;
  // Large variant source (docs/specs/artist-photo-showcase.md §1): short side >= 600, else null.
  largeImage?: SpotifyImage | null;
}

interface SpotifyArtistRaw {
  id?: string;
  name?: string;
  external_urls?: { spotify?: string };
  images?: Array<{ url?: string; width?: number | null; height?: number | null }>;
}

// Selects the best portrait image from Spotify's images[] array per docs/specs/artist-portraits.md §3.3:
// 1. Smallest square-ish (max/min <= 1.2) image with width >= 300 (prefers 320x320 over 640x640)
// 2. Otherwise closest square-ish image with width >= 256
// 3. Otherwise largest square-ish image with width >= 96
// 4. Otherwise first unknown-dimension HTTPS image as last resort; else null.
export function selectSpotifyPortraitImage(
  images: Array<{ url?: string; width?: number | null; height?: number | null }> | undefined,
): SpotifyImage | null {
  const validHttps: SpotifyImage[] = [];
  for (const img of images ?? []) {
    if (typeof img?.url !== 'string' || !/^https:\/\//i.test(img.url.trim())) continue;
    validHttps.push({
      url: img.url.trim(),
      width: typeof img.width === 'number' && Number.isFinite(img.width) ? img.width : null,
      height: typeof img.height === 'number' && Number.isFinite(img.height) ? img.height : null,
    });
  }
  if (validHttps.length === 0) return null;

  const withDims = validHttps.filter(
    (img): img is SpotifyImage & { width: number; height: number } =>
      img.width !== null && img.height !== null && img.width > 0 && img.height > 0,
  );
  const unknownDims = validHttps.filter(
    (img) => img.width === null || img.height === null || img.width <= 0 || img.height <= 0,
  );

  const squareish = withDims.filter((img) => {
    const min = Math.min(img.width, img.height);
    const max = Math.max(img.width, img.height);
    return max / min <= 1.2;
  });

  const atLeast300 = squareish.filter((img) => img.width >= 300).sort((a, b) => a.width - b.width || a.height - b.height);
  if (atLeast300.length > 0) return atLeast300[0];

  const atLeast256 = squareish.filter((img) => img.width >= 256).sort((a, b) => a.width - b.width || a.height - b.height);
  if (atLeast256.length > 0) return atLeast256[0];

  const atLeast96 = squareish.filter((img) => img.width >= 96).sort((a, b) => b.width - a.width || b.height - a.height);
  if (atLeast96.length > 0) return atLeast96[0];

  if (withDims.length === 0 && unknownDims.length > 0) return unknownDims[0];
  return null;
}

export const LARGE_PORTRAIT_MIN_LONG_SIDE = 600;
export const LARGE_PORTRAIT_MIN_SHORT_SIDE = 420;
export const LARGE_PORTRAIT_MAX_RATIO = 1.6;

// Picks the source for the large (640 px) variant: the largest HTTPS image with a long side of at
// least 600 px, short side of at least 420 px, and aspect ratio <= 1.6 (covers standard 1:1, 4:5,
// 3:4, and 2:3 artist press photos without stretching small thumbnails or wide banners).
// Unknown sizes never qualify, so a small image is never stretched to banner size.
export function selectSpotifyLargeImage(
  images: Array<{ url?: string; width?: number | null; height?: number | null }> | undefined,
): SpotifyImage | null {
  let best: { url: string; width: number; height: number } | null = null;
  for (const img of images ?? []) {
    if (typeof img?.url !== 'string' || !/^https:\/\//i.test(img.url.trim())) continue;
    const w = typeof img.width === 'number' && Number.isFinite(img.width) ? img.width : 0;
    const h = typeof img.height === 'number' && Number.isFinite(img.height) ? img.height : 0;
    const min = Math.min(w, h);
    const max = Math.max(w, h);
    if (max < LARGE_PORTRAIT_MIN_LONG_SIDE || min < LARGE_PORTRAIT_MIN_SHORT_SIDE || max / min > LARGE_PORTRAIT_MAX_RATIO) continue;
    if (!best || min > Math.min(best.width, best.height)) best = { url: img.url.trim(), width: w, height: h };
  }
  return best;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

const tokenCache = new Map<string, CachedToken>();
const tokenNextSlot = new Map<string, number>();

export function clearSpotifyTokenCache(): void {
  tokenCache.clear();
}

async function waitTokenHostTurn(host: string): Promise<void> {
  const interval = HOST_INTERVAL_MS[host] ?? 500;
  const now = Date.now();
  const slot = Math.max(now, tokenNextSlot.get(host) ?? 0);
  tokenNextSlot.set(host, slot + interval);
  if (slot > now) await new Promise((r) => setTimeout(r, slot - now));
}

type TokenResult =
  | { ok: true; accessToken: string }
  | { ok: false; kind: 'rate_limited'; retryAfterSec?: number; detail: string }
  | { ok: false; kind: 'error'; detail: string };

const defaultTokenFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

async function getSpotifyAccessToken(opts: {
  clientId: string;
  clientSecret: string;
  nowMs: number;
  tokenFetch: typeof fetch;
  waitTurn: (host: string) => Promise<void>;
}): Promise<TokenResult> {
  const cached = tokenCache.get(opts.clientId);
  if (cached && cached.expiresAtMs - TOKEN_REFRESH_MARGIN_MS > opts.nowMs) {
    return { ok: true, accessToken: cached.accessToken };
  }

  const { tokenFetch } = opts;
  await opts.waitTurn('accounts.spotify.com');
  currentBudget()?.take();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SPOTIFY_TIMEOUT_MS);
  try {
    const basic = btoa(`${opts.clientId}:${opts.clientSecret}`);
    const res = await tokenFetch(SPOTIFY_TOKEN_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${basic}`,
        'User-Agent': userAgent(),
      },
      body: 'grant_type=client_credentials',
    });

    if (res.status === 429) {
      const retryAfterSec = parseRetryAfterSeconds(res.headers.get('retry-after'), opts.nowMs);
      await res.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        kind: 'rate_limited',
        retryAfterSec,
        detail: 'Spotify token endpoint returned HTTP 429.',
      };
    }

    if (res.status < 200 || res.status >= 300) {
      await res.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        kind: 'error',
        detail: `Spotify token request failed (HTTP ${res.status}).`,
      };
    }

    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token || typeof body.access_token !== 'string') {
      return { ok: false, kind: 'error', detail: 'Spotify token response omitted access_token.' };
    }
    const expiresInSec = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600;
    tokenCache.set(opts.clientId, {
      accessToken: body.access_token,
      expiresAtMs: opts.nowMs + expiresInSec * 1000,
    });
    return { ok: true, accessToken: body.access_token };
  } catch (err) {
    const msg = controller.signal.aborted
      ? `Spotify token request timed out after ${SPOTIFY_TIMEOUT_MS}ms.`
      : `Spotify token request failed: ${err instanceof Error ? err.message : String(err)}`;
    return { ok: false, kind: 'error', detail: redactSecrets(msg) };
  } finally {
    clearTimeout(timer);
  }
}

export type SpotifyPauseReason = 'spotify_unconfigured' | 'budget_exhausted' | 'upstream_429';

export interface SpotifyBatchOptions {
  fetcher: Fetcher;
  quotaStore?: PortraitQuotaStore;
  clientId?: string;
  clientSecret?: string;
  dailyBudget?: number;
  tokenFetch?: typeof fetch;
  waitTurn?: (host: string) => Promise<void>;
  now?: () => Date;
}

export type SpotifyBatchResult =
  | {
      status: 'ok';
      artists: Map<string, SpotifyArtistPortraitCandidate>;
      callsMade: number;
    }
  | {
      status: 'paused';
      reason: SpotifyPauseReason;
      retryAt?: string;
      detail: string;
      artists: Map<string, SpotifyArtistPortraitCandidate>;
      callsMade: number;
    }
  | {
      status: 'error';
      detail: string;
      artists: Map<string, SpotifyArtistPortraitCandidate>;
      callsMade: number;
    };

async function tripBreaker(
  quotaStore: PortraitQuotaStore,
  priorBreaker: QuotaUsage | null,
  retryAfterSec: number | undefined,
  nowMs: number,
): Promise<string> {
  const cooldownSec = Math.max(retryAfterSec ?? 0, SPOTIFY_BREAKER_MIN_COOLDOWN_SEC);
  const retryAt = new Date(nowMs + cooldownSec * 1000).toISOString();
  await quotaStore.setQuota({
    key: SPOTIFY_BREAKER_KEY,
    used: (priorBreaker?.used ?? 0) + 1,
    exhaustedUntil: retryAt,
  });
  return retryAt;
}

// Stage B of canonical artist portrait resolution (docs/specs/artist-portraits.md §3.3):
// fetches artist metadata per artist via GET /v1/artists/{id} (Spotify Dev Mode apps
// return 403 on the multi-ID /v1/artists?ids= endpoint) with a persisted daily budget
// (1 call per artist) and >=15-minute 429 circuit breaker. Pausing preserves already-
// fetched artists and never marks remaining artists as 'missing'.
export async function fetchSpotifyArtistsBatch(
  spotifyIds: string[],
  opts: SpotifyBatchOptions,
): Promise<SpotifyBatchResult> {
  const uniqueIds = [...new Set(spotifyIds.map((id) => id.trim()).filter(Boolean))];
  const artists = new Map<string, SpotifyArtistPortraitCandidate>();
  if (uniqueIds.length === 0) {
    return { status: 'ok', artists, callsMade: 0 };
  }

  const clientId = (opts.clientId ?? process.env.SPOTIFY_CLIENT_ID ?? '').trim();
  const clientSecret = (opts.clientSecret ?? process.env.SPOTIFY_CLIENT_SECRET ?? '').trim();
  if (!clientId || !clientSecret) {
    return {
      status: 'paused',
      reason: 'spotify_unconfigured',
      detail: 'SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET are required for Spotify portrait lookup.',
      artists,
      callsMade: 0,
    };
  }

  const now = opts.now ? opts.now() : new Date();
  const nowMs = now.getTime();
  const quotaStore = opts.quotaStore ?? createInMemoryQuotaStore();
  const dailyBudget = opts.dailyBudget ?? parseDailyBudget(process.env.SPOTIFY_PORTRAIT_DAILY_BUDGET);

  const breaker = await quotaStore.getQuota(SPOTIFY_BREAKER_KEY);
  if (breaker?.exhaustedUntil) {
    const untilMs = Date.parse(breaker.exhaustedUntil);
    if (!Number.isNaN(untilMs) && untilMs > nowMs) {
      return {
        status: 'paused',
        reason: 'upstream_429',
        retryAt: breaker.exhaustedUntil,
        detail: `Spotify 429 circuit breaker active until ${breaker.exhaustedUntil}.`,
        artists,
        callsMade: 0,
      };
    }
  }

  const dailyKey = spotifyDailyBudgetKey(now);
  const dailyQuota = await quotaStore.getQuota(dailyKey);
  let usedToday = dailyQuota?.used ?? 0;
  let callsMade = 0;

  const persistDailyUsage = async () => {
    if (callsMade > 0) {
      await quotaStore.setQuota({
        key: dailyKey,
        used: usedToday,
        ...(usedToday >= dailyBudget ? { exhaustedUntil: nextUtcMidnightIso(now) } : {}),
      });
    }
  };

  if (usedToday >= dailyBudget) {
    return {
      status: 'paused',
      reason: 'budget_exhausted',
      retryAt: nextUtcMidnightIso(now),
      detail: `Spotify daily portrait budget exhausted (${usedToday}/${dailyBudget}).`,
      artists,
      callsMade: 0,
    };
  }

  const tokenFetch = opts.tokenFetch ?? defaultTokenFetch;
  const waitTurn = opts.waitTurn ?? waitTokenHostTurn;

  for (const artistId of uniqueIds) {
    if (usedToday >= dailyBudget) {
      await persistDailyUsage();
      return {
        status: 'paused',
        reason: 'budget_exhausted',
        retryAt: nextUtcMidnightIso(now),
        detail: `Spotify daily portrait budget exhausted (${usedToday}/${dailyBudget}).`,
        artists,
        callsMade,
      };
    }

    const tokenRes = await getSpotifyAccessToken({
      clientId,
      clientSecret,
      nowMs,
      tokenFetch,
      waitTurn,
    });
    if (!tokenRes.ok) {
      await persistDailyUsage();
      if (tokenRes.kind === 'rate_limited') {
        const retryAt = await tripBreaker(quotaStore, breaker, tokenRes.retryAfterSec, nowMs);
        return {
          status: 'paused',
          reason: 'upstream_429',
          retryAt,
          detail: tokenRes.detail,
          artists,
          callsMade,
        };
      }
      return {
        status: 'error',
        detail: tokenRes.detail,
        artists,
        callsMade,
      };
    }

    const url = `${SPOTIFY_ARTISTS_URL}/${encodeURIComponent(artistId)}`;

    let res;
    try {
      res = await opts.fetcher.get(url, {
        headers: {
          Authorization: `Bearer ${tokenRes.accessToken}`,
          Accept: 'application/json',
        },
        timeoutMs: SPOTIFY_TIMEOUT_MS,
        maxRetries: 0,
      });
    } catch (err) {
      await persistDailyUsage();
      return {
        status: 'error',
        detail: redactSecrets(
          `Spotify artist request failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
        artists,
        callsMade,
      };
    }

    usedToday += 1;
    callsMade += 1;

    if (res.status === 429) {
      const retryAfterSec = parseRetryAfterSeconds(res.headers['retry-after'], nowMs);
      await persistDailyUsage();
      const retryAt = await tripBreaker(quotaStore, breaker, retryAfterSec, nowMs);
      return {
        status: 'paused',
        reason: 'upstream_429',
        retryAt,
        detail: `Spotify /v1/artists/${artistId} returned HTTP 429; circuit breaker set until ${retryAt}.`,
        artists,
        callsMade,
      };
    }

    if (res.status === 404) {
      artists.set(artistId, {
        id: artistId,
        spotifyUrl: `https://open.spotify.com/artist/${artistId}`,
        image: null,
      });
      continue;
    }

    if (res.status === 401) {
      // Cached token may have been revoked early; clear cache and report transient error.
      tokenCache.delete(clientId);
      await persistDailyUsage();
      return {
        status: 'error',
        detail: `Spotify /v1/artists/${artistId} returned HTTP 401 (unauthorized).`,
        artists,
        callsMade,
      };
    }

    if (res.status < 200 || res.status >= 300) {
      await persistDailyUsage();
      return {
        status: 'error',
        detail: `Spotify /v1/artists/${artistId} returned HTTP ${res.status}.`,
        artists,
        callsMade,
      };
    }

    let raw: SpotifyArtistRaw;
    try {
      raw = JSON.parse(res.body) as SpotifyArtistRaw;
    } catch {
      await persistDailyUsage();
      return {
        status: 'error',
        detail: `Spotify /v1/artists/${artistId} returned invalid JSON.`,
        artists,
        callsMade,
      };
    }

    const resolvedId = raw.id || artistId;
    artists.set(artistId, {
      id: resolvedId,
      ...(raw.name ? { name: raw.name } : {}),
      spotifyUrl: raw.external_urls?.spotify ?? `https://open.spotify.com/artist/${resolvedId}`,
      image: selectSpotifyPortraitImage(raw.images),
      largeImage: selectSpotifyLargeImage(raw.images),
    });
  }

  await persistDailyUsage();
  return { status: 'ok', artists, callsMade };
}

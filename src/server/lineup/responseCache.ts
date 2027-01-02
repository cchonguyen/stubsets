import { createHash } from 'node:crypto';
import type { Fetcher, FetchResponse } from './types';
import type { LineupStore } from './store/types';
import { redactSecrets } from './http';

// A 24-hour cache of raw upstream responses, so two people asking about the
// same event on the same day cost one request. Off unless SOURCE_CACHE=on.
//
// Only hosts whose terms allow it are listed. Ticketmaster's Discovery terms
// let an app keep Event Content "for reasonable periods in order to provide
// the service"; 24 hours is that. Brave Search's terms forbid storing or
// caching Search Results beyond transient storage, so Brave is never cached
// and must never be added here. Pages the app reads for a lineup are not
// cached here: they are already kept as source documents with their quotes.
//
// What is stored is the raw response only. Stage 1 assembly still runs per
// member, and no typed personal field is in a cache key: the key is the
// request URL with the API key removed.
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const MB_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const CACHEABLE_HOSTS = new Set(['app.ticketmaster.com', 'musicbrainz.org']);
export const R2_SOURCE_CACHE_PREFIX = 'source-cache/';
const SECRET_PARAMS = ['apikey', 'api_key', 'key', 'token'];

export interface R2ResponseCacheBucket {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  delete?(key: string): Promise<unknown>;
}

/**
 * Redirects `getCachedResponse` / `putCachedResponse` / `purgeCachedResponses` to a private
 * Cloudflare R2 prefix ($0 egress) instead of Supabase Postgres `source_response_cache`.
 * Preserves the R2 cache across `forUser()` scopes.
 */
export function withR2ResponseCache<T extends LineupStore>(store: T, bucket: R2ResponseCacheBucket): T {
  const objectKey = (key: string) => `${R2_SOURCE_CACHE_PREFIX}${key}.json`;

  const getCachedResponse = async (key: string, now: Date): Promise<CachedResponse | null> => {
    try {
      const obj = await bucket.get(objectKey(key));
      if (!obj) return null;
      const parsed = JSON.parse(await obj.text()) as Partial<CachedResponse>;
      if (
        typeof parsed.key !== 'string' ||
        typeof parsed.sourceType !== 'string' ||
        typeof parsed.status !== 'number' ||
        typeof parsed.body !== 'string' ||
        typeof parsed.fetchedAt !== 'string' ||
        typeof parsed.expiresAt !== 'string'
      ) {
        return null;
      }
      if (parsed.expiresAt <= now.toISOString()) {
        if (typeof bucket.delete === 'function') {
          void Promise.resolve(bucket.delete(objectKey(key))).catch(() => undefined);
        }
        return null;
      }
      return parsed as CachedResponse;
    } catch (err) {
      console.warn('R2 getCachedResponse failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
      return null;
    }
  };

  const putCachedResponse = async (entry: CachedResponse): Promise<void> => {
    try {
      await bucket.put(objectKey(entry.key), JSON.stringify(entry), {
        httpMetadata: { contentType: 'application/json' },
      });
    } catch (err) {
      console.warn('R2 putCachedResponse failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
    }
  };

  const purgeCachedResponses = async (): Promise<number> => 0;

  return new Proxy(store, {
    get(target, prop, receiver) {
      if (prop === 'getCachedResponse') return getCachedResponse;
      if (prop === 'putCachedResponse') return putCachedResponse;
      if (prop === 'purgeCachedResponses') return purgeCachedResponses;
      if (prop === 'forUser' && typeof target.forUser === 'function') {
        return (...args: Parameters<NonNullable<LineupStore['forUser']>>) =>
          withR2ResponseCache(target.forUser!(...args), bucket);
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export interface CachedResponse {
  key: string;
  sourceType: string;
  status: number;
  body: string;
  fetchedAt: string;
  expiresAt: string;
}

export function cacheKey(rawUrl: string): { host: string; key: string } {
  const url = new URL(rawUrl);
  for (const p of SECRET_PARAMS) url.searchParams.delete(p);
  url.searchParams.sort();
  url.hash = '';
  const host = url.hostname.toLowerCase();
  return { host, key: createHash('sha256').update(`${host}${url.pathname}?${url.searchParams.toString()}`).digest('hex') };
}

export function cachingFetcher(inner: Fetcher, store: LineupStore, now: () => Date = () => new Date()): Fetcher {
  return {
    async get(url, init) {
      let target: { host: string; key: string } | null = null;
      try {
        const k = cacheKey(url);
        if (CACHEABLE_HOSTS.has(k.host)) target = k;
      } catch {
        // Not a URL the cache understands; let the fetcher refuse or fetch it.
      }
      if (!target || !store.getCachedResponse) return inner.get(url, init);
      const hit = await store.getCachedResponse(target.key, now());
      if (hit) return { url, status: hit.status, headers: { 'x-cache': 'hit' }, body: hit.body } satisfies FetchResponse;
      const res = await inner.get(url, init);
      // Only a good answer is kept; an error or a rate limit is not.
      if (res.status === 200 && store.putCachedResponse) {
        const at = now();
        const isMb = target.host === 'musicbrainz.org';
        const ttl = isMb ? MB_CACHE_TTL_MS : CACHE_TTL_MS;
        await store.putCachedResponse({
          key: target.key,
          sourceType: isMb ? 'musicbrainz' : 'ticketmaster',
          status: res.status,
          body: res.body,
          fetchedAt: at.toISOString(),
          expiresAt: new Date(at.getTime() + ttl).toISOString(),
        });
      }
      return res;
    },
  };
}

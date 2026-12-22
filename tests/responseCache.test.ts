import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { CACHEABLE_HOSTS, cacheKey, cachingFetcher, CACHE_TTL_MS, R2_SOURCE_CACHE_PREFIX, withR2ResponseCache } from '../src/server/lineup/responseCache.ts';
import type { Fetcher } from '../src/server/lineup/types.ts';

const TM = 'https://app.ticketmaster.com/discovery/v2/events.json?keyword=Fest&apikey=SECRET1&size=5';

function setup(status = 200) {
  const calls: string[] = [];
  const inner: Fetcher = { async get(url) { calls.push(url); return { url, status, headers: {}, body: `body-${calls.length}` }; } };
  return { calls, inner };
}
async function store() {
  return new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'cache-')));
}

test('cache: the key ignores the API key and parameter order, and differs by query', () => {
  const a = cacheKey(TM).key;
  assert.equal(cacheKey('https://app.ticketmaster.com/discovery/v2/events.json?size=5&apikey=OTHER&keyword=Fest').key, a);
  assert.notEqual(cacheKey(TM.replace('Fest', 'Other')).key, a);
  assert.ok(!JSON.stringify(cacheKey(TM)).includes('SECRET1'));
});

test('cache: a Ticketmaster response is reused for 24 hours, then fetched again', async () => {
  const s = await store();
  const { calls, inner } = setup();
  let now = new Date('2026-10-29T12:00:00Z');
  const f = cachingFetcher(inner, s, () => now);
  assert.equal((await f.get(TM)).body, 'body-1');
  assert.equal((await f.get(TM.replace('SECRET1', 'ANOTHER_KEY'))).body, 'body-1');
  assert.equal(calls.length, 1);
  now = new Date(now.getTime() + CACHE_TTL_MS - 1000);
  assert.equal((await f.get(TM)).body, 'body-1');
  now = new Date(now.getTime() + 2000);
  assert.equal((await f.get(TM)).body, 'body-2');
  assert.equal(calls.length, 2);
});

test('cache: Brave Search and every other host are never stored', async () => {
  assert.deepEqual([...CACHEABLE_HOSTS], ['app.ticketmaster.com', 'musicbrainz.org']);
  const s = await store();
  const { calls, inner } = setup();
  const f = cachingFetcher(inner, s);
  for (const url of ['https://api.search.brave.com/res/v1/web/search?q=fest', 'https://clashfinder.com/data/event/x.json', 'https://example.com/lineup']) {
    await f.get(url);
    await f.get(url);
  }
  assert.equal(calls.length, 6);
  assert.deepEqual(Object.keys(((s as any).state ?? (await (s as any).load()))?.responseCache ?? {}), []);
});

test('cache: errors and rate limits are not kept', async () => {
  const s = await store();
  const { calls, inner } = setup(429);
  const f = cachingFetcher(inner, s);
  await f.get(TM);
  await f.get(TM);
  assert.equal(calls.length, 2);
});

test('cache: musicbrainz.org 200 responses are cached for 7 days', async () => {
  const s = await store();
  const { calls, inner } = setup();
  let t = new Date('2026-12-01T00:00:00Z');
  const f = cachingFetcher(inner, s, () => t);
  const mbUrl = 'https://musicbrainz.org/ws/2/artist/?query=artist%3A%22Tsha%22&fmt=json';
  await f.get(mbUrl);
  t = new Date('2026-12-03T00:00:00Z');
  const hit = await f.get(mbUrl);
  assert.equal(calls.length, 1);
  assert.equal(hit.headers['x-cache'], 'hit');
});

test('migration 0083 allows 7-day TTL for musicbrainz and keeps 24-hour cap for other sources', async () => {
  const sql = await readFile(path.resolve('supabase/migrations/0083_musicbrainz_cache_ttl.sql'), 'utf8');
  assert.match(sql, /drop constraint if exists source_response_cache_ttl/i);
  assert.match(sql, /source_type\s*=\s*'musicbrainz'\s+and\s+expires_at\s*<=\s*fetched_at\s*\+\s*interval\s*'7 days'/i);
  assert.match(sql, /source_type\s*<>\s*'musicbrainz'\s+and\s+expires_at\s*<=\s*fetched_at\s*\+\s*interval\s*'24 hours'/i);
});

test('withR2ResponseCache stores and reads cache in R2 with zero Postgres source_response_cache calls', async () => {
  const objects = new Map<string, string>();
  const deleted: string[] = [];
  const fakeR2 = {
    async get(key: string) {
      const value = objects.get(key);
      return value === undefined ? null : { async text() { return value; } };
    },
    async put(key: string, value: string) {
      objects.set(key, value);
    },
    async delete(key: string) {
      deleted.push(key);
      objects.delete(key);
    },
  };

  let dbReads = 0;
  let dbWrites = 0;
  const base = await store();
  const guardedBase = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'getCachedResponse') return async () => { dbReads += 1; return null; };
      if (prop === 'putCachedResponse') return async () => { dbWrites += 1; };
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  const wrapped = withR2ResponseCache(guardedBase, fakeR2);
  const { calls, inner } = setup();
  let now = new Date('2026-12-22T00:00:00Z');
  const f = cachingFetcher(inner, wrapped, () => now);

  assert.equal((await f.get(TM)).body, 'body-1');
  assert.equal((await f.get(TM)).body, 'body-1');
  assert.equal(calls.length, 1);
  assert.equal(dbReads, 0);
  assert.equal(dbWrites, 0);
  assert.equal(objects.size, 1);
  assert.ok([...objects.keys()][0].startsWith(R2_SOURCE_CACHE_PREFIX));

  // Expired entries are ignored, lazily deleted from R2, and refetched without touching Postgres.
  now = new Date(now.getTime() + CACHE_TTL_MS + 1000);
  assert.equal((await f.get(TM)).body, 'body-2');
  assert.equal(calls.length, 2);
  assert.equal(deleted.length, 1);
  assert.equal(dbReads, 0);
  assert.equal(dbWrites, 0);
});

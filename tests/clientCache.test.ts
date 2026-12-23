import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEventMutationToCache, ClientApiCache, invalidatedPrefixesFor, persistentTtlFor, type StorageLike } from '../src/services/clientCache.ts';

function memoryStorage(): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

test('ClientApiCache persists read-heavy endpoints across reloads within TTL and expires afterwards', () => {
  const storage = memoryStorage();
  let t = 1_000_000;
  const cache1 = new ClientApiCache(() => storage, () => t);
  cache1.setUserScope('member:alice@example.com');
  cache1.set('/api/events', { events: [{ id: 'ev-1', companions: [], personIds: ['p-enc-1'] }] }, 15_000);

  // Simulate full page reload with a brand-new in-memory ClientApiCache instance.
  const cache2 = new ClientApiCache(() => storage, () => t + 5 * 60_000);
  cache2.setUserScope('member:alice@example.com');
  assert.deepEqual(cache2.get('/api/events'), { events: [{ id: 'ev-1', companions: [], personIds: ['p-enc-1'] }] });

  // After the 15-min persistent TTL expires, it returns undefined and removes the stale key.
  t += 16 * 60_000;
  const cache3 = new ClientApiCache(() => storage, () => t);
  cache3.setUserScope('member:alice@example.com');
  assert.equal(cache3.get('/api/events'), undefined);
  assert.equal(storage.length, 0);
});

test('ClientApiCache enforces strict user isolation and never persists when scope is null', () => {
  const storage = memoryStorage();
  const cache = new ClientApiCache(() => storage, () => 1_000_000);

  // Unauthenticated / sample mode (null scope): never writes to persistent storage.
  cache.set('/api/events', { events: ['sample'] }, 15_000);
  assert.equal(storage.length, 0);

  // Alice signs in and caches events.
  cache.setUserScope('member:alice@example.com');
  cache.set('/api/events', { events: ['alice-event'] }, 15_000);
  assert.equal(storage.length, 1);

  // Bob signs in on the same browser: Alice's persisted entries are wiped immediately.
  cache.setUserScope('member:bob@example.com');
  assert.equal(storage.length, 0);
  assert.equal(cache.get('/api/events'), undefined);
});

test('ClientApiCache never persists /api/me, /api/vault, or polling routes', () => {
  assert.equal(persistentTtlFor('/api/me'), 0);
  assert.equal(persistentTtlFor('/api/vault'), 0);
  assert.equal(persistentTtlFor('/api/events/poll?ids=1'), 0);
  assert.equal(persistentTtlFor('/api/events/1/poll'), 0);
  assert.ok(persistentTtlFor('/api/events') >= 10 * 60_000);
  assert.ok(persistentTtlFor('/api/artist-genres') >= 15 * 60_000);
  assert.ok(persistentTtlFor('/api/portraits?editionId=ed-1') >= 20 * 60_000);
});

test('ClientApiCache targeted mutation invalidation preserves unrelated cached routes', () => {
  const storage = memoryStorage();
  const cache = new ClientApiCache(() => storage, () => 1_000_000);
  cache.setUserScope('member:alice@example.com');
  cache.set('/api/events', { events: [1] }, 15_000);
  cache.set('/api/artist-genres', { genres: [2] }, 60_000);
  cache.set('/api/me/prefs', { tips: {} }, 60_000);
  cache.set('/api/manage/canonical/artists', { artists: [3] }, 60_000);

  // Editing an event invalidates /api/events but keeps /api/artist-genres, /api/me/prefs, and /api/manage/canonical/artists warm.
  cache.invalidate(invalidatedPrefixesFor('/api/events/ev-1'));
  assert.equal(cache.get('/api/events'), undefined);
  assert.deepEqual(cache.get('/api/artist-genres'), { genres: [2] });
  assert.deepEqual(cache.get('/api/me/prefs'), { tips: {} });
  assert.deepEqual(cache.get('/api/manage/canonical/artists'), { artists: [3] });

  // Updating a portrait invalidates /api/portraits but keeps /api/manage/canonical/artists warm.
  cache.set('/api/portraits?editionId=ed-1', { portraits: {} }, 60_000);
  cache.invalidate(invalidatedPrefixesFor('/api/manage/canonical/artists/daft%20punk/portrait/refetch'));
  assert.equal(cache.get('/api/portraits?editionId=ed-1'), undefined);
  assert.deepEqual(cache.get('/api/manage/canonical/artists'), { artists: [3] });
});

test('applyEventMutationToCache patches /api/events in place and selectively invalidates dependent caches', () => {
  const storage = memoryStorage();
  const cache = new ClientApiCache(() => storage, () => 1_000_000);
  cache.setUserScope('member:alice@example.com');

  const seedCaches = () => {
    cache.set(
      '/api/events',
      {
        events: [
          { id: 'ev-1', name: 'Fest 2026', rating: 4, venue: 'The Forum', seen: [{ key: 'act a', name: 'Act A' }] },
          { id: 'ev-2', name: 'Club Night', rating: 5, venue: 'Sound', seen: [] },
        ],
        lineups: {},
        editions: {},
      },
      15_000,
    );
    cache.set('/api/portraits', { portraits: { 'act a': {} } }, 60_000);
    cache.set('/api/entities', { entities: ['e1'] }, 45_000);
    cache.set('/api/manage/needs-you', { total: 1 }, 30_000);
  };

  // 1. Rating/note edit: patches /api/events in place, keeps portraits/entities/needs-you warm.
  seedCaches();
  const updated1 = { id: 'ev-1', name: 'Fest 2026', rating: 5, venue: 'The Forum', seen: [{ key: 'act a', name: 'Act A' }] };
  assert.equal(
    applyEventMutationToCache(cache, '/api/events/ev-1', 'PATCH', JSON.stringify({ rating: 5 }), { event: updated1 }),
    true,
  );
  assert.equal((cache.get('/api/events') as any).events[0].rating, 5);
  assert.ok(cache.get('/api/portraits') !== undefined);
  assert.ok(cache.get('/api/entities') !== undefined);
  assert.ok(cache.get('/api/manage/needs-you') !== undefined);

  // 2. Unticking/toggling an existing seen act: patches /api/events, keeps portraits/entities warm.
  const updated2 = { id: 'ev-1', name: 'Fest 2026', rating: 5, venue: 'The Forum', seen: [{ key: 'act a', name: 'Act A', favourite: true }] };
  assert.equal(
    applyEventMutationToCache(cache, '/api/events/ev-1', 'PATCH', JSON.stringify({ seen: updated2.seen }), { event: updated2 }),
    true,
  );
  assert.equal((cache.get('/api/events') as any).events[0].seen[0].favourite, true);
  assert.ok(cache.get('/api/portraits') !== undefined);
  assert.ok(cache.get('/api/entities') !== undefined);

  // 3. Adding a NEW seen act: patches /api/events, invalidates portraits/entities/needs-you.
  const updated3 = {
    id: 'ev-1',
    name: 'Fest 2026',
    rating: 5,
    venue: 'The Forum',
    seen: [{ key: 'act a', name: 'Act A' }, { key: 'act b', name: 'Act B' }],
  };
  assert.equal(
    applyEventMutationToCache(cache, '/api/events/ev-1', 'PATCH', JSON.stringify({ seen: updated3.seen }), { event: updated3 }),
    true,
  );
  assert.equal((cache.get('/api/events') as any).events[0].seen.length, 2);
  assert.equal(cache.get('/api/portraits'), undefined);
  assert.equal(cache.get('/api/entities'), undefined);
  assert.equal(cache.get('/api/manage/needs-you'), undefined);

  // 4. Venue edit: patches /api/events, invalidates entities & needs-you, keeps portraits warm.
  seedCaches();
  const updated4 = { id: 'ev-1', name: 'Fest 2026', rating: 4, venue: 'Shrine Expo Hall', seen: [{ key: 'act a', name: 'Act A' }] };
  assert.equal(
    applyEventMutationToCache(cache, '/api/events/ev-1', 'PATCH', JSON.stringify({ venue: 'Shrine Expo Hall' }), { event: updated4 }),
    true,
  );
  assert.equal((cache.get('/api/events') as any).events[0].venue, 'Shrine Expo Hall');
  assert.ok(cache.get('/api/portraits') !== undefined);
  assert.equal(cache.get('/api/entities'), undefined);
  assert.equal(cache.get('/api/manage/needs-you'), undefined);

  // 5. DELETE /api/events/:id removes event in place and keeps portraits warm.
  seedCaches();
  assert.equal(applyEventMutationToCache(cache, '/api/events/ev-2', 'DELETE', undefined, { ok: true }), true);
  assert.deepEqual((cache.get('/api/events') as any).events.map((e: any) => e.id), ['ev-1']);
  assert.ok(cache.get('/api/portraits') !== undefined);
  assert.equal(cache.get('/api/entities'), undefined);

  // 6. POST /api/events/:id/format patches event in place and only invalidates needs-you if proposed.
  seedCaches();
  const updated6 = { id: 'ev-1', name: 'Fest 2026', rating: 4, venue: 'The Forum', format: 'festival', seen: [{ key: 'act a', name: 'Act A' }] };
  assert.equal(
    applyEventMutationToCache(cache, '/api/events/ev-1/format', 'POST', JSON.stringify({ format: 'festival' }), { proposed: false, event: updated6 }),
    true,
  );
  assert.equal((cache.get('/api/events') as any).events[0].format, 'festival');
  assert.ok(cache.get('/api/portraits') !== undefined);
  assert.ok(cache.get('/api/entities') !== undefined);
  assert.ok(cache.get('/api/manage/needs-you') !== undefined);
});

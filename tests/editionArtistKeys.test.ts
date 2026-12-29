import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { undoEditionChange, writeEdition } from '../src/server/canon/editions.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import { fakeSupabase } from './helpers/fakeSupabase.ts';

function sampleEdition(over: Partial<Edition> = {}): Edition {
  return {
    id: 'ed-garrix',
    key: 'martin-garrix/2025',
    year: 2025,
    name: 'Martin Garrix',
    startDate: '2025-06-28',
    endDate: '2025-06-28',
    status: 'verified',
    performances: [],
    updatedAt: '2026-12-29T00:00:00.000Z',
    ...over,
  };
}

test('FileLineupStore writeEdition persists, preserves on unset, clears, and undoes edition.artistKeys', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stubsets-ed-keys-'));
  try {
    const store = new FileLineupStore(path.join(dir, 'store.json'));
    const base = sampleEdition();
    await writeEdition(store, { edition: base, actor: 'owner:1', reason: 'initial' });
    assert.equal((await store.getEdition(base.id))?.artistKeys, undefined);

    // Set artistKeys (with mixed case and duplicates -> normalized & deduplicated)
    const setRes = await writeEdition(store, {
      edition: { ...base, artistKeys: [' Martin Garrix ', 'martin garrix', 'Zedd'], updatedAt: '2026-12-29T00:01:00.000Z' },
      actor: 'owner:1',
      reason: 'set headliners',
      headerOnly: true,
    });
    assert.equal(setRes.changed, true);
    assert.deepEqual((await store.getEdition(base.id))?.artistKeys, ['martin garrix', 'zedd']);
    assert.deepEqual((await store.getEditionHeaders([base.id]))[0]?.artistKeys, ['martin garrix', 'zedd']);

    // Unrelated writeEdition without artistKeys preserves stored artistKeys
    const unrelated = await writeEdition(store, {
      edition: { ...base, venue: 'LA State Historic Park', updatedAt: '2026-12-29T00:02:00.000Z' },
      actor: 'owner:1',
      reason: 'add venue',
      headerOnly: true,
    });
    assert.equal(unrelated.changed, true);
    assert.deepEqual((await store.getEdition(base.id))?.artistKeys, ['martin garrix', 'zedd']);

    // Undo the artistKeys change restores undefined/null
    const undo = await undoEditionChange(store, base.id, setRes.change!.id, 'owner:1');
    assert.equal(undo.ok, true);
    assert.equal((await store.getEdition(base.id))?.artistKeys, undefined);

    // Clearing via [] or null works cleanly
    await writeEdition(store, {
      edition: { ...base, artistKeys: ['zedd'], updatedAt: '2026-12-29T00:03:00.000Z' },
      actor: 'owner:1',
      reason: 'set zedd',
    });
    assert.deepEqual((await store.getEdition(base.id))?.artistKeys, ['zedd']);
    await writeEdition(store, {
      edition: { ...base, artistKeys: [], updatedAt: '2026-12-29T00:04:00.000Z' },
      actor: 'owner:1',
      reason: 'clear',
    });
    assert.equal((await store.getEdition(base.id))?.artistKeys, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SupabaseLineupStore writeEdition (headerOnly & full) persists and undoes edition.artistKeys', async () => {
  const fake = fakeSupabase();
  const store = new SupabaseLineupStore(fake.db);
  const base = sampleEdition();
  await writeEdition(store, { edition: base, actor: 'owner:1', reason: 'create' });

  const setRes = await writeEdition(store, {
    edition: { ...base, artistKeys: ['Martin Garrix'], updatedAt: '2026-12-29T00:01:00.000Z' },
    actor: 'owner:1',
    reason: 'set artist keys',
    headerOnly: true,
  });
  assert.equal(setRes.changed, true);
  assert.deepEqual((await store.getEditionHeader(base.id))?.artistKeys, ['martin garrix']);
  assert.deepEqual(fake.tables.get('event_editions')?.[0].artist_keys, ['martin garrix']);

  const undo = await undoEditionChange(store, base.id, setRes.change!.id, 'owner:1');
  assert.equal(undo.ok, true);
  assert.equal((await store.getEditionHeader(base.id))?.artistKeys, undefined);
  assert.deepEqual(fake.tables.get('event_editions')?.[0].artist_keys, []);
});

test('SupabaseLineupStore pre-migration missing event_editions.artist_keys falls back cleanly on read and write', async () => {
  const fake = fakeSupabase();
  fake.seed('event_series', [
    { slug: 'ctrl-escape', name: 'CTRL ESCAPE', kind: 'tour', artist_keys: ['john summit'] },
  ]);
  fake.seed('event_editions', [
    {
      id: 'ed-1',
      key: 'ctrl-escape/2026',
      series_slug: 'ctrl-escape',
      year: 2026,
      name: 'CTRL ESCAPE',
      status: 'verified',
      updated_at: '2026-12-29T00:00:00.000Z',
    },
  ]);

  // Wrap fake.db to simulate Postgres error whenever event_editions.artist_keys is selected or written.
  const missingErr = { code: '42703', message: 'column event_editions.artist_keys does not exist' };
  const failingBuilder = () => {
    const fail = () => Promise.resolve({ data: null, error: missingErr, count: null });
    const b: any = {
      eq: () => b,
      in: () => b,
      contains: () => b,
      order: () => b,
      limit: () => b,
      range: () => b,
      or: () => b,
      maybeSingle: fail,
      single: fail,
      then: (onFulfilled: any, onRejected: any) => fail().then(onFulfilled, onRejected),
    };
    return b;
  };
  const wrappedDb = {
    from(table: string) {
      const inner = fake.db.from(table);
      if (table !== 'event_editions') return inner;
      return new Proxy(inner, {
        get(target, prop: string) {
          if (prop === 'select') {
            return (cols?: string, opts?: any) => {
              const beforeJoin = (cols ?? '').split('event_series(')[0];
              if (/\bartist_keys\b/.test(beforeJoin)) return failingBuilder();
              return target.select(cols, opts);
            };
          }
          if (prop === 'upsert') {
            return (row: any, opts?: any) => {
              if (row && typeof row === 'object' && 'artist_keys' in row) {
                return Promise.resolve({ data: null, error: missingErr });
              }
              return target.upsert(row, opts);
            };
          }
          return target[prop];
        },
      });
    },
    rpc: fake.db.rpc.bind(fake.db),
  };

  const store = new SupabaseLineupStore(wrappedDb as any);
  const header = await store.getEditionHeader('ed-1');
  assert.ok(header);
  assert.equal(header?.id, 'ed-1');
  assert.equal(header?.artistKeys, undefined);

  // Writing an edition with artistKeys before migration must fall back and still succeed
  const writeStore = new SupabaseLineupStore(wrappedDb as any);
  await writeStore.updateEditionHeader({ ...header!, artistKeys: ['john summit'], venue: 'Kia Forum' });
  const after = await writeStore.getEditionHeader('ed-1');
  assert.equal(after?.venue, 'Kia Forum');

  // replaceTaxonomyArtistKey on a fresh store must silently no-op on missing event_editions.artist_keys while updating series
  const cascadeStore = new SupabaseLineupStore(wrappedDb as any);
  const snap = await cascadeStore.replaceTaxonomyArtistKey('john summit', 'johnny summit');
  assert.deepEqual(snap.series, [{ slug: 'ctrl-escape', artistKeys: ['john summit'] }]);
  assert.deepEqual(snap.editions, []);
  assert.deepEqual(fake.tables.get('event_series')?.[0].artist_keys, ['johnny summit']);
});

test('replaceTaxonomyArtistKey cascades across event_editions with deduplication and restores cleanly on undo', async () => {
  // 1. SupabaseLineupStore
  const fake = fakeSupabase();
  fake.seed('event_series', [
    { slug: 's1', name: 'Tour', kind: 'tour', artist_keys: ['old act'] },
  ]);
  fake.seed('brands', [
    { id: 'b1', name: 'Brand', artist_keys: ['old act', 'new act'] },
  ]);
  fake.seed('event_editions', [
    { id: 'ed1', key: 'k1', year: 2025, name: 'Show 1', status: 'verified', updated_at: '2026-01-01T00:00:00Z', artist_keys: ['old act'] },
    { id: 'ed2', key: 'k2', year: 2025, name: 'Show 2', status: 'verified', updated_at: '2026-01-01T00:00:00Z', artist_keys: ['old act', 'new act', 'third'] },
    { id: 'ed3', key: 'k3', year: 2025, name: 'Show 3', status: 'verified', updated_at: '2026-01-01T00:00:00Z', artist_keys: ['other'] },
  ]);
  const sbStore = new SupabaseLineupStore(fake.db);
  const snap = await sbStore.replaceTaxonomyArtistKey('old act', 'new act');
  assert.deepEqual(fake.tables.get('event_editions')?.find((r) => r.id === 'ed1')?.artist_keys, ['new act']);
  assert.deepEqual(fake.tables.get('event_editions')?.find((r) => r.id === 'ed2')?.artist_keys, ['new act', 'third']);
  assert.deepEqual(fake.tables.get('event_editions')?.find((r) => r.id === 'ed3')?.artist_keys, ['other']);
  assert.deepEqual(fake.tables.get('brands')?.[0].artist_keys, ['new act']);
  assert.deepEqual(fake.tables.get('event_series')?.[0].artist_keys, ['new act']);

  await sbStore.restoreTaxonomyArtistKeys(snap);
  assert.deepEqual(fake.tables.get('event_editions')?.find((r) => r.id === 'ed1')?.artist_keys, ['old act']);
  assert.deepEqual(fake.tables.get('event_editions')?.find((r) => r.id === 'ed2')?.artist_keys, ['old act', 'new act', 'third']);
  assert.deepEqual(fake.tables.get('brands')?.[0].artist_keys, ['old act', 'new act']);
  assert.deepEqual(fake.tables.get('event_series')?.[0].artist_keys, ['old act']);

  // 2. FileLineupStore parity
  const dir = mkdtempSync(path.join(tmpdir(), 'stubsets-ed-cascade-'));
  try {
    const fileStore = new FileLineupStore(path.join(dir, 'store.json'));
    await fileStore.upsertEdition(sampleEdition({ id: 'ed1', artistKeys: ['old act', 'new act'] }));
    const fSnap = await fileStore.replaceTaxonomyArtistKey('old act', 'new act');
    assert.deepEqual((await fileStore.getEdition('ed1'))?.artistKeys, ['new act']);
    await fileStore.restoreTaxonomyArtistKeys(fSnap);
    assert.deepEqual((await fileStore.getEdition('ed1'))?.artistKeys, ['old act', 'new act']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('migration 0102_edition_artist_keys.sql adds column, GIN index, bundle projection, and preserves RPC grants', () => {
  const sql = readFileSync(new URL('../supabase/migrations/0102_edition_artist_keys.sql', import.meta.url), 'utf8');
  assert.match(sql, /alter table public\.event_editions add column if not exists artist_keys text\[\] not null default '\{\}';/i);
  assert.match(sql, /create index if not exists idx_event_editions_artist_keys on public\.event_editions using gin \(artist_keys\);/i);
  assert.match(sql, /e\.artist_keys,/);
  assert.match(sql, /revoke all on function public\.get_member_events_bundle\(uuid\) from public, anon;/i);
  assert.match(sql, /grant execute on function public\.get_member_events_bundle\(uuid\) to authenticated, service_role;/i);
});

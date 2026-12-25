import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { seenToSetRows, SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import type { LoggedEvent } from '../src/server/events/types.ts';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0093_p2_2_logged_event_sets.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

const VALID_UUID_1 = '11111111-1111-4111-8111-111111111111';
const VALID_UUID_2 = '22222222-2222-4222-8222-222222222222';
const ARTIST_UUID = '33333333-3333-4333-8333-333333333333';

function baseEvent(overrides: Partial<LoggedEvent> = {}): LoggedEvent {
  return {
    id: 'ev-1',
    input: 'EDC Las Vegas 2026',
    name: 'EDC Las Vegas',
    year: 2026,
    sources: {},
    details: { status: 'resolved', candidates: [], notes: [] },
    seen: [],
    daysAttended: [],
    companions: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

test('migration 0093 creates logged_event_sets with RLS, partial unique indexes, views, and all 5 RPCs', () => {
  assert.match(sql, /create table if not exists public\.logged_event_sets/i);
  assert.match(sql, /alter table public\.logged_event_sets enable row level security;/i);
  assert.match(sql, /create policy own_rows on public\.logged_event_sets[\s\S]*?\(select auth\.uid\(\)\) = user_id/i);
  assert.match(sql, /revoke all on public\.logged_event_sets from public, anon;/i);
  assert.match(sql, /grant select, insert, update, delete on public\.logged_event_sets to authenticated, service_role;/i);

  assert.match(sql, /create unique index if not exists logged_event_sets_solo_uidx[\s\S]*?where slot_id is null;/i);
  assert.match(sql, /create unique index if not exists logged_event_sets_slotted_uidx[\s\S]*?where slot_id is not null;/i);

  assert.match(sql, /create or replace function public\.logged_event_sets_as_json\(p_event_id text\)/i);
  assert.match(sql, /create or replace function public\.sync_logged_event_sets\(/i);

  assert.match(sql, /create or replace view public\.logged_events_slim\s+with \(security_invoker = true\) as/i);
  assert.match(sql, /public\.logged_event_sets_as_json\(id\) as seen,/i);
  assert.match(sql, /create or replace view public\.active_logged_event_sets\s+with \(security_invoker = true\) as/i);

  for (const fn of [
    'seen_act_names',
    'canonical_community_counts',
    'canonical_artist_state',
    'canonical_artist_write',
    'canonical_artist_cleanup',
  ]) {
    assert.match(sql, new RegExp(`create or replace function public\\.${fn}\\b`, 'i'), `missing RPC ${fn}`);
  }
  assert.match(sql, /revoke all on function public\.seen_act_names\(\) from public, anon, authenticated;/i);
  assert.match(sql, /revoke all on function public\.canonical_community_counts\(\) from public, anon, authenticated;/i);
  assert.match(sql, /grant execute on function public\.canonical_artist_cleanup\(jsonb, boolean, text, text, uuid\) to service_role;/i);
  assert.match(sql, /set search_path = public, extensions, pg_temp/i);
  assert.doesNotMatch(sql, /\(array_agg\(b2b\b/i, 'array_agg(text[])[1] returns text in Postgres; use to_jsonb(b2b)');
});

const SET_ROW_COLUMNS = [
  'artist_id',
  'artist_key',
  'b2b',
  'billed_alias',
  'custom_artist_name',
  'favourite',
  'guests',
  'id',
  'logged_event_id',
  'position',
  'role',
  'role_source',
  'set_qualifier',
  'slot_id',
  'solo',
  'solo_set',
  'source',
];

test('seenToSetRows preserves valid UUIDs, replaces non-UUIDs, deduplicates solo collisions, and keeps solo+B2B pairs', () => {
  const rows = seenToSetRows('ev-1', [
    { id: VALID_UUID_1, key: 'zedd', name: 'Zedd\u00a0', from: 'lineup', artistId: ARTIST_UUID },
    { id: VALID_UUID_2, key: 'zedd', name: 'Zedd', from: 'you', slotId: 'slot-1', b2b: ['knock2'], solo: true, favourite: true },
    { id: 'not-a-uuid', key: 'giuseppe ottaviani', name: 'GIUSEPPE OTTAVIANI', from: 'lineup' },
    { key: 'giuseppe ottaviani', name: 'Giuseppe Ottaviani', from: 'lineup', favourite: true },
  ]);
  assert.equal(rows.length, 3);
  for (const r of rows) {
    assert.deepEqual(Object.keys(r).sort(), SET_ROW_COLUMNS);
  }
  const zeddSolo = rows.find((r) => r.artist_key === 'zedd' && r.slot_id === null);
  const zeddB2b = rows.find((r) => r.artist_key === 'zedd' && r.slot_id === 'slot-1');
  const go = rows.find((r) => r.artist_key === 'giuseppe ottaviani');
  assert.ok(zeddSolo && zeddB2b && go);
  assert.equal(zeddSolo.id, VALID_UUID_1);
  assert.equal(zeddSolo.custom_artist_name, 'Zedd');
  assert.equal(zeddSolo.artist_id, ARTIST_UUID);
  assert.equal(zeddB2b.id, VALID_UUID_2);
  assert.deepEqual(zeddB2b.b2b, ['knock2']);
  assert.equal(go.custom_artist_name, 'Giuseppe Ottaviani');
  assert.equal(go.favourite, true);
  assert.match(go.id, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(
    rows.map((r) => r.position),
    [0, 1, 2],
  );
});

test('seenToSetRows assigns distinct UUIDs when two B2B acts share the same id', () => {
  const rows = seenToSetRows('ev-b2b', [
    { id: VALID_UUID_1, key: 'cristoph', name: 'Cristoph', from: 'lineup', slotId: 'slot-x', b2b: ['innellea'] },
    { id: VALID_UUID_1, key: 'innellea', name: 'Innellea', from: 'lineup', slotId: 'slot-x', b2b: ['cristoph'] },
  ]);
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.deepEqual(Object.keys(r).sort(), SET_ROW_COLUMNS);
  }
  assert.notEqual(rows[0].id, rows[1].id);
  assert.equal(rows[0].id, VALID_UUID_1);
  assert.match(rows[1].id, /^[0-9a-f-]{36}$/i);
});

test('SupabaseLineupStore.putEvents skips logged_event_sets on metadata-only edits and dual-writes when seen changes', async () => {
  const fake = fakeSupabase();
  fake.seed('logged_events', [
    {
      id: 'ev-1',
      input: 'EDC Las Vegas 2026',
      name: 'EDC Las Vegas',
      year: 2026,
      sources: {},
      details: { status: 'resolved', candidates: [], notes: [] },
      seen: [{ id: VALID_UUID_1, key: 'zedd', name: 'Zedd', from: 'you' }],
      days_attended: [],
      companions: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ]);
  const store = new SupabaseLineupStore(fake.db as any);

  // Metadata-only edit: 0 calls to logged_event_sets.
  await store.putEvent(
    baseEvent({
      rating: 5,
      seen: [{ id: VALID_UUID_1, key: 'zedd', name: 'Zedd', from: 'you' }],
    }),
  );
  assert.equal(
    fake.calls.some((c) => c.includes('logged_event_sets')),
    false,
  );

  // seen[] changed: batched delete + insert into logged_event_sets.
  fake.calls.length = 0;
  await store.putEvent(
    baseEvent({
      seen: [{ id: VALID_UUID_1, key: 'zedd', name: 'Zedd', from: 'you', favourite: true }],
    }),
  );
  assert.ok(fake.calls.some((c) => c.includes('delete logged_event_sets')));
  assert.ok(fake.calls.some((c) => c.includes('insert logged_event_sets')));
  assert.equal((fake.tables.get('logged_event_sets') ?? []).length, 1);
  assert.equal((fake.tables.get('logged_event_sets') ?? [])[0].favourite, true);

  // Clearing seen[] deletes logged_event_sets rows without inserting.
  fake.calls.length = 0;
  await store.putEvent(baseEvent({ seen: [] }));
  assert.ok(fake.calls.some((c) => c.includes('delete logged_event_sets')));
  assert.equal(
    fake.calls.some((c) => c.includes('insert logged_event_sets')),
    false,
  );
  assert.equal((fake.tables.get('logged_event_sets') ?? []).length, 0);
});

test('SupabaseLineupStore.putEvents ignores missing logged_event_sets table during deploy window', async () => {
  const fake = fakeSupabase();
  const origFrom = (fake.db as any).from.bind(fake.db);
  (fake.db as any).from = (table: string) => {
    if (table === 'logged_event_sets') {
      return {
        delete: () => ({
          in: () =>
            Promise.resolve({
              data: null,
              error: { code: 'PGRST205', message: "Could not find the table 'public.logged_event_sets'" },
            }),
        }),
      };
    }
    return origFrom(table);
  };
  const store = new SupabaseLineupStore(fake.db as any);
  await store.putEvent(baseEvent({ seen: [{ id: VALID_UUID_1, key: 'zedd', name: 'Zedd', from: 'you' }] }));
  assert.equal((fake.tables.get('logged_events') ?? []).length, 1);
});

test('SupabaseLineupStore.listSeenArtistNames reads active_logged_event_sets and falls back on PGRST205', async () => {
  const fake = fakeSupabase();
  fake.seed('active_logged_event_sets', [
    { id: VALID_UUID_1, custom_artist_name: 'Zedd' },
    { id: VALID_UUID_2, custom_artist_name: '  Madeon  ' },
  ]);
  const store = new SupabaseLineupStore(fake.db as any);
  const names = await store.listSeenArtistNames();
  assert.deepEqual(names, ['Zedd', 'Madeon']);
  assert.deepEqual(fake.calls, ['select active_logged_event_sets']);

  // Deploy-window fallback.
  const fb = fakeSupabase();
  fb.seed('logged_events', [
    { id: 'ev-1', seen: [{ name: 'Porter Robinson' }], deleted_at: null },
  ]);
  const origFrom = (fb.db as any).from.bind(fb.db);
  (fb.db as any).from = (table: string) => {
    if (table === 'active_logged_event_sets') {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        range: () =>
          Promise.resolve({
            data: null,
            error: { code: 'PGRST205', message: "Could not find the table 'public.active_logged_event_sets'" },
          }),
      };
      return builder;
    }
    return origFrom(table);
  };
  const fbStore = new SupabaseLineupStore(fb.db as any);
  assert.deepEqual(await fbStore.listSeenArtistNames(), ['Porter Robinson']);
});

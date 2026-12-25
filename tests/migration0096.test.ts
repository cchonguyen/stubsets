import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0096_p2_2_logged_events_full_view.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

test('migration 0096 creates SECURITY INVOKER logged_events_full view reading logged_event_sets_as_json', () => {
  assert.match(sql, /create or replace view public\.logged_events_full\s+with \(security_invoker = true\) as/i);
  assert.match(sql, /public\.logged_event_sets_as_json\(le\.id\) as seen,/i);
  assert.match(sql, /from public\.logged_events le;/i);
  assert.match(sql, /revoke all on public\.logged_events_full from public, anon;/i);
  assert.match(sql, /grant select on public\.logged_events_full to authenticated, service_role;/i);
});

test('SupabaseLineupStore reads logged_events_full across getEvent, listEvents, listDeletedEvents, and listShareEvents', async () => {
  const fake = fakeSupabase();
  fake.seed('logged_events', [
    {
      id: 'ev-active',
      name: 'EDC Las Vegas',
      details: { status: 'resolved', candidates: [], notes: [] },
      days_attended: [],
      companions: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      deleted_at: null,
    },
    {
      id: 'ev-del',
      name: 'Deleted Show',
      details: { status: 'resolved', candidates: [], notes: [] },
      days_attended: [],
      companions: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      deleted_at: '2026-01-02T00:00:00Z',
    },
  ]);
  fake.seed('logged_event_sets', [
    {
      id: '11111111-1111-4111-8111-111111111111',
      logged_event_id: 'ev-active',
      artist_key: 'zedd',
      custom_artist_name: 'Zedd',
      source: 'you',
      favourite: true,
      position: 0,
    },
  ]);
  const store = new SupabaseLineupStore(fake.db as any);
  const one = await store.getEvent('ev-active');
  assert.equal(one?.seen.length, 1);
  assert.equal(one?.seen[0].name, 'Zedd');
  assert.equal(one?.seen[0].favourite, true);

  const list = await store.listEvents();
  assert.equal(list.length, 1);
  assert.equal(list[0].seen.length, 1);

  const deleted = await store.listDeletedEvents();
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].id, 'ev-del');

  const shared = await store.listShareEvents();
  assert.equal(shared.length, 1);
  assert.equal(shared[0].seen.length, 1);

  assert.equal(
    fake.calls.filter((c) => c === 'select logged_events_full').length,
    4,
  );
});

test('SupabaseLineupStore falls back to logged_events when logged_events_full is absent (PGRST205)', async () => {
  const fake = fakeSupabase();
  fake.seed('logged_events', [
    {
      id: 'ev-1',
      name: 'Portola',
      details: { status: 'resolved', candidates: [], notes: [] },
      seen: [{ key: 'four tet', name: 'Four Tet', from: 'lineup' }],
      days_attended: [],
      companions: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      deleted_at: null,
    },
  ]);
  const origFrom = (fake.db as any).from.bind(fake.db);
  (fake.db as any).from = (table: string) => {
    if (table === 'logged_events_full') {
      const b: any = {
        select: () => b,
        eq: () => b,
        is: () => b,
        not: () => b,
        in: () => b,
        order: () => b,
        range: () => b,
        limit: () => b,
        maybeSingle: () =>
          Promise.resolve({
            data: null,
            error: { code: 'PGRST205', message: "Could not find the table 'public.logged_events_full'" },
          }),
        then: (res: any, rej: any) =>
          Promise.resolve({
            data: null,
            error: { code: 'PGRST205', message: "Could not find the table 'public.logged_events_full'" },
          }).then(res, rej),
      };
      return b;
    }
    return origFrom(table);
  };
  const store = new SupabaseLineupStore(fake.db as any);
  const ev = await store.getEvent('ev-1');
  assert.equal(ev?.id, 'ev-1');
  assert.equal(ev?.seen[0].name, 'Four Tet');
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import type { LoggedEvent } from '../src/server/events/types.ts';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0097_p2_2_drop_logged_events_seen.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

test('migration 0097 asserts zero drift, updates RPCs without touching logged_events.seen, preserves schedule, and drops seen', () => {
  assert.match(sql, /P2\.2 Step B2 abort:/i);
  assert.match(sql, /perform public\.sync_logged_event_sets\(/i);
  assert.match(sql, /coalesce\(r\.schedule, '\[\]'::jsonb\)/i);
  assert.match(sql, /public\.merge_performance_schedules\(/i);
  assert.doesNotMatch(sql, /set seen =/i);
  assert.match(sql, /alter table public\.logged_events drop column if exists seen;/i);
});

test('SupabaseLineupStore.putEvents omits seen from logged_events upsert and round-trips through logged_event_sets', async () => {
  const fake = fakeSupabase();
  const store = new SupabaseLineupStore(fake.db as any);
  const ev: LoggedEvent = {
    id: 'ev-b2',
    input: 'EDC Las Vegas 2026',
    name: 'EDC Las Vegas',
    year: 2026,
    sources: {},
    details: { status: 'resolved', candidates: [], notes: [] },
    seen: [
      { id: '11111111-1111-4111-8111-111111111111', key: 'zedd', name: 'Zedd', from: 'you', favourite: true },
    ],
    daysAttended: [],
    companions: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  await store.putEvent(ev);
  const evRows = fake.tables.get('logged_events') ?? [];
  assert.equal(evRows.length, 1);
  assert.equal('seen' in evRows[0], false, 'logged_events upsert must omit legacy seen column');
  const setRows = fake.tables.get('logged_event_sets') ?? [];
  assert.equal(setRows.length, 1);
  assert.equal(setRows[0].custom_artist_name, 'Zedd');

  const roundTrip = await store.getEvent('ev-b2');
  assert.equal(roundTrip?.seen.length, 1);
  assert.equal(roundTrip?.seen[0].name, 'Zedd');
  assert.equal(roundTrip?.seen[0].favourite, true);
});

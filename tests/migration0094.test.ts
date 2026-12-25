import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { actSets, mergeSchedules, normalizeSchedule } from '../src/server/events/sets.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { mergeLineup } from '../src/server/lineup/merge.ts';
import type { Edition } from '../src/server/lineup/types.ts';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0094_p2_3_performances_schedule.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

test('migration 0094 adds performances.schedule, backfills both sources, and preserves 0093 logged_event_sets RPCs', () => {
  assert.match(sql, /alter table public\.performances\s+add column if not exists schedule jsonb not null default '\[\]'::jsonb;/i);
  assert.match(sql, /add constraint performances_schedule_array_check\s+check \(jsonb_typeof\(schedule\) = 'array'\);/i);
  assert.match(sql, /create or replace function public\.merge_performance_schedules\(/i);
  assert.match(sql, /Backfill Pass 1: from performances\.sources\[\*\]\.sets/i);
  assert.match(sql, /Backfill Pass 2: from confirmed performer_claims/i);
  assert.match(sql, /'schedule', coalesce\(p\.schedule, '\[\]'::jsonb\)/i);
  assert.match(sql, /perform public\.sync_logged_event_sets\(/i);
  assert.match(sql, /delete from public\.logged_event_sets/i);
  assert.match(sql, /grant execute on function public\.merge_performance_schedules\(jsonb, jsonb\) to authenticated, service_role;/i);
  assert.match(sql, /grant execute on function public\.canonical_artist_cleanup\(jsonb, boolean, text, text, uuid\) to service_role;/i);
});

test('normalizeSchedule, mergeSchedules, and actSets prefer schedule and fall back to sources.sets', () => {
  const norm = normalizeSchedule([
    { day: '2026-05-16', stage: 'Main', start: '2026-05-16 22:00', end: '2026-05-16 23:00' },
    { day: '2026-05-15', stage: 'Main', start: '2026-05-15 21:00', end: '2026-05-15 22:00' },
    { day: '2026-05-15', stage: 'Main', start: '2026-05-15 21:00', end: '2026-05-15 22:00' },
    { day: ' ', stage: '' },
  ]);
  assert.equal(norm.length, 2);
  assert.equal(norm[0].start, '2026-05-15 21:00');
  assert.equal(norm[1].start, '2026-05-16 22:00');

  const merged = mergeSchedules(
    [{ day: '2026-05-15', stage: 'Main', start: '2026-05-15 21:00' }],
    [{ day: '2026-05-16', stage: 'Second', start: '2026-05-16 20:00' }],
  );
  assert.equal(merged?.length, 2);

  // Prefers schedule when present.
  const fromSchedule = actSets({
    schedule: [{ day: '2026-05-15', stage: 'Kinetic', start: '2026-05-15 20:00' }],
    sources: [
      {
        sourceType: 'clashfinder',
        sourceUrl: 'https://clashfinder.com/s/test',
        quotedSpan: 'Act',
        evidence: 'billed',
        extractor: 'clashfinder',
        sets: [{ day: '2026-05-15', stage: 'Old', start: '2026-05-15 19:00' }],
      },
    ],
  });
  assert.deepEqual(fromSchedule, [{ day: '2026-05-15', stage: 'Kinetic', start: '2026-05-15 20:00' }]);

  // Falls back to sources.sets when schedule is empty.
  const fromSources = actSets({
    sources: [
      {
        sourceType: 'clashfinder',
        sourceUrl: 'https://clashfinder.com/s/test',
        quotedSpan: 'Act',
        evidence: 'billed',
        extractor: 'clashfinder',
        sets: [{ day: '2026-05-15', stage: 'Cosmic', start: '2026-05-15 18:00' }],
      },
    ],
  });
  assert.deepEqual(fromSources, [{ day: '2026-05-15', stage: 'Cosmic', start: '2026-05-15 18:00' }]);
});

test('mergeLineup populates structured schedule on CandidatePerformer', () => {
  const result = mergeLineup({
    input: { eventName: 'Test Fest', year: 2026 },
    editionKey: 'test-fest/2026',
    seriesSlug: 'test-fest',
    facts: {},
    claims: [
      {
        id: 'c1',
        jobId: 'j1',
        documentId: 'd1',
        sourceType: 'clashfinder',
        sourceUrl: 'https://clashfinder.com/s/test',
        name: 'Zedd',
        quotedSpan: 'Zedd',
        evidence: 'billed',
        day: '2026-05-15',
        stage: 'kineticFIELD',
        startTime: '2026-05-15 22:00',
        endTime: '2026-05-15 23:00',
        extractor: 'clashfinder',
        extractorVersion: '1',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ],
    aliases: {},
    blocklist: [],
    stats: [],
  });
  assert.equal(result.performers.length, 1);
  assert.deepEqual(result.performers[0].schedule, [
    { day: '2026-05-15', stage: 'kineticFIELD', start: '2026-05-15 22:00', end: '2026-05-15 23:00' },
  ]);
});

test('SupabaseLineupStore.upsertEdition persists schedule, syncs days/stages, and handles missing column deploy window', async () => {
  const fake = fakeSupabase();
  const store = new SupabaseLineupStore(fake.db as any);
  const edition: Edition = {
    id: 'ed-1',
    key: 'test-fest/2026',
    year: 2026,
    name: 'Test Fest',
    status: 'verified',
    updatedAt: '2026-01-01T00:00:00Z',
    performances: [
      {
        artistKey: 'zedd',
        name: 'Zedd',
        days: [],
        stages: [],
        schedule: [{ day: '2026-05-15', stage: 'Main', start: '2026-05-15 22:00', end: '2026-05-15 23:00' }],
        status: 'billed',
        confidence: 0.9,
        sources: [],
      },
    ],
  };
  await store.upsertEdition(edition);
  const rows = fake.tables.get('performances') ?? [];
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].days, ['2026-05-15']);
  assert.deepEqual(rows[0].stages, ['Main']);
  assert.deepEqual(rows[0].schedule, [{ day: '2026-05-15', stage: 'Main', start: '2026-05-15 22:00', end: '2026-05-15 23:00' }]);

  // Deploy-window retry when schedule column does not exist yet.
  const fb = fakeSupabase();
  const origFrom = (fb.db as any).from.bind(fb.db);
  let insertAttempt = 0;
  (fb.db as any).from = (table: string) => {
    const q = origFrom(table);
    if (table !== 'performances') return q;
    return new Proxy(q, {
      get(target, prop, receiver) {
        if (prop === 'insert') {
          return (data: any) => {
            insertAttempt += 1;
            if (insertAttempt === 1) {
              return Promise.resolve({
                data: null,
                error: { code: 'PGRST204', message: "Could not find the 'schedule' column of 'performances' in the schema cache" },
              });
            }
            return target.insert(data);
          };
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
  };
  const fbStore = new SupabaseLineupStore(fb.db as any);
  await fbStore.upsertEdition(edition);
  assert.equal(insertAttempt, 2);
  const fbRows = fb.tables.get('performances') ?? [];
  assert.equal(fbRows.length, 1);
  assert.equal('schedule' in fbRows[0], false);
});

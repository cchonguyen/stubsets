import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { dispatch } from './helpers/testApp.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { eventsRouter } from '../src/server/events/routes.ts';
import { fromEmail } from '../src/services/table.ts';
import type { LoggedEvent } from '../src/server/events/types.ts';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0091_p2_0_logged_events_slim_view.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

test('migration 0091 creates SECURITY INVOKER logged_events_slim view with trimmed details and precomputed flags', () => {
  assert.match(sql, /create or replace view public\.logged_events_slim\s+with \(security_invoker = true\) as/i);
  assert.doesNotMatch(sql, /\n\s*sources,\n/i);
  assert.doesNotMatch(sql, /\n\s*captured,\n/i);
  assert.doesNotMatch(sql, /\n\s*input,\n/i);
  assert.match(sql, /when coalesce\(details->>'status', ''\) in \('choose', 'candidates'\) then details/i);
  assert.match(sql, /as from_email,/i);
  assert.match(sql, /as date_confirmed/i);
  assert.match(sql, /where deleted_at is null;/i);
  assert.match(sql, /revoke all on public\.logged_events_slim from public, anon;/i);
  assert.match(sql, /grant select on public\.logged_events_slim to authenticated, service_role;/i);
});

test('SupabaseLineupStore.listEventSummaries reads logged_events_slim and maps boolean flags', async () => {
  const fake = fakeSupabase();
  fake.seed('logged_events_slim', [
    {
      id: 'ev-1',
      name: 'Coachella',
      details: { status: 'resolved', candidates: [], notes: [] },
      seen: [],
      days_attended: [],
      companions: [],
      from_email: true,
      date_confirmed: true,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ]);
  const store = new SupabaseLineupStore(fake.db as any);
  const rows = await store.listEventSummaries();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].fromEmail, true);
  assert.equal(rows[0].dateConfirmed, true);
  assert.deepEqual(fake.calls, ['select logged_events_slim']);
});

test('SupabaseLineupStore.listEventSummaries falls back to listEvents when view is absent', async () => {
  const fake = fakeSupabase();
  fake.seed('logged_events', [
    {
      id: 'ev-2',
      name: 'Portola',
      details: { status: 'resolved', candidates: [], notes: [] },
      sources: { startDate: { sourceType: 'email' } },
      seen: [],
      days_attended: [],
      companions: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ]);
  const origFrom = (fake.db as any).from.bind(fake.db);
  (fake.db as any).from = (table: string) => {
    if (table === 'logged_events_slim') {
      const missingErr = { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.logged_events_slim'" } };
      return {
        select: () => ({
          order: () => ({
            range: () => Promise.resolve(missingErr),
          }),
        }),
      };
    }
    return origFrom(table);
  };
  const store = new SupabaseLineupStore(fake.db as any);
  const rows = await store.listEventSummaries();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'ev-2');
});

test('GET /api/events uses listEventSummaries when available instead of listEvents', async () => {
  let summariesCalled = 0;
  let fullCalled = 0;
  const mockStore = {
    listEventSummaries: async () => {
      summariesCalled += 1;
      return [];
    },
    listEvents: async () => {
      fullCalled += 1;
      return [];
    },
    getEditionHeaders: async () => [],
    getJobSummaries: async () => [],
    editionLineupFacts: async () => ({}),
  };
  const app = express();
  app.use('/api', eventsRouter({ store: mockStore as any, now: () => new Date() } as any, { kick: async () => undefined }));
  const res = await dispatch(app, { url: '/api/events', method: 'GET' } as any);
  assert.equal(res.status, 200);
  assert.equal(summariesCalled, 1);
  assert.equal(fullCalled, 0);
});

test('fromEmail prefers precomputed boolean flag over empty sources', () => {
  const base = {
    id: 'e1',
    input: '',
    name: 'Test',
    sources: {},
    details: { status: 'resolved', candidates: [], notes: [] },
    seen: [],
    daysAttended: [],
    companions: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  } as unknown as LoggedEvent;
  assert.equal(fromEmail({ ...base, fromEmail: true }), true);
  assert.equal(fromEmail({ ...base, fromEmail: false }), false);
  assert.equal(fromEmail({ ...base, sources: { startDate: { sourceType: 'email' } } }), true);
});

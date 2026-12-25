import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { canonicalOverrides, checkUndo, diffEvent } from '../src/server/events/activityLog.ts';
import { deriveMacroParent, genreResolver } from '../src/server/events/genreVocabulary.ts';
import type { VocabGenre } from '../src/server/events/genreTypes.ts';
import type { LoggedEvent } from '../src/server/events/types.ts';
import { undoActivity } from '../src/server/events/undo.ts';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0098_p3_wrapup_bundle_and_genres.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

test('migration 0098 covers overrides cleanup, brands RLS, get_member_events_bundle, and genre_relations umbrella fold without destructive drops', () => {
  assert.match(sql, /delete from public\.activity_log\s+where field = 'overrides'/i);
  assert.match(sql, /grant select on table public\.brands to authenticated;/i);
  assert.match(sql, /create policy members_read on public\.brands/i);
  assert.match(sql, /create or replace function public\.get_member_events_bundle\(p_user_id uuid default null\)/i);
  assert.match(sql, /security invoker/i);
  assert.match(sql, /revoke all on function public\.get_member_events_bundle\(uuid\) from public, anon;/i);
  assert.match(sql, /grant execute on function public\.get_member_events_bundle\(uuid\) to authenticated, service_role;/i);
  assert.match(sql, /'umbrella'::text/i);
  assert.match(sql, /insert into public\.genre_relations \(source_key, target_key, type, weight, origin\)/i);
  assert.doesNotMatch(sql, /drop table.*genre_umbrellas/i);
  assert.doesNotMatch(sql, /drop column.*parent/i);
  assert.doesNotMatch(sql, /drop column.*body/i);
});

test('overrides is ignored by diffEvent and {} === null/undefined in checkUndo', () => {
  const base: LoggedEvent = {
    id: 'ev-1',
    input: 'Max Styler',
    name: 'Max Styler',
    year: 2025,
    seen: [],
    sources: {},
    details: { status: 'resolved', candidates: [], notes: [] },
    daysAttended: [],
    companions: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const drafts = diffEvent(base, { ...base, overrides: {} });
  assert.equal(drafts.length, 0);
  assert.equal(canonicalOverrides({}), null);
  assert.equal(canonicalOverrides(null), null);
  assert.deepEqual(canonicalOverrides({ name: 'Custom' }), { name: 'Custom' });
  assert.deepEqual(
    checkUndo(
      { id: 'a1', eventId: 'ev-1', action: 'update', field: 'overrides', before: null, after: {}, sensitive: false, at: '2026-01-01T00:00:00Z' },
      null,
      true,
    ),
    { ok: true },
  );
});

test('undoActivity syncs ev.overrides when undoing a linked event shared field edit', async () => {
  const ev: LoggedEvent = {
    id: 'ev-linked',
    editionId: 'ed-1',
    input: 'Max Styler',
    name: 'My Custom Title',
    year: 2025,
    overrides: { name: 'My Custom Title' },
    seen: [],
    sources: {},
    details: { status: 'resolved', candidates: [], notes: [] },
    daysAttended: [],
    companions: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  let saved: any = null;
  const mockStore = {
    listActivity: async () => [
      { id: 'act-1', eventId: 'ev-linked', action: 'update' as const, field: 'name', before: 'Max Styler', after: 'My Custom Title', sensitive: false, at: '2026-01-01T00:00:00Z' },
    ],
    getEvent: async () => ev,
    putEvent: async (next: LoggedEvent) => {
      saved = next;
    },
  } as any;
  const out = await undoActivity(mockStore, 'act-1', true);
  assert.deepEqual(out, { ok: true });
  assert.equal(saved?.name, 'Max Styler');
  assert.deepEqual(saved?.overrides, { name: 'Max Styler' });
});

test('deriveMacroParent walks primaryParent to macro safely and handles cycles', () => {
  const byKey = new Map<string, VocabGenre>([
    ['macro:electronic', { key: 'macro:electronic', name: 'Electronic', level: 'macro', aliases: [], umbrellas: [] }],
    ['family:house', { key: 'family:house', name: 'House', level: 'family', primaryParent: 'macro:electronic', aliases: [], umbrellas: [] }],
    ['techhouse', { key: 'techhouse', name: 'Tech House', level: 'genre', primaryParent: 'family:house', aliases: [], umbrellas: [] }],
    ['loopa', { key: 'loopa', name: 'Loop A', level: 'genre', primaryParent: 'loopb', aliases: [], umbrellas: [] }],
    ['loopb', { key: 'loopb', name: 'Loop B', level: 'family', primaryParent: 'loopa', aliases: [], umbrellas: [] }],
  ]);
  assert.equal(deriveMacroParent(byKey, byKey.get('techhouse')), 'Electronic');
  assert.equal(deriveMacroParent(byKey, byKey.get('family:house')), 'Electronic');
  assert.equal(deriveMacroParent(byKey, byKey.get('macro:electronic')), 'Electronic');
  assert.equal(deriveMacroParent(byKey, byKey.get('loopa')), undefined);
  assert.equal(genreResolver({ genres: [...byKey.values()] }, []).resolve('Tech House').parent, 'Electronic');
});

test('getGenreVocabulary reads umbrellas from genre_relations type=umbrella and getMemberEventsBundle maps RPC payload', async () => {
  const fake = fakeSupabase();
  fake.seed('genres', [
    { key: 'hiphop', name: 'Hip-Hop', level: 'family' },
    { key: 'trap', name: 'Trap', level: 'genre' },
  ]);
  fake.seed('genre_aliases', []);
  fake.seed('genre_relations', [
    { source_key: 'trap', target_key: 'hiphop', type: 'umbrella', weight: 1, origin: 'curated' },
    { source_key: 'trap', target_key: 'hiphop', type: 'secondary_parent', weight: 1, origin: 'curated' },
  ]);
  const store = new SupabaseLineupStore(fake.db as any);
  const vocab = await store.getGenreVocabulary();
  const trap = vocab.genres.find((g) => g.key === 'trap');
  assert.deepEqual(trap?.umbrellas, ['hiphop']);
  assert.deepEqual(trap?.relations, [{ target: 'hiphop', type: 'secondary_parent', weight: 1, origin: 'curated' }]);

  (fake.db as any).rpc = async (fn: string) => {
    assert.equal(fn, 'get_member_events_bundle');
    return {
      data: {
        events: [
          {
            id: 'ev-1',
            name: 'Portola',
            edition_id: 'ed-1',
            lineup_job_id: 'job-1',
            seen: [{ key: 'four tet', name: 'Four Tet', from: 'lineup' }],
            details: { status: 'resolved', candidates: [], notes: [] },
            days_attended: [],
            companions: [],
            from_email: true,
            date_confirmed: true,
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
        headers: [
          {
            id: 'ed-1',
            key: 'portola/2025',
            series_slug: 'portola',
            year: 2025,
            name: 'Portola',
            venue_id: 'v-1',
            status: 'confirmed',
            updated_at: '2026-01-01T00:00:00Z',
            event_series: { name: 'Portola', kind: 'festival', brands: { name: 'Goldenvoice', artist_keys: [] } },
          },
        ],
        venueFormats: [{ id: 'v-1', default_format: 'festival', setting: 'outdoor' }],
        tourSiblings: [],
        lineupFacts: [{ edition_id: 'ed-1', act_count: 12, has_clashfinder: true }],
        jobs: [{ id: 'job-1', event_id: 'ev-1', status: 'needs_review', act_count: 5 }],
      },
      error: null,
    };
  };
  const bundle = await store.getMemberEventsBundle();
  assert.ok(bundle);
  assert.equal(bundle.events.length, 1);
  assert.equal(bundle.events[0].fromEmail, true);
  assert.equal(bundle.events[0].dateConfirmed, true);
  assert.equal(bundle.headers[0].seriesBrand, 'Goldenvoice');
  assert.equal(bundle.venueFormats.get('v-1')?.defaultFormat, 'festival');
  assert.deepEqual(bundle.byEdition['ed-1'], { acts: 12, clashfinder: true });
  assert.equal(bundle.jobSummaries[0].actCount, 5);
});

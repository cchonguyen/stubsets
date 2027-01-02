// Egress reduction tests: slim lookup_jobs projections (no candidate JSONB on bulk/cron reads)
// and header-only edition read/write methods that never touch the performances table.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import type { EditionHeader, LookupJob, ReviewQueueItem } from '../src/server/lineup/types.ts';
import { acceptFormatSuggestion } from '../src/server/events/formatImport.ts';
import { confirmLookup } from '../src/server/lineup/learning.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { entitiesRouter } from '../src/server/entities/routes.ts';
import { eventsRouter } from '../src/server/events/routes.ts';
import { withEntityLinks } from '../src/server/entities/linkingStore.ts';
import { runAsMember } from '../src/server/auth/requestScope.ts';
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const NOW = new Date('2026-12-15T12:00:00Z');

async function readSupabaseStoreSources(): Promise<string> {
  const parts = [await readFile(path.resolve('src/server/lineup/store/supabaseStore.ts'), 'utf8')];
  const dir = path.resolve('src/server/lineup/store/supabase');
  const entries = (await readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isFile() && e.name.endsWith('.ts'))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    parts.push(await readFile(path.join(dir, e.name), 'utf8'));
  }
  return parts.join('\n');
}

function recordingDb() {
  const fake = fakeSupabase();
  const calls: Array<{ table: string; op: string; arg?: unknown }> = [];
  const baseFrom = (fake.db as any).from.bind(fake.db);
  (fake.db as any).from = (table: string) => {
    const q = baseFrom(table);
    return new Proxy(q, {
      get(target, prop, receiver) {
        const val = Reflect.get(target, prop, receiver);
        if (typeof val === 'function' && ['select', 'update', 'upsert', 'insert', 'delete'].includes(String(prop))) {
          return (...args: unknown[]) => {
            calls.push({ table, op: String(prop), arg: args[0] });
            return val.apply(target, args);
          };
        }
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
  };
  return { fake, calls };
}

test('getJobSummaries avoids selecting candidate for non-needs_review jobs and counts acts for needs_review', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('lookup_jobs', [
    {
      id: 'j-confirmed',
      kind: 'lineup',
      edition_key: 'a/2026',
      status: 'confirmed',
      stage: 'done',
      event_id: 'ev-1',
      candidate: { performers: [{ name: 'Act A' }, { name: 'Act B' }] },
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
    {
      id: 'j-review',
      kind: 'lineup',
      edition_key: 'b/2026',
      status: 'needs_review',
      stage: 'done',
      event_id: 'ev-2',
      candidate: { performers: [{ name: 'Act 1' }, { name: 'Act 2' }, { name: 'Act 3' }] },
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
    {
      id: 'j-waiting',
      kind: 'lineup',
      edition_key: 'c/2026',
      status: 'waiting_quota',
      stage: 'extract',
      event_id: 'ev-3',
      waiting_reason: 'gemini_daily_limit',
      next_attempt_at: '2026-12-16T00:00:00Z',
      candidate: null,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);

  // Only confirmed + waiting: candidate should NEVER be selected.
  const noReview = await store.getJobSummaries(['j-confirmed', 'j-waiting']);
  assert.equal(noReview.length, 2);
  assert.deepEqual(
    calls.filter((c) => c.table === 'lookup_jobs' && c.op === 'select').map((c) => c.arg),
    ['id, event_id, status, waiting_reason, next_attempt_at'],
  );
  assert.equal(noReview.find((j) => j.id === 'j-confirmed')!.actCount, 0);
  assert.equal(noReview.find((j) => j.id === 'j-waiting')!.waitingReason, 'gemini_daily_limit');

  // Including a needs_review job: candidate is fetched only for that row to compute actCount.
  calls.length = 0;
  const withReview = await store.getJobSummaries(['j-confirmed', 'j-review']);
  assert.equal(withReview.find((j) => j.id === 'j-review')!.actCount, 3);
  assert.equal(withReview.find((j) => j.id === 'j-confirmed')!.actCount, 0);
  assert.deepEqual(
    calls.filter((c) => c.table === 'lookup_jobs' && c.op === 'select').map((c) => c.arg),
    ['id, event_id, status, waiting_reason, next_attempt_at', 'id, candidate'],
  );
});

test('dueJobs and non-lineup findJobs never select candidate', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('lookup_jobs', [
    {
      id: 'j-due',
      kind: 'lineup',
      edition_key: 'a/2026',
      status: 'queued',
      stage: 'collect',
      attempts: 0,
      discovery_done: false,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
    {
      id: 'j-art',
      kind: 'resolve_artists',
      edition_key: 'a/2026',
      status: 'failed',
      stage: 'done',
      attempts: 1,
      discovery_done: true,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);
  const due = await store.dueJobs(NOW, 5);
  assert.ok(due.some((j) => j.id === 'j-due'));

  const art = await store.findJobs({ kind: 'resolve_artists', statuses: ['failed'], limit: 10 });
  assert.equal(art.length, 1);

  const selects = calls.filter((c) => c.table === 'lookup_jobs' && c.op === 'select').map((c) => String(c.arg));
  assert.equal(selects.length, 2);
  for (const sel of selects) {
    assert.ok(sel !== '*' && !sel.includes('candidate'), `unexpected candidate select: ${sel}`);
  }
});

test('closeStaleReviewJobs clears candidate when marking stale review jobs confirmed', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('lookup_jobs', [
    {
      id: 'j-stale',
      kind: 'lineup',
      edition_id: 'ed-1',
      edition_key: 'fest/2026',
      event_id: null,
      status: 'needs_review',
      stage: 'done',
      candidate: { performers: [{ name: 'Huge Lineup' }] },
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);
  const closed = await store.closeStaleReviewJobs('ed-1', 'fest/2026', NOW.toISOString());
  assert.equal(closed, 1);
  const upd = calls.find((c) => c.table === 'lookup_jobs' && c.op === 'update');
  assert.ok(upd, 'expected update on lookup_jobs');
  assert.equal((upd.arg as Record<string, unknown>).candidate, null);
});

test('getEditionHeader and updateEditionHeader never touch performances', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('event_editions', [
    {
      id: 'ed-1',
      key: 'fest/2026',
      year: 2026,
      name: 'Fest 2026',
      status: 'verified',
      has_lineup: true,
      format: null,
      updated_at: NOW.toISOString(),
    },
  ]);
  fake.seed('performances', [
    {
      edition_id: 'ed-1',
      artist_key: 'act-a',
      name: 'Act A',
      days: [],
      stages: [],
      status: 'billed',
      confidence: 1,
      sources: [],
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);
  const header = await store.getEditionHeader('ed-1');
  assert.ok(header);
  assert.equal(header.name, 'Fest 2026');

  const updated: EditionHeader = { ...header, format: 'festival', updatedAt: '2026-12-15T13:00:00Z' };
  await store.updateEditionHeader(updated);

  assert.equal(
    calls.filter((c) => c.table === 'performances').length,
    0,
    'header-only read/write must not touch performances',
  );
  assert.equal(fake.tables.get('performances')!.length, 1, 'existing performances remain intact');
  assert.equal(fake.tables.get('event_editions')![0].format, 'festival');
});

test('acceptFormatSuggestion uses header-only writeEdition without reading or rewriting performances', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('event_editions', [
    {
      id: 'ed-fmt-1',
      key: 'club/2026-05-01',
      year: 2026,
      name: 'Club Night',
      start_date: '2026-05-01',
      status: 'verified',
      has_lineup: true,
      format: null,
      updated_at: NOW.toISOString(),
    },
  ]);
  fake.seed('performances', [
    {
      edition_id: 'ed-fmt-1',
      artist_key: 'dj-x',
      name: 'DJ X',
      days: [],
      stages: [],
      status: 'billed',
      confidence: 1,
      sources: [],
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);
  const item: ReviewQueueItem = {
    id: 'rq-1',
    kind: 'format_suggestion',
    status: 'open',
    editionId: 'ed-fmt-1',
    payload: { format: 'club_night', by: 'quote', quote: 'Club night doors 10pm', url: 'https://example.com' },
    createdAt: NOW.toISOString(),
  };

  const result = await acceptFormatSuggestion(store, item);
  assert.equal(result.edition.format, 'club_night');
  assert.equal(calls.filter((c) => c.table === 'performances').length, 0, 'must not touch performances');
  assert.equal(fake.tables.get('performances')!.length, 1);
  const changes = fake.tables.get('edition_changes') ?? [];
  assert.equal(changes.length, 1);
  assert.equal(changes[0].after.format, 'club_night');
  assert.equal('performanceCount' in changes[0].after, false, 'header-only diff must not record bogus performanceCount');
});

test('confirmLookup clears job.candidate once the confirmed edition is persisted', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'egress-confirm-')));
  const job: LookupJob = {
    id: 'job-confirm-1',
    kind: 'lineup',
    editionKey: 'test-show/2026-06-01',
    status: 'needs_review',
    stage: 'done',
    input: { eventName: 'Test Show', year: 2026, startDate: '2026-06-01', venue: 'The Venue', city: 'Los Angeles', country: 'US' },
    attempts: 1,
    pendingExtraction: [],
    discoveryDone: true,
    facts: {},
    candidate: {
      editionKey: 'test-show/2026-06-01',
      cached: false,
      facts: { name: 'Test Show', startDate: '2026-06-01', venue: 'The Venue', city: 'Los Angeles', country: 'US', sources: {} },
      performers: [
        {
          key: 'act-one',
          name: 'Act One',
          days: [],
          stages: [],
          status: 'billed',
          confidence: 0.9,
          flagged: false,
          sources: [{ sourceType: 'promoter', sourceUrl: 'https://example.com', quotedSpan: 'Act One', evidence: 'billed', extractor: 'test' }],
        },
      ],
      droppedCount: 0,
    },
    log: [],
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
  await store.createJob(job);

  await confirmLookup(store, job, {
    facts: { name: 'Test Show', startDate: '2026-06-01', venue: 'The Venue', city: 'Los Angeles', country: 'US' },
    performers: [{ key: 'act-one', name: 'Act One', accepted: true, seen: true }],
  });

  const saved = await store.getJob('job-confirm-1');
  assert.equal(saved?.status, 'confirmed');
  assert.ok(saved?.editionId, 'editionId should be set');
  assert.equal(saved?.candidate, undefined, 'candidate JSONB should be cleared after confirmation');
});

test('bytesRead guardrail: 100 confirmed jobs with 40 KB candidates stay under 20 KB via getJobSummaries', async () => {
  const { fake } = recordingDb();
  const bigCandidate = {
    performers: Array.from({ length: 120 }, (_, i) => ({
      name: `Artist Name ${i}`,
      sources: [{ url: 'https://example.com/lineup', quote: 'x'.repeat(250) }],
    })),
  };
  const ids = Array.from({ length: 100 }, (_, i) => `job-${i}`);
  fake.seed(
    'lookup_jobs',
    ids.map((id) => ({
      id,
      kind: 'lineup',
      edition_key: `ed/${id}`,
      status: 'confirmed',
      stage: 'done',
      event_id: `ev-${id}`,
      candidate: bigCandidate,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    })),
  );

  const store = new SupabaseLineupStore(fake.db as any);
  const summaries = await store.getJobSummaries(ids);
  assert.equal(summaries.length, 100);
  // Full SELECT * would transfer ~4 MB; projected summary stays well under 20 KB.
  assert.ok(fake.bytesRead.n < 20_000, `expected <20 KB egress, read ${fake.bytesRead.n} bytes`);
});

test('guardrail: supabaseStore does not add new SELECT * queries on lookup_jobs or source_documents', async () => {
  const src = await readSupabaseStoreSources();
  const jobSelectStars = [...src.matchAll(/lookup_jobs'\)\.select\('\*'\)/g)];
  // Allowed existing single-row / explicit callers: getJob, listJobs, getJobs (3 total; listCanonicalJobs now projects).
  assert.ok(
    jobSelectStars.length <= 3,
    `expected at most 3 lookup_jobs.select('*') occurrences in supabaseStore, found ${jobSelectStars.length}`,
  );
  const docSelectStars = [...src.matchAll(/source_documents'\)\.select\('\*'\)/g)];
  // Allowed only in single-row getDocument(id) (1 total).
  assert.ok(
    docSelectStars.length <= 1,
    `expected at most 1 source_documents.select('*') occurrence in supabaseStore, found ${docSelectStars.length}`,
  );
});

test('guardrail: no new full-table list().find/filter anti-patterns added in src/server/', async () => {
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const d of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) await walk(p);
      else if (/\.ts$/.test(d.name)) files.push(p);
    }
  };
  await walk(path.resolve('src/server'));

  let reviewListFinds = 0;
  let genreListFilters = 0;
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    reviewListFinds += [...text.matchAll(/listReviewItems\([^)]*\)\)\.find\(/g)].length;
    genreListFilters += [...text.matchAll(/listArtistGenres\(\)\)\.filter\(/g)].length;
  }

  // Ratchet ceilings: tighten toward 0 as existing callers move to PK / .in() SQL queries.
  assert.ok(
    reviewListFinds <= 8,
    `new listReviewItems().find() added (${reviewListFinds} > 8); query by ID in SQL instead`,
  );
  assert.ok(
    genreListFilters <= 1,
    `new listArtistGenres().filter() added (${genreListFilters} > 1); use listArtistGenresByKeys(keys) instead`,
  );
});

test('getReviewItem reads a single row by primary key instead of scanning review_queue', async () => {
  const { fake } = recordingDb();
  fake.seed(
    'review_queue',
    Array.from({ length: 300 }, (_, i) => ({
      id: `rq-${i}`,
      kind: 'format_suggestion',
      edition_id: `ed-${i}`,
      payload: { format: 'club_night', quote: 'x'.repeat(300) },
      status: 'open',
      created_at: NOW.toISOString(),
    })),
  );

  const store = new SupabaseLineupStore(fake.db as any);
  const item = await store.getReviewItem('rq-42');
  assert.equal(item?.id, 'rq-42');
  assert.equal(fake.rowsRead.n, 1, 'should read exactly 1 row');
  assert.ok(fake.bytesRead.n < 1_000, `expected <1 KB, read ${fake.bytesRead.n} bytes`);
});

test('listCanonicalJobs omits candidate, resolveArtistKey and listImportsByEvent read targeted rows only', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('lookup_jobs', [
    {
      id: 'cj-1',
      kind: 'lineup',
      edition_key: 'f/2026',
      status: 'needs_review',
      stage: 'done',
      event_id: null,
      candidate: { performers: Array.from({ length: 100 }, (_, i) => ({ name: `Act ${i}` })) },
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
  ]);
  fake.seed('artist_aliases', [{ alias_normalized: 'fred again', canonical_name: 'Fred again..' }]);
  fake.seed(
    'canonical_artists',
    Array.from({ length: 500 }, (_, i) => ({ key: i === 0 ? 'fred again' : `artist ${i}`, name: i === 0 ? 'Fred again..' : `Artist ${i}` })),
  );
  fake.seed(
    'email_imports',
    Array.from({ length: 200 }, (_, i) => ({
      id: `imp-${i}`,
      status: 'added',
      data: { id: `imp-${i}`, eventId: `ev-${i}`, status: 'added', seller: 'Ticketmaster', updatedAt: NOW.toISOString() },
    })),
  );

  const store = new SupabaseLineupStore(fake.db as any);
  await store.listCanonicalJobs(30);
  const jobSelect = calls.find((c) => c.table === 'lookup_jobs' && c.op === 'select');
  assert.ok(jobSelect && String(jobSelect.arg) !== '*' && !String(jobSelect.arg).includes('candidate'));

  fake.rowsRead.n = 0;
  const resolved = await store.resolveArtistKey('fred again');
  assert.equal(resolved, 'fred again');
  assert.ok(fake.rowsRead.n <= 2, `expected <= 2 rows read, got ${fake.rowsRead.n}`);

  fake.rowsRead.n = 0;
  const imports = await store.listImportsByEvent('ev-42');
  assert.equal(imports.length, 1);
  assert.equal(imports[0].eventId, 'ev-42');
  assert.equal(fake.rowsRead.n, 1, 'should read only the matching import row');
});

test('GET /api/manage/canonical/artists/:key reads only the target artist, its performances, and its edition headers', async () => {
  const { fake } = recordingDb();
  fake.seed(
    'canonical_artists',
    Array.from({ length: 400 }, (_, i) => ({
      key: i === 0 ? 'daft punk' : `artist ${i}`,
      name: i === 0 ? 'Daft Punk' : `Artist ${i}`,
      mbid: i === 0 ? '056e4f3e-d505-4dad-8ec1-d04f521cbb56' : null,
    })),
  );
  fake.seed(
    'event_editions',
    Array.from({ length: 100 }, (_, i) => ({
      id: `ed-${i}`,
      key: `fest-${i}/2026`,
      name: `Fest ${i} 2026`,
      year: 2026,
      start_date: '2026-04-10',
      status: i === 0 ? 'verified' : 'provisional',
      updated_at: NOW.toISOString(),
    })),
  );
  fake.seed(
    'performances',
    Array.from({ length: 600 }, (_, i) => ({
      id: `perf-${i}`,
      edition_id: `ed-${i % 100}`,
      artist_key: i < 2 ? 'daft punk' : `artist ${(i % 399) + 1}`,
      name: i < 2 ? 'Daft Punk' : `Artist ${(i % 399) + 1}`,
      status: 'confirmed',
    })),
  );
  fake.seed('canonical_artist_portraits', [
    {
      artist_key: 'daft punk',
      portrait_status: 'ready',
      portrait_source: 'spotify',
      portrait_key: 'artists/abc1234567890123-256.webp',
      portrait_locked: false,
      updated_at: NOW.toISOString(),
    },
  ]);

  (fake.db as any).rpc = async (fn: string) => {
    if (fn === 'canonical_community_counts') return { data: [{ name_key: 'daft punk', member_count: 3 }], error: null };
    return { data: [], error: null };
  };
  const store = withEntityLinks(new SupabaseLineupStore(fake.db as any));
  const app = express();
  app.use(express.json());
  app.use((_req, _res, next) => runAsMember({ userId: 'owner-1', email: 'owner@test.example', role: 'owner' }, store, next));
  app.use('/api', entitiesRouter({ store, now: () => NOW } as any));

  fake.rowsRead.n = 0;
  fake.bytesRead.n = 0;
  const res = await dispatch(app, { url: '/api/manage/canonical/artists/daft%20punk' });
  assert.equal(res.status, 200);
  const body = res.json<{ artist: { key: string; editionsCount: number }; appearances: unknown[]; portrait: { portraitStatus: string } | null }>();
  assert.equal(body.artist.key, 'daft punk');
  assert.equal(body.artist.editionsCount, 1, 'counts only verified edition appearances');
  assert.equal(body.appearances.length, 2, 'returns both verified and provisional appearances');
  assert.equal(body.portrait?.portraitStatus, 'ready');
  // Targeted reads: 1 artist + 2 performances + 2 edition headers + 1 portrait = 6 rows (NOT 1,100 rows!).
  assert.ok(fake.rowsRead.n <= 10, `expected <= 10 rows read for single artist detail, got ${fake.rowsRead.n}`);
  assert.ok(fake.bytesRead.n < 5_000, `expected < 5 KB read for single artist detail, got ${fake.bytesRead.n} bytes`);
});

test('guardrail: GET /manage/canonical/artists/:key never scans full canonical_artists or unfiltered performances', async () => {
  const routesText = await readFile(path.resolve('src/server/entities/routes/artistsAndCleanup.ts'), 'utf8');
  const start = routesText.indexOf("'/manage/canonical/artists/:key'");
  const end = routesText.indexOf("router.patch(\n    '/manage/canonical/artists/:key'", start);
  assert.ok(start > 0 && end > start, 'could not locate GET /manage/canonical/artists/:key route block');
  const block = routesText.slice(start, end);
  assert.ok(!block.includes('store.listArtists('), 'artist detail route must use store.getArtist(key), not store.listArtists()');
  assert.ok(!block.includes('store.listEditionHeaders('), 'artist detail route must use store.getEditionHeaders(ids), not store.listEditionHeaders()');
  assert.ok(block.includes('listEditionArtistRefs({ artistKey: key })'), 'artist detail route must filter listEditionArtistRefs by artistKey');
});

test('PATCH /api/events/:id (seen-only linked update) never reads performances or full entity tables', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('event_editions', [
    {
      id: 'ed-fest',
      key: 'fest/2026',
      name: 'Big Fest 2026',
      year: 2026,
      start_date: '2026-04-10',
      status: 'verified',
      updated_at: NOW.toISOString(),
    },
  ]);
  fake.seed(
    'performances',
    Array.from({ length: 120 }, (_, i) => ({
      id: `p-${i}`,
      edition_id: 'ed-fest',
      artist_key: `act ${i}`,
      name: `Act ${i}`,
      status: 'confirmed',
      sources: [{ sourceType: 'promoter', sourceUrl: 'https://fest.example', quotedSpan: 'x'.repeat(500) }],
    })),
  );
  fake.seed('logged_events', [
    {
      id: 'ev-1',
      edition_id: 'ed-fest',
      name: 'Big Fest 2026',
      year: 2026,
      start_date: '2026-04-10',
      venue: 'Polo Club',
      city: 'Indio',
      companions: [],
      seen: [
        { key: 'act 0', name: 'Act 0', from: 'lineup', artistId: 'art-0' },
        { key: 'act 1', name: 'Act 1', from: 'lineup', artistId: 'art-1' },
      ],
      details: { status: 'matched' },
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
  ]);

  const store = withEntityLinks(new SupabaseLineupStore(fake.db as any));
  const app = express();
  app.use(express.json());
  app.use('/api', eventsRouter({ store, now: () => NOW } as any, { kick: () => undefined }));

  calls.length = 0;
  fake.bytesRead.n = 0;
  // Non-entity patch (rating) must not query performances or scan any entity tables.
  const ratingRes = await dispatch(app, {
    method: 'PATCH',
    url: '/api/events/ev-1',
    headers: { 'content-type': 'application/json' },
    body: { rating: 5 },
  });
  assert.equal(ratingRes.status, 200);
  const ratingTables = new Set(calls.map((c) => c.table));
  assert.ok(!ratingTables.has('performances'), 'PATCH /events/:id (rating) must not query performances');
  assert.ok(!ratingTables.has('entities') && !ratingTables.has('user_entities'), 'PATCH /events/:id (rating) must not scan entities');
  assert.ok(!ratingTables.has('artist_aliases'), 'PATCH /events/:id (rating) must not scan artist_aliases');

  // Lineup seen-only toggle must never query performances (even on a 120-act festival).
  calls.length = 0;
  const seenRes = await dispatch(app, {
    method: 'PATCH',
    url: '/api/events/ev-1',
    headers: { 'content-type': 'application/json' },
    body: { seen: [{ name: 'Act 0', from: 'lineup' }] },
  });
  assert.equal(seenRes.status, 200);
  const seenTables = new Set(calls.map((c) => c.table));
  assert.ok(!seenTables.has('performances'), 'PATCH /events/:id (seen lineup toggle) must not query performances');
  assert.ok(!seenTables.has('entities') && !seenTables.has('user_entities'), 'PATCH /events/:id (unchanged seen acts) must not scan entities');
  assert.ok(!seenTables.has('artist_aliases'), 'PATCH /events/:id (unchanged seen acts) must not scan artist_aliases');
});

test('guardrail: editions/suggest, needsYou, and supabaseStore SELECT * ratchets stay locked', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('logged_events', [
    { id: 'ev-1', edition_id: 'ed-1', weekend: 1, deleted_at: null, details: { huge: 'x'.repeat(2000) } },
    { id: 'ev-2', edition_id: null, weekend: null, deleted_at: null, details: { huge: 'x'.repeat(2000) } },
  ]);
  const store = new SupabaseLineupStore(fake.db as any);
  const logged = await store.listLoggedEditionWeekends();
  assert.deepEqual(logged, [{ editionId: 'ed-1', weekend: 1 }]);
  const evSelect = calls.find((c) => c.table === 'logged_events' && c.op === 'select');
  assert.equal(evSelect?.arg, 'edition_id, weekend', 'editions/suggest must select only edition_id, weekend');

  const needsYouText = await readFile(path.resolve('src/services/needsYou.ts'), 'utf8');
  assert.ok(needsYouText.includes('canonicalApi.needsYou()'), 'loadNeedsYou must use lightweight /api/manage/needs-you');
  assert.ok(!needsYouText.includes('sameArtistChecks'), 'loadNeedsYou must never download full same-artist catalog for badge counts');
  assert.ok(!needsYouText.includes('entitiesApi.health'), 'loadNeedsYou must never download full entity health graph for badge counts');

  const storeText = await readSupabaseStoreSources();
  const artistSelectStars = [...storeText.matchAll(/from\('canonical_artists'\)\s*\.select\('\*'\)/g)];
  const portraitSelectStars = [...storeText.matchAll(/from\('canonical_artist_portraits'\)\s*\.select\('\*'\)/g)];
  const perfSelectStars = [...storeText.matchAll(/from\('performances'\)\s*\.select\('\*'\)/g)];
  assert.ok(artistSelectStars.length <= 2, `canonical_artists SELECT * regressed (${artistSelectStars.length} > 2)`);
  assert.ok(portraitSelectStars.length <= 2, `canonical_artist_portraits SELECT * regressed (${portraitSelectStars.length} > 2)`);
  assert.ok(perfSelectStars.length <= 4, `performances SELECT * regressed (${perfSelectStars.length} > 4)`);
});

test('GET /api/events/:id/poll never selects lookup_jobs.candidate JSONB for active jobs', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('logged_events', [
    {
      id: 'ev-poll-1',
      name: 'Fest 2026',
      year: 2026,
      lineup_job_id: 'job-poll-1',
      details: { status: 'matched' },
      companions: [],
      seen: [],
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
  ]);
  fake.seed('lookup_jobs', [
    {
      id: 'job-poll-1',
      kind: 'lineup',
      edition_key: 'fest/2026',
      event_id: 'ev-poll-1',
      status: 'running',
      stage: 'extract',
      candidate: { performers: Array.from({ length: 150 }, (_, i) => ({ name: `Act ${i}`, quote: 'x'.repeat(250) })) },
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);
  const app = express();
  app.use(express.json());
  app.use('/api', eventsRouter({ store, now: () => NOW } as any, { kick: () => undefined }));

  calls.length = 0;
  fake.bytesRead.n = 0;
  const res = await dispatch(app, { url: '/api/events/ev-poll-1/poll' });
  assert.equal(res.status, 200);
  const body = res.json<{ job: { id: string; status: string } | null; detailsStatus: string }>();
  assert.equal(body.job?.id, 'job-poll-1');
  assert.equal(body.job?.status, 'running');
  const jobSelects = calls.filter((c) => c.table === 'lookup_jobs' && c.op === 'select').map((c) => String(c.arg));
  assert.equal(jobSelects.length, 1);
  assert.ok(!jobSelects[0].includes('candidate') && jobSelects[0] !== '*', `pollOne must not select candidate, got ${jobSelects[0]}`);
  assert.ok(fake.bytesRead.n < 2_000, `expected < 2 KB on pollOne, got ${fake.bytesRead.n} bytes`);
});

test('GET /api/canon/venues/suggest selects only name, sets Cache-Control, and is cached on client', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('canonical_venues', [
    { id: 'v-1', name: 'The Forum', aliases: ['kia forum'], city: 'Inglewood', sources: [{ note: 'x'.repeat(1000) }] },
    { id: 'v-2', name: 'Shrine Expo Hall', aliases: ['shrine'], city: 'Los Angeles', sources: [{ note: 'y'.repeat(1000) }] },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);
  const app = express();
  app.use(express.json());
  app.use((_req, _res, next) => runAsMember({ userId: 'member-1', email: 'm@test.example', role: 'member' }, store, next));
  app.use('/api', entitiesRouter({ store, now: () => NOW } as any));

  calls.length = 0;
  const res = await dispatch(app, { url: '/api/canon/venues/suggest?q=for' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json<{ names: string[] }>(), { names: ['The Forum'] });
  assert.equal(res.headers.get('cache-control'), 'private, max-age=300');
  const venueSelects = calls.filter((c) => c.table === 'canonical_venues' && c.op === 'select').map((c) => String(c.arg));
  assert.deepEqual(venueSelects, ['name']);

  const { persistentTtlFor, invalidatedPrefixesFor } = await import('../src/services/clientCache.ts');
  assert.ok(persistentTtlFor('/api/canon/venues/suggest') >= 30 * 60_000);
  assert.ok(!invalidatedPrefixesFor('/api/events/ev-1')?.includes('/api/canon/venues/suggest'));
  assert.ok(!invalidatedPrefixesFor('/api/entities/v-1/attrs')?.includes('/api/canon/venues/suggest'));

  const manageViewText = await readFile(path.resolve('src/components/ManageView.tsx'), 'utf8');
  assert.ok(manageViewText.includes('patchManageData('), 'ManageView must patch local ManageData on single-record edits');
  assert.ok(manageViewText.includes('patchManageHistory('), 'ManageView must patch local history on single-record edits');
});

test('guardrail: places-and-venues single-scans event_editions, is cached on client, and placeCleanup passes before header', async () => {
  const { fake, calls } = recordingDb();
  fake.seed('canonical_venues', [
    { id: 'v-1', name: 'The Forum', city: 'Inglewood', region: 'CA', country: 'United States' },
  ]);
  fake.seed('event_editions', [
    {
      id: 'ed-1',
      key: 'show/2026',
      name: 'Show 2026',
      year: 2026,
      city: 'Inglewood',
      region: 'California',
      country: 'US',
      venue_id: 'v-1',
      series_slug: 'my-series',
      status: 'verified',
      updated_at: NOW.toISOString(),
    },
  ]);
  fake.seed('members', [{ email: 'owner@test.example', user_id: 'owner-1', role: 'owner', blocked: false }]);

  const store = new SupabaseLineupStore(fake.db as any);
  const app = express();
  app.use(express.json());
  app.use((_req, _res, next) => runAsMember({ userId: 'owner-1', email: 'owner@test.example', role: 'owner' }, store, next));
  app.use('/api', entitiesRouter({ store, now: () => NOW } as any));

  // 1. GET /api/manage/canonical/places-and-venues scans event_editions at most once and sets Cache-Control.
  calls.length = 0;
  const res = await dispatch(app, { url: '/api/manage/canonical/places-and-venues' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, max-age=300');
  const edSelects = calls.filter((c) => c.table === 'event_editions' && c.op === 'select');
  assert.equal(edSelects.length, 1, `places-and-venues must scan event_editions once, got ${edSelects.length}`);

  // 2. ownerUserId() is shared across forUser() scopes (only 1 members query total).
  calls.length = 0;
  const scopedA = store.forUser({ userId: 'u-a', role: 'member' });
  const scopedB = store.forUser({ userId: 'u-b', role: 'member' });
  assert.equal(await (scopedA as SupabaseLineupStore).ownerUserId(), 'owner-1');
  assert.equal(await (scopedB as SupabaseLineupStore).ownerUserId(), 'owner-1');
  assert.equal(calls.filter((c) => c.table === 'members').length, 1, 'ownerUserId must be cached across forUser scopes');

  // 3. applyPlaceMerge reuses headers (0 per-row getEditionHeader calls, 0 event_series queries for known series_slug).
  const { applyPlaceMerge } = await import('../src/server/canon/placeCleanup.ts');
  calls.length = 0;
  const merged = await applyPlaceMerge(store, { city: 'Inglewood', region: 'CA', country: 'United States' }, { city: 'Los Angeles', region: 'CA', country: 'United States' });
  assert.equal(merged.updated, 1);
  assert.equal(calls.filter((c) => c.table === 'event_editions' && c.op === 'select').length, 1, 'applyPlaceMerge must only read event_editions once (listEditionHeaders)');
  assert.equal(calls.filter((c) => c.table === 'event_series').length, 0, 'applyPlaceMerge must skip event_series lookup for known series_slug');

  // 4. Client cache TTL and narrow invalidation for places-and-venues and non-event entity edits.
  const { persistentTtlFor, invalidatedPrefixesFor } = await import('../src/services/clientCache.ts');
  assert.ok(persistentTtlFor('/api/manage/canonical/places-and-venues') >= 15 * 60_000);
  assert.ok(!invalidatedPrefixesFor('/api/entities/v-1/attrs')?.includes('/api/events'));
  assert.ok(!invalidatedPrefixesFor('/api/entities/v-1/aliases')?.includes('/api/events'));
  assert.ok(!invalidatedPrefixesFor('/api/entities')?.includes('/api/events'));
  assert.deepEqual(invalidatedPrefixesFor('/api/manage/canonical/place-merge'), [
    '/api/manage/canonical/places-and-venues',
    '/api/manage/canonical/place-cleanup',
  ]);

  // 5. Worker wires R2 response cache when PORTRAITS_BUCKET is bound.
  const workerText = await readFile(path.resolve('worker/index.ts'), 'utf8');
  assert.ok(workerText.includes('withR2ResponseCache('), 'worker/index.ts must wire withR2ResponseCache for PORTRAITS_BUCKET');
});

async function walkSourceFiles(dir: string, exts = /\.(ts|tsx)$/): Promise<string[]> {
  const out: string[] = [];
  const walk = async (cur: string) => {
    for (const d of await readdir(cur, { withFileTypes: true })) {
      const p = path.join(cur, d.name);
      if (d.isDirectory()) await walk(p);
      else if (exts.test(d.name)) out.push(p);
    }
  };
  await walk(path.resolve(dir));
  return out;
}

const toRel = (abs: string) => path.relative(path.resolve('.'), abs).replace(/\\/g, '/');

test('guardrail: full-table catalog list* calls are locked to explicit allowlists in src/server/', async () => {
  // One-way ratchet: removing callers from an allowlist always passes; adding any NEW caller of a
  // full-table catalog scan fails CI immediately. Use targeted PK / .in() lookups (e.g. store.getArtists(keys),
  // store.getEditionHeaders(ids), store.listArtistGenresByKeys(keys)) instead.
  const rules: Array<{
    method: string;
    pattern: RegExp;
    allowedFiles: readonly string[];
    maxTotalCalls?: number;
    hint: string;
  }> = [
    {
      method: 'listCanonicalArtistNames',
      pattern: /\blistCanonicalArtistNames\s*\(/g,
      allowedFiles: ['src/server/entities/routes/artistsAndCleanup.ts'],
      maxTotalCalls: 1,
      hint: 'Reserved exclusively for cached GET /api/canon/artists/suggest; use store.getArtists(keys) for targeted lookups.',
    },
    {
      method: 'listCanonicalVenueNames',
      pattern: /\blistCanonicalVenueNames\s*\(/g,
      allowedFiles: ['src/server/entities/routes/venuesAndPlaces.ts'],
      maxTotalCalls: 1,
      hint: 'Reserved exclusively for cached GET /api/canon/venues/suggest; use store.getCanonicalVenues(ids) or targeted queries.',
    },
    {
      method: 'listArtistNames',
      pattern: /\blistArtistNames\s*\(/g,
      allowedFiles: ['src/server/entities/routes/editions.ts'],
      maxTotalCalls: 1,
      hint: 'Full canonical_artists scan; use store.getArtists(keys) instead.',
    },
    {
      method: 'listArtists',
      pattern: /\blistArtists\s*\(/g,
      allowedFiles: [
        'src/server/entities/routes/artistsAndCleanup.ts',
        'src/server/entities/routes/editions.ts',
        'src/server/entities/sameArtist.ts',
        'src/server/events/genreCatalog.ts',
        'src/server/tours/dryRun.ts',
        'src/server/tours/routes.ts',
      ],
      hint: 'Scans 3,200+ canonical_artists rows (trips Workers Free 10 ms CPU & Supabase egress); use store.getArtists(keys).',
    },
    {
      method: 'listArtistPortraits',
      pattern: /\blistArtistPortraits\s*\(/g,
      allowedFiles: ['src/server/entities/routes/artistsAndCleanup.ts', 'src/server/entities/sameArtist.ts'],
      hint: 'Scans all artist portraits; use store.getArtistPortrait(key) or store.getArtistPortraits(keys).',
    },
    {
      method: 'listCanonicalVenues',
      pattern: /\blistCanonicalVenues\s*\(/g,
      allowedFiles: [
        'src/server/canon/venueFormatSeed.ts',
        'src/server/canon/venueMerge.ts',
        'src/server/entities/routes/venuesAndPlaces.ts',
      ],
      hint: 'Full canonical_venues scan; use store.getCanonicalVenue(id) / store.listVenuesByAliases(aliases).',
    },
    {
      method: 'listArtistGenres',
      pattern: /\blistArtistGenres\s*\(/g,
      allowedFiles: [
        'src/server/entities/canonicalManage.ts',
        'src/server/events/genreCsvApply.ts',
        'src/server/events/genreRoutes.ts',
        'src/server/events/genreVocabularyManage.ts',
        'src/server/events/genres.ts',
      ],
      hint: 'Full artist_genres scan; use store.listArtistGenresByKeys(keys).',
    },
    {
      method: 'listEditionHeaders',
      pattern: /\blistEditionHeaders\s*\(/g,
      allowedFiles: [
        'src/server/canon/autoLink.ts',
        'src/server/canon/autoVerifyRun.ts',
        'src/server/canon/backfill.ts',
        'src/server/canon/dedupeProvisional.ts',
        'src/server/canon/match.ts',
        'src/server/canon/placeCleanup.ts',
        'src/server/canon/venueFill.ts',
        'src/server/canon/venueMerge.ts',
        'src/server/entities/canonicalManage.ts',
        'src/server/entities/editionHealth.ts',
        'src/server/entities/routes/editions.ts',
        'src/server/entities/routes/seriesAndBrands.ts',
        'src/server/entities/seriesHealth.ts',
        'src/server/entities/tourNames.ts',
        'src/server/entities/tourNamesImport.ts',
        'src/server/entities/headlinerFill.ts',
        'src/server/events/formatFill.ts',
        'src/server/tours/dryRun.ts',
        'src/server/tours/routes.ts',
      ],
      hint: 'Prefer store.getEditionHeader(id), store.getEditionHeaders(ids), or store.listEditionsBySeriesSlugs(slugs).',
    },
    {
      method: 'listSeries',
      pattern: /\blistSeries\s*\(/g,
      allowedFiles: [
        'src/server/canon/autoLink.ts',
        'src/server/entities/artistBrandCleanup.ts',
        'src/server/entities/routes/editions.ts',
        'src/server/entities/routes/seriesAndBrands.ts',
        'src/server/entities/seriesCleanup.ts',
        'src/server/entities/seriesHealth.ts',
        'src/server/entities/tourNames.ts',
        'src/server/entities/tourNamesImport.ts',
        'src/server/festivals/dryRun.ts',
      ],
      hint: 'Prefer store.getSeries(slug), store.listSeriesByArtistKey(key), or store.listFestivalSeries().',
    },
  ];

  const files = (await walkSourceFiles('src/server', /\.ts$/)).filter(
    (f) => !toRel(f).startsWith('src/server/lineup/store/'),
  );

  for (const rule of rules) {
    const allowed = new Set(rule.allowedFiles);
    const unexpected: string[] = [];
    let total = 0;
    for (const f of files) {
      const rel = toRel(f);
      const text = await readFile(f, 'utf8');
      const matches = [...text.matchAll(rule.pattern)];
      if (matches.length === 0) continue;
      total += matches.length;
      if (!allowed.has(rel)) unexpected.push(`${rel} (${matches.length})`);
    }
    assert.deepEqual(
      unexpected,
      [],
      `New caller(s) of ${rule.method}() outside allowlist: ${unexpected.join(', ')}. ${rule.hint}`,
    );
    if (rule.maxTotalCalls !== undefined) {
      assert.ok(
        total <= rule.maxTotalCalls,
        `${rule.method}() call count grew (${total} > ${rule.maxTotalCalls}). ${rule.hint}`,
      );
    }
  }
});

test('guardrail: SupabaseLineupStore does not add unregistered list* methods', async () => {
  // Prevents bypassing the call-site allowlist above by inventing a brand-new full-table listFoo() helper.
  // Any newly added list* method must be explicitly reviewed, documented, and (if a broad scan) call-site locked.
  const KNOWN_SUPABASE_STORE_LIST_METHODS = new Set([
    'listJobs',
    'listCanonicalJobs',
    'listPerformerClaims',
    'listSeries',
    'listSeriesByArtistKey',
    'listFestivalSeries',
    'listEditions',
    'listEditionHeaders',
    'listActSets',
    'listEditionArtistRefs',
    'listCanonicalEditionsPage',
    'listEvents',
    'listEventSummaries',
    'listAllActiveEventsByUser',
    'listPendingResearchEvents',
    'listSeenArtistNames',
    'listDeletedEvents',
    'listActivity',
    'listActivityPage',
    'listImports',
    'listImportsByEvent',
    'listUserSettingsByKeys',
    'listPendingResearchUserIds',
    'listArtists',
    'listArtistNames',
    'listLoggedEditionWeekends',
    'listPerformanceBills',
    'listArtistIdCollisions',
    'listArtistNotSame',
    'listArtistPortraits',
    'listPortraitsNeedingLarge',
    'listArtistsNeedingPortraits',
    'listUnresolvedArtists',
    'listArtistGenres',
    'listArtistGenresByKeys',
    'listGenreChanges',
    'listSeenActNames',
    'listGenreVocabChanges',
    'listArtistOrbits',
    'listOrbitChanges',
    'listEntities',
    'listEntityAliases',
    'listEntityLinks',
    'listEntityHistory',
    'listCanonicalHistoryPage',
    'listShareLinks',
    'listShareEvents',
    'listAiCalls',
    'listIngestTraces',
    'listVenuesByAlias',
    'listVenuesByAliases',
    'listAllVenueAliases',
    'listCanonicalVenues',
    'listCanonicalVenueNames',
    'listCanonicalArtistNames',
    'listEditionsByVenueIds',
    'listEditionsByPlace',
    'listEditionsByArtistKey',
    'listEditionsBySeriesSlugs',
    'listCatalogPlacesAndVenues',
    'listCatalogPlaceSummaries',
    'listCatalogVenueSummaries',
    'listTourLinks',
    'listTourStopSiblings',
    'listSeriesArtists',
    'listEditionChanges',
    'listEditionInferences',
    'listInferenceChildren',
    'listActiveInferences',
    'listInferenceVotesFor',
    'listInferenceVotes',
    'listReviewItems',
  ]);

  const src = await readSupabaseStoreSources();
  const found = [
    ...new Set([
      ...[...src.matchAll(/^\s*(?:async\s+)?(list[A-Z][A-Za-z0-9_]*)\s*\(/gm)].map((m) => m[1]),
      ...[...src.matchAll(/export\s+(?:async\s+)?function\s+(list[A-Z][A-Za-z0-9_]*)\s*\(/gm)].map((m) => m[1]),
    ]),
  ];
  const unregistered = found.filter((name) => !KNOWN_SUPABASE_STORE_LIST_METHODS.has(name));
  assert.deepEqual(
    unregistered,
    [],
    `Unregistered SupabaseLineupStore list* method(s): ${unregistered.join(', ')}. ` +
      'Prefer targeted get*(keys) / .in() SQL queries; if a new list* method is genuinely needed, ' +
      'add it to KNOWN_SUPABASE_STORE_LIST_METHODS and lock its call sites + prodSupabase() budget test.',
  );
});

test('hot-path targeted lookups stay bounded on a 500+ row catalog', async () => {
  const { fake } = recordingDb();
  const artists = Array.from({ length: 520 }, (_, i) => ({
    key: i === 0 ? 'zedd' : `artist-${i}`,
    name: i === 0 ? 'Zedd' : `Artist ${i}`,
    mbid: null,
    resolved_at: null,
  }));
  const series = Array.from({ length: 520 }, (_, i) => {
    if (i === 0) return { slug: 'edc-las-vegas', name: 'EDC Las Vegas', kind: 'festival', aliases: ['EDC'] };
    if (i === 1) return { slug: 'coachella-w1', name: 'Coachella', kind: 'festival', aliases: ['coachella'] };
    return { slug: `series-${i}`, name: `Series ${i}`, kind: 'concert', aliases: [] };
  });
  const editions = Array.from({ length: 520 }, (_, i) => {
    if (i === 0) {
      return {
        id: 'ed-t1', key: 'telos/2026-10-03', series_slug: 'telos-tour', year: 2026,
        name: 'Telos Tour - LA', start_date: '2026-10-03', venue: 'Shrine', city: 'Los Angeles', status: 'verified',
        event_series: { kind: 'tour', name: 'Telos Tour' },
      };
    }
    if (i === 1) {
      return {
        id: 'ed-t2', key: 'telos/2026-10-04', series_slug: 'telos-tour', year: 2026,
        name: 'Telos Tour - LA', start_date: '2026-10-04', venue: 'Shrine', city: 'Los Angeles', status: 'verified',
      };
    }
    return {
      id: `ed-${i}`, key: `other-${i}/2026`, series_slug: `other-${i}`, year: 2026,
      name: `Other ${i}`, start_date: '2026-05-01', venue: `Venue ${i}`, city: 'NYC', status: 'verified',
    };
  });
  const genres = Array.from({ length: 520 }, (_, i) => ({
    artist_key: i === 0 ? 'zedd' : `artist-${i}`,
    name: i === 0 ? 'Zedd' : `Artist ${i}`,
    source: 'owner',
    genres: [{ parent: 'Electronic', style: 'House', weight: 1 }],
    checked_at: NOW.toISOString(),
  }));
  fake.seed('canonical_artists', artists);
  fake.seed('event_series', [...series, { slug: 'telos-tour', name: 'Telos Tour', kind: 'tour', aliases: [] }]);
  fake.seed('event_editions', editions);
  fake.seed('performances', [
    {
      id: 'p-1', edition_id: 'ed-t1', artist_key: 'zedd', name: 'Zedd', status: 'confirmed', confidence: 1,
      sources: [{ sourceType: 'promoter', sourceUrl: 'https://example.com/telos', quotedSpan: 'Zedd' }],
    },
  ]);
  fake.seed('artist_genres', genres);
  fake.seed('logged_events', [
    {
      id: 'ev-1', user_id: 'member-1', name: 'Telos Tour - LA', start_date: '2026-10-03',
      edition_id: 'ed-t1', seen: [{ key: 'zedd', name: 'Zedd', from: 'you' }],
      captured: {}, details: {}, overrides: {}, updated_at: NOW.toISOString(), created_at: NOW.toISOString(),
    },
  ]);

  const store = new SupabaseLineupStore(fake.db as any);

  // 1. findSeries avoids scanning 520+ event_series rows
  const { findSeries } = await import('../src/server/lineup/seriesResolve.ts');
  fake.rowsRead.n = 0;
  assert.equal((await findSeries(store, '2027 EDC'))?.slug, 'edc-las-vegas');
  assert.equal((await findSeries(store, 'Coachella 2026'))?.slug, 'coachella-w1');
  assert.ok(fake.rowsRead.n <= 20, `findSeries read too many rows: ${fake.rowsRead.n}`);

  // 2. typedArtistKey avoids scanning 520+ canonical_artists rows
  const { typedArtistKey } = await import('../src/server/lineup/routes.ts');
  fake.rowsRead.n = 0;
  assert.equal(await typedArtistKey(store, 'Zedd at Shrine Oct 3'), 'zedd');
  assert.ok(fake.rowsRead.n <= 5, `typedArtistKey read too many rows: ${fake.rowsRead.n}`);

  // 3. findUniverseArtist avoids scanning 520+ canonical_artists rows
  const { findUniverseArtist } = await import('../src/server/events/genreCatalog.ts');
  fake.rowsRead.n = 0;
  assert.equal((await findUniverseArtist(store, 'zedd'))?.key, 'zedd');
  assert.ok(fake.rowsRead.n <= 5, `findUniverseArtist read too many rows: ${fake.rowsRead.n}`);

  // 4. GET /api/events/:id/tour-nights reads only the matching series_slug
  const memberStore = store.forUser({ userId: 'member-1', role: 'member' });
  const app = express();
  app.use(express.json());
  app.use((_req, _res, next) => runAsMember({ userId: 'member-1', email: 'm@x', role: 'member' }, memberStore, next));
  app.use('/api', eventsRouter({ store: memberStore, now: () => NOW } as any, { kick: async () => {} } as any));
  fake.rowsRead.n = 0;
  const tourRes = await dispatch(app, { url: '/api/events/ev-1/tour-nights' });
  assert.equal(tourRes.status, 200);
  assert.equal(tourRes.json<{ nights: Array<{ editionId: string }> }>().nights.length, 1);
  assert.equal(tourRes.json<{ nights: Array<{ editionId: string }> }>().nights[0].editionId, 'ed-t2');
  assert.ok(fake.rowsRead.n <= 10, `tour-nights read too many rows: ${fake.rowsRead.n}`);

  // 5. Member GET /api/artist-genres and GET /api/events/:id/lineup-genres read only matching keys
  const { genresRouter } = await import('../src/server/events/genreRoutes.ts');
  const gApp = express();
  gApp.use(express.json());
  gApp.use((_req, _res, next) => runAsMember({ userId: 'member-1', email: 'm@x', role: 'member' }, memberStore, next));
  gApp.use('/api', genresRouter({ store: memberStore, now: () => NOW } as any));
  fake.rowsRead.n = 0;
  const gRes = await dispatch(gApp, { url: '/api/artist-genres' });
  assert.equal(gRes.status, 200);
  assert.equal(gRes.json<{ genres: Array<{ key: string }> }>().genres.length, 1);
  assert.ok(fake.rowsRead.n <= 10, `member GET /api/artist-genres read too many rows: ${fake.rowsRead.n}`);

  fake.rowsRead.n = 0;
  const lgRes = await dispatch(gApp, { url: '/api/events/ev-1/lineup-genres' });
  assert.equal(lgRes.status, 200);
  assert.equal(lgRes.json<{ genres: Array<{ key: string }> }>().genres.length, 1);
  assert.ok(fake.rowsRead.n <= 10, `GET /api/events/:id/lineup-genres read too many rows: ${fake.rowsRead.n}`);
});

test('guardrail: UI components never attach unconditional Content-Type headers to GET fetch calls', async () => {
  const files = await walkSourceFiles('src/components');
  const violations: string[] = [];
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    // Match any fetch( call whose options object mentions Content-Type.
    for (const m of text.matchAll(/\bfetch\s*\([\s\S]{0,400}?Content-Type[\s\S]{0,200}?\)/g)) {
      const snippet = m[0];
      const hasMutationMethod = /method\s*:\s*['"`](POST|PUT|PATCH|DELETE)['"`]/i.test(snippet);
      const hasBodyGuard = /body\s*!==\s*undefined|if\s*\([^)]*body/.test(snippet);
      if (!hasMutationMethod && !hasBodyGuard) {
        violations.push(`${toRel(f)}: ${snippet.slice(0, 120).replace(/\s+/g, ' ')}`);
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Unconditional Content-Type on GET fetch() in src/components/: ${violations.join(' | ')}. ` +
      'Only attach Content-Type when sending a request body (POST/PUT/PATCH).',
  );
});




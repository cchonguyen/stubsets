// More bulk paths on the real Supabase store with a production-sized catalog (tests/helpers/prodSeed.ts), each
// inside one Workers Free request (45 subrequests; tests/helpers/fakeSupabase.ts charges one per query).
import assert from 'node:assert/strict';
import test from 'node:test';
import { inWorkerBudget } from './helpers/fakeSupabase.ts';
import { prodSupabase, PROD } from './helpers/prodSeed.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { createSupabaseBrandStore } from '../src/server/brands/store.ts';
import { applyGenresCsv, previewGenresCsv } from '../src/server/events/genreCsvApply.ts';
import { planFormatFill, applyFormatFill, FORMAT_FILL_BATCH } from '../src/server/events/formatFill.ts';
import { planVenueFill, applyVenueFill } from '../src/server/canon/venueFill.ts';
import { previewArtistBrandCleanup, applyArtistBrandCleanup } from '../src/server/entities/artistBrandCleanup.ts';
import { previewHeadlinerFill, applyHeadlinerFill } from '../src/server/entities/headlinerFill.ts';
import { tourNightRenames, renameTourNights } from '../src/server/entities/tourNames.ts';
import { MANAGE_TOOLS, type ManageToolId } from '../src/services/manageNav.ts';

const NOW = new Date('2026-12-14T08:00:00Z');
const report = (what: string, run: { used: number; cpuMs: number }, rows: number, bytes: number) =>
  console.log(`${what}: ${run.used} subrequests, ${Math.round(run.cpuMs)} ms CPU, ${rows} rows read, ${Math.round(bytes / 1024)} KB`);

const genreRows = Array.from({ length: 2300 }, (_, i) => ({ line: i + 2, name: `Artist ${String(i).padStart(4, '0')}`, newGenres: 'house; techno' }));

test('genres CSV preview and apply of 2,300 rows fit one request each', async () => {
  for (const step of ['preview', 'apply'] as const) {
    const fake = prodSupabase({ rpc: { artist_genres_write: () => [], seen_act_names: () => [] } });
    const store = new SupabaseLineupStore(fake.db as any);
    const run = await inWorkerBudget<unknown>(() => (step === 'preview' ? previewGenresCsv(store, { rows: genreRows }) : applyGenresCsv(store, { rows: genreRows }, NOW)));
    report(`genres CSV ${step}`, run, fake.rowsRead.n, fake.bytesRead.n);
    assert.equal(run.error, undefined, String(run.error));
    assert.ok(run.used <= 41, `${run.used} subrequests`);
    assert.ok(fake.bytesRead.n <= 320_000, `${fake.bytesRead.n} bytes read`);
  }
});

test('Fill Formats preview and one apply batch fit one request each', async () => {
  const fake = prodSupabase();
  const store = new SupabaseLineupStore(fake.db as any);
  const plan = await inWorkerBudget(() => planFormatFill(store));
  report('Fill Formats preview', plan, fake.rowsRead.n, fake.bytesRead.n);
  assert.equal(plan.error, undefined, String(plan.error));
  assert.ok(plan.used <= 41);
  assert.ok(fake.bytesRead.n <= 175_000, `${fake.bytesRead.n} bytes read`);
  const beforeApplyBytes = fake.bytesRead.n;
  const ids = Array.from({ length: FORMAT_FILL_BATCH }, (_, i) => `ed-${String(i).padStart(4, '0')}`);
  const apply = await inWorkerBudget(() => applyFormatFill(store, { editionIds: ids }));
  const applyBytes = fake.bytesRead.n - beforeApplyBytes;
  report('Fill Formats apply', apply, fake.rowsRead.n, applyBytes);
  assert.equal(apply.error, undefined, String(apply.error));
  assert.ok(apply.used <= 8, `${apply.used} subrequests (headerOnly)`);
  assert.ok(applyBytes <= 48_000, `${applyBytes} bytes read`);
});

test('Fill locations preview and apply stay inside one request and say what is left', async () => {
  const fake = prodSupabase();
  for (const e of fake.tables.get('event_editions')!) { e.city = null; e.region = null; e.country = null; }
  const store = new SupabaseLineupStore(fake.db as any);
  const plan = await inWorkerBudget(() => planVenueFill(store));
  report('Fill locations preview', plan, fake.rowsRead.n, fake.bytesRead.n);
  assert.equal(plan.error, undefined, String(plan.error));
  assert.ok(plan.used <= 41);
  assert.ok(fake.bytesRead.n <= 175_000, `${fake.bytesRead.n} bytes read`);
  const beforeApplyBytes = fake.bytesRead.n;
  const ids = Array.from({ length: PROD.editions }, (_, i) => `ed-${String(i).padStart(4, '0')}`);
  const apply = await inWorkerBudget(() => applyVenueFill(store, { editionIds: ids }));
  const applyBytes = fake.bytesRead.n - beforeApplyBytes;
  report('Fill locations apply', apply, fake.rowsRead.n, applyBytes);
  assert.equal(apply.error, undefined, String(apply.error));
  assert.ok(apply.used <= 45);
  assert.ok(applyBytes <= 10_000, `${applyBytes} bytes read`);
  assert.ok(apply.value!.left > 0 || apply.value!.filled.length === ids.length);
});

test('Clean up artist brands preview and apply fit one request on production-sized catalog', async () => {
  const fake = prodSupabase({
    rpc: {
      list_canonical_series_summary: () =>
        (fake.tables.get('event_series') ?? []).map((s) => ({ ...s, edition_count: 1 })),
    },
  });
  // Seed two brands whose names match existing canonical artists, with linked tour series.
  const brandsTable = fake.tables.get('brands')!;
  brandsTable[0] = { ...brandsTable[0], name: 'Artist 0042', name_key: 'artist 0042', artist_keys: [] };
  brandsTable[1] = { ...brandsTable[1], name: 'Artist 0100', name_key: 'artist 0100', artist_keys: [] };
  const seriesTable = fake.tables.get('event_series')!;
  seriesTable[0] = { ...seriesTable[0], kind: 'tour', name: 'Artist 0042 World Tour', brand: 'Artist 0042', brand_id: brandsTable[0].id, artist_keys: [] };
  seriesTable[4] = { ...seriesTable[4], kind: 'tour', name: 'Artist 0100 Live Tour', brand: 'Artist 0100', brand_id: brandsTable[1].id, artist_keys: [] };

  const store = new SupabaseLineupStore(fake.db as any);
  const brandStore = createSupabaseBrandStore(fake.db as any);

  const preview = await inWorkerBudget(() => previewArtistBrandCleanup(store, brandStore));
  report('Artist brand cleanup preview', preview, fake.rowsRead.n, fake.bytesRead.n);
  assert.equal(preview.error, undefined, String(preview.error));
  assert.equal(preview.value!.groups.length, 2);
  assert.equal(preview.value!.groups.reduce((n, g) => n + g.seriesMoves.length, 0), 2);
  assert.ok(preview.used <= 6, `${preview.used} subrequests`);
  // Must use targeted store.getArtists(candidateKeys), NEVER scanning all 3,257 canonical_artists.
  assert.ok(fake.rowsRead.n <= 400, `expected <= 400 rows read (targeted artists), got ${fake.rowsRead.n}`);
  assert.ok(fake.bytesRead.n <= 80_000, `${fake.bytesRead.n} bytes read`);

  const beforeApplyRows = fake.rowsRead.n;
  const beforeApplyBytes = fake.bytesRead.n;
  const ids = preview.value!.groups.map((g) => g.brandId);
  const apply = await inWorkerBudget(() => applyArtistBrandCleanup(store, brandStore, ids));
  const applyRows = fake.rowsRead.n - beforeApplyRows;
  const applyBytes = fake.bytesRead.n - beforeApplyBytes;
  report('Artist brand cleanup apply', apply, applyRows, applyBytes);
  assert.equal(apply.error, undefined, String(apply.error));
  assert.equal(apply.value!.seriesUpdated, 2);
  assert.equal(apply.value!.brandsRemoved, 2);
  assert.deepEqual(apply.value!.remainingBrandIds, []);
  assert.ok(apply.used <= 25, `${apply.used} subrequests`);
  assert.ok(applyRows <= 400, `expected <= 400 rows read on apply, got ${applyRows}`);
  assert.ok(applyBytes <= 80_000, `${applyBytes} bytes read`);
});

test('Tour names preview and apply fit one request on production-sized catalog', async () => {
  const fake = prodSupabase({
    rpc: {
      list_canonical_series_summary: () =>
        (fake.tables.get('event_series') ?? []).map((s) => ({ ...s, edition_count: 1 })),
    },
  });
  // Give a handful of seeded tour editions auto-made names so renameTourNights executes real writes.
  for (const e of fake.tables.get('event_editions')!) {
    if (e.series_slug === 'fest-0000' || e.series_slug === 'fest-0004') {
      e.name = `Festival ${e.series_slug.slice(-4)} – ${e.venue}`;
    }
  }
  const store = new SupabaseLineupStore(fake.db as any);

  const plan = await inWorkerBudget(() => tourNightRenames(store));
  report('Tour names preview', plan, fake.rowsRead.n, fake.bytesRead.n);
  assert.equal(plan.error, undefined, String(plan.error));
  assert.ok(plan.value!.renames.length > 0, 'expected tour night renames on seeded tour editions');
  assert.ok(plan.used <= 5, `${plan.used} subrequests`);
  assert.ok(fake.bytesRead.n <= 180_000, `${fake.bytesRead.n} bytes read`);

  const beforeApplyBytes = fake.bytesRead.n;
  const apply = await inWorkerBudget(() => renameTourNights(store));
  const applyBytes = fake.bytesRead.n - beforeApplyBytes;
  report('Tour names apply', apply, fake.rowsRead.n, applyBytes);
  assert.equal(apply.error, undefined, String(apply.error));
  assert.ok(apply.value!.renamed.length > 0, 'expected at least one tour edition renamed in batch');
  assert.ok(apply.used <= 45, `${apply.used} subrequests`);
  assert.ok(applyBytes <= 220_000, `${applyBytes} bytes read`);
});

test('Fill Headliners preview and apply stay under Workers Free budget on production-sized catalog', async () => {
  const fake = prodSupabase({
    rpc: {
      edition_lineup_facts: (args: { p_ids?: string[] }) => {
        const want = new Set(args?.p_ids ?? []);
        const byEd = new Map<string, { act_count: number; has_clashfinder: boolean }>();
        for (const p of fake.tables.get('performances') ?? []) {
          if (!want.has(p.edition_id)) continue;
          const cur = byEd.get(p.edition_id) ?? { act_count: 0, has_clashfinder: false };
          cur.act_count += 1;
          if (Array.isArray(p.sources) && p.sources.some((s: any) => s?.sourceType === 'clashfinder')) cur.has_clashfinder = true;
          byEd.set(p.edition_id, cur);
        }
        return [...byEd.entries()].map(([edition_id, v]) => ({ edition_id, ...v }));
      },
    },
  });
  const standaloneRows = Array.from({ length: 15 }, (_, i) => ({
    id: `hf-ed-${i + 1}`,
    key: `hf-ed-${i + 1}/2025`,
    year: 2025,
    name: 'Martin Garrix',
    start_date: '2025-06-01',
    end_date: '2025-06-01',
    status: 'verified',
    has_lineup: true,
    updated_at: '2026-12-29T00:00:00.000Z',
    artist_keys: [],
  }));
  fake.seed('event_editions', standaloneRows);
  fake.seed(
    'performances',
    standaloneRows.map((r) => ({
      id: `hf-p-${r.id}`,
      edition_id: r.id,
      artist_key: 'martin garrix',
      name: 'Martin Garrix',
      days: [],
      stages: [],
      status: 'billed',
      billing: null,
      confidence: 1,
      sources: [],
    })),
  );
  const store = new SupabaseLineupStore(fake.db as any);

  const preview = await inWorkerBudget(() => previewHeadlinerFill(store));
  report('Fill Headliners preview', preview, fake.rowsRead.n, fake.bytesRead.n);
  assert.equal(preview.error, undefined, String(preview.error));
  assert.ok(preview.value!.clean.length > 0, 'expected clean headliner fill matches');
  assert.ok(preview.used <= 10, `${preview.used} subrequests`);
  assert.ok(fake.rowsRead.n <= 7500, `${fake.rowsRead.n} rows read`);
  assert.ok(fake.bytesRead.n <= 550_000, `${fake.bytesRead.n} bytes read`);

  const beforeApplyBytes = fake.bytesRead.n;
  const apply = await inWorkerBudget(() =>
    applyHeadlinerFill(
      store,
      preview.value!.clean.map((c) => ({ editionId: c.editionId, artistKeys: c.artistKeys })),
    ),
  );
  const applyBytes = fake.bytesRead.n - beforeApplyBytes;
  report('Fill Headliners apply', apply, fake.rowsRead.n, applyBytes);
  assert.equal(apply.error, undefined, String(apply.error));
  assert.ok(apply.value!.applied > 0, 'expected at least one edition updated');
  assert.ok(apply.used <= 45, `${apply.used} subrequests`);
  assert.ok(applyBytes <= 250_000, `${applyBytes} bytes read`);
});

test('guardrail: every MANAGE_TOOLS entry is accounted for in production-sized budget tests', () => {
  // Any NEW tool added to MANAGE_TOOLS in src/services/manageNav.ts MUST have a prodSupabase() +
  // inWorkerBudget() test in bulkBudgetReal.test.ts or importBudgetReal.test.ts (proving subrequest,
  // rowsRead, and bytesRead ceilings). Never add new tools to LEGACY_OR_NON_BULK_TOOLS.
  const BUDGET_TESTED_TOOLS = new Set<ManageToolId>([
    'artist-genres',
    'format-fill',
    'venue-fill',
    'import-festivals',
    'import-tour',
    'artist-brand-cleanup',
    'tour-names',
    'headliner-fill',
  ]);

  // Existing pre-guardrail or non-bulk/queue-only tools (one-way ratchet: only shrink this list).
  const LEGACY_OR_NON_BULK_TOOLS: Record<string, string> = {
    'genre-files': 'UI-only Genres tab file controls (no bulk server scan)',
    'portrait-backfill': 'Queues background portrait job (no inline bulk mutation)',
    'muse-refresh': 'Queues background AI reader refresh job',
    'artist-cleanup': 'Legacy pre-guardrail tool (migrate to prodSupabase() budget test when touched)',
    'same-artist': 'Legacy pre-guardrail tool (migrate to prodSupabase() budget test when touched)',
    'series-cleanup': 'Legacy pre-guardrail tool (migrate to prodSupabase() budget test when touched)',
    'edition-name-gaps': 'Legacy pre-guardrail tool (migrate to prodSupabase() budget test when touched)',
    'venue-merge': 'Legacy pre-guardrail tool (migrate to prodSupabase() budget test when touched)',
  };

  const uncovered = MANAGE_TOOLS
    .map((t) => t.id)
    .filter((id) => !BUDGET_TESTED_TOOLS.has(id) && !(id in LEGACY_OR_NON_BULK_TOOLS));

  assert.deepEqual(
    uncovered,
    [],
    `Unbudgeted Manage tool(s): ${uncovered.join(', ')}. ` +
      'Add a prodSupabase() + inWorkerBudget() test in tests/bulkBudgetReal.test.ts (asserting subrequests <= 45, rowsRead, and bytesRead) and register the tool in BUDGET_TESTED_TOOLS.',
  );
});

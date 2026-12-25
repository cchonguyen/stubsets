import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LineupStore } from '../src/server/lineup/store/types.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import { createMemoryBrandStore, type BrandStore } from '../src/server/brands/store.ts';
import { createMemoryFestivalImportStore } from '../src/server/festivals/store.ts';
import { commitFestivalsChunk, conflictKey, type FestivalDecisions } from '../src/server/festivals/commit.ts';
import { dryRunFestivals } from '../src/server/festivals/dryRun.ts';

const HEADER = 'tour_name,leg_name,headliner,date,end_date,venue,city,region,country,brand,organizer';
const csv = (...lines: string[]) => [HEADER, ...lines].join('\n');

// The memory brand store only knows series it was given; the real table is shared with the lineup store.
function brandStoreOver(): BrandStore & { links: Map<string, string | null> } {
  const inner = createMemoryBrandStore();
  const links = new Map<string, string | null>();
  return {
    ...inner,
    links,
    async listSeriesLinks() {
      return [...links].map(([slug, brandId]) => ({ slug, brandId }));
    },
    async moveSeries(slugs, brandId) {
      for (const s of slugs) links.set(s, brandId);
    },
  };
}

async function setup() {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'festivals-commit-')));
  const brands = brandStoreOver();
  let n = 0;
  const log = createMemoryFestivalImportStore({ newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` });
  let b = 0;
  const run = (text: string, lines: number[], opts: { batchId?: string | null; decisions?: FestivalDecisions } = {}) =>
    commitFestivalsChunk({
      store: store as unknown as LineupStore,
      brands,
      log,
      actor: 'owner:test',
      batchId: opts.batchId ?? null,
      filename: 'la.csv',
      csv: text,
      lines,
      decisions: opts.decisions ?? {},
      now: '2026-12-09T08:00:00.000Z',
      newId: () => `brand-${++b}`,
    });
  return { store, brands, log, run };
}

const NEW_FEST = csv('Nova Fest,,Artist One,2027-05-01,2027-05-02,Nova Park,Los Angeles,CA,US,Nova,Nova Events');

test('a new festival creates organizer, brand, series and a verified edition, all logged', async () => {
  const { store, brands, log, run } = await setup();
  const out = await run(NEW_FEST, [2]);
  assert.deepEqual(out.committedLines, [2]);
  assert.deepEqual(out.pendingLines, []);
  assert.equal(out.counts.organizationsCreated, 1);
  assert.equal(out.counts.brandsCreated, 1);
  assert.equal(out.counts.seriesCreated, 1);
  assert.equal(out.counts.editionsCreated, 1);

  const org = (await store.listEntities()).find((e) => e.kind === 'organization');
  assert.equal(org?.name, 'Nova Events');
  const brand = (await brands.listBrands())[0];
  assert.equal(brand.name, 'Nova');
  assert.deepEqual(brand.organizationIds, [org?.id]);
  const series = await store.getSeries('nova-fest');
  assert.equal(series?.kind, 'festival');
  assert.equal(series?.city, 'Los Angeles');
  assert.equal(brands.links.get('nova-fest'), brand.id);
  const ed = (await store.listEditionHeaders({ limit: 50 })).find((e) => e.seriesSlug === 'nova-fest');
  assert.equal(ed?.status, 'verified');
  assert.equal(ed?.startDate, '2027-05-01');

  const changes = await log.listChanges(out.batchId);
  const kinds = changes.map((c) => `${c.tableName}:${c.action}`).sort();
  assert.deepEqual(kinds, [
    'brands:created',
    'canonical_artists:created',
    'event_editions:created',
    'event_series:created',
    'organizations:created',
  ]);
  const edLog = changes.find((c) => c.tableName === 'event_editions');
  assert.ok(edLog?.editionChangeId, 'edition change id is logged');
  const changeIds = (await store.listEditionChanges(ed!.id)).map((c) => c.id);
  assert.ok(changeIds.includes(edLog!.editionChangeId!));
  assert.equal((await log.getBatch(out.batchId))?.summary.seriesCreated, 1);
});

test('re-running the same chunk adds nothing', async () => {
  const { store, brands, log, run } = await setup();
  const first = await run(NEW_FEST, [2]);
  const before = (await log.listChanges(first.batchId)).length;
  const again = await run(NEW_FEST, [2], { batchId: first.batchId });
  assert.equal(again.counts.organizationsCreated, 0);
  assert.equal(again.counts.brandsCreated, 0);
  assert.equal(again.counts.seriesCreated, 0);
  assert.equal(again.counts.editionsCreated, 0);
  assert.equal((await log.listChanges(first.batchId)).length, before);
  assert.equal((await brands.listBrands()).length, 1);
  assert.equal((await store.listEditionHeaders({ limit: 50 })).filter((e) => e.seriesSlug === 'nova-fest').length, 1);
});

test('two festivals naming one new brand share it across chunks', async () => {
  const { brands, run } = await setup();
  const text = csv(
    'Nova Fest,,Artist One,2027-05-01,,Nova Park,Los Angeles,CA,US,Nova,',
    'Nova Nights,,Artist Two,2027-08-01,,Nova Hall,Los Angeles,CA,US,Nova,',
  );
  const a = await run(text, [2]);
  await run(text, [3], { batchId: a.batchId });
  assert.equal((await brands.listBrands()).length, 1);
  const id = (await brands.listBrands())[0].id;
  assert.equal(brands.links.get('nova-fest'), id);
  assert.equal(brands.links.get('nova-nights'), id);
});

async function seedAlpha(store: FileLineupStore) {
  await store.upsertSeries({ slug: 'alpha-fest', name: 'Alpha Fest', kind: 'festival' });
  const ed: Edition = {
    id: 'alpha-2027',
    key: 'alpha-fest/2027',
    seriesSlug: 'alpha-fest',
    seriesName: 'Alpha Fest',
    seriesKind: 'festival',
    year: 2027,
    name: 'Alpha Fest 2027',
    startDate: '2027-04-10',
    venue: 'Old Park',
    city: 'Los Angeles',
    status: 'verified',
    performances: [],
    updatedAt: '2026-12-01T00:00:00.000Z',
  } as Edition;
  await store.upsertEdition(ed);
}

const ALPHA = csv('Alpha Fest,,Artist One,2027-04-10,2027-04-12,New Park,Los Angeles,CA,US,,');

test('blank series city is filled; an unticked venue conflict keeps the archive value', async () => {
  const { store, log, run } = await setup();
  await seedAlpha(store);
  const out = await run(ALPHA, [2]);
  assert.deepEqual(out.committedLines, [2]);
  assert.equal((await store.getSeries('alpha-fest'))?.city, 'Los Angeles');
  const ed = await store.getEdition('alpha-2027');
  assert.equal(ed?.venue, 'Old Park');
  assert.equal(ed?.endDate, '2027-04-12', 'blank end date filled');
  const fills = (await log.listChanges(out.batchId)).filter((c) => c.action === 'filled');
  assert.ok(fills.some((c) => c.tableName === 'event_series'));
  assert.ok(fills.some((c) => c.tableName === 'event_editions' && c.editionChangeId));
});

test('a ticked venue conflict takes the file value and is logged as ticked', async () => {
  const { store, log, run } = await setup();
  await seedAlpha(store);
  const brands = createMemoryBrandStore();
  const dry = await dryRunFestivals(store as unknown as LineupStore, brands, ALPHA, { skipVenueCheck: true });
  const conflict = dry.groups[0].conflicts.find((c) => 'field' in c && c.field === 'venue');
  assert.ok(conflict);
  const out = await run(ALPHA, [2], { decisions: { ticks: [conflictKey(conflict!)] } });
  assert.equal(out.counts.ticks, 1);
  assert.equal((await store.getEdition('alpha-2027'))?.venue, 'New Park');
  const ticked = (await log.listChanges(out.batchId)).find((c) => c.action === 'ticked');
  assert.equal(ticked?.tableName, 'event_editions');
  assert.deepEqual(ticked?.oldValue, { venue: 'Old Park' });
  assert.ok(ticked?.editionChangeId);
});

test('a new series never replaces another series of the same slug', async () => {
  const { store, run } = await setup();
  await store.upsertSeries({ slug: 'nova-fest', name: 'Nova Fest', kind: 'tour' });
  const out = await run(NEW_FEST, [2]);
  assert.equal((await store.getSeries('nova-fest'))?.kind, 'tour');
  assert.equal((await store.getSeries('nova-fest-los-angeles'))?.kind, 'festival');
  assert.equal(out.counts.seriesCreated, 1);
});

test('more than 10 rows, no rows and an unknown or undone batch are refused', async () => {
  const { log, run } = await setup();
  await assert.rejects(() => run(NEW_FEST, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), /at most 10/);
  await assert.rejects(() => run(NEW_FEST, []), /Name the rows/);
  await assert.rejects(() => run(NEW_FEST, [2], { batchId: 'missing' }), /not found/);
  const b = await log.createBatch({ actor: 'owner:test', filename: null, rowCount: 1 });
  await log.markBatchUndone(b.id, '2026-12-09T09:00:00Z');
  await assert.rejects(() => run(NEW_FEST, [2], { batchId: b.id }), /undone/);
});

// Charlie's save failed with brands_organization_id_fkey: the import made the organizer in the owner's own records,
// while a brand must point at the shared one. Organizers are read and made in the shared store and mirrored back.
async function splitSetup() {
  const own = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'festivals-own-')));
  const shared = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'festivals-shared-')));
  const brands = brandStoreOver();
  const log = createMemoryFestivalImportStore({ newId: () => '00000000-0000-4000-8000-000000000001' });
  const run = (text: string) =>
    commitFestivalsChunk({
      store: own as unknown as LineupStore,
      organizations: shared as unknown as LineupStore,
      brands,
      log,
      actor: 'owner:test',
      batchId: null,
      filename: 'la.csv',
      csv: text,
      lines: [2],
      decisions: {},
      now: '2026-12-09T08:00:00.000Z',
      newId: () => 'brand-1',
    });
  return { own, shared, brands, run };
}

test('a new organizer is made in the shared organizations store without mirroring into personal entities', async () => {
  const { own, shared, brands, run } = await splitSetup();
  const out = await run(NEW_FEST);
  assert.equal(out.counts.organizationsCreated, 1);
  const sharedOrg = (await shared.listEntities({ kind: 'organization' })).find((e) => e.kind === 'organization');
  const ownOrg = (await own.listEntities({ kind: 'organization' })).find((e) => e.kind === 'organization');
  assert.equal(sharedOrg?.name, 'Nova Events');
  assert.equal(ownOrg, undefined);
  assert.deepEqual((await brands.listBrands())[0].organizationIds, [sharedOrg?.id]);
});

test('an existing shared organizer is reused by name without creating a duplicate', async () => {
  const { shared, brands, run } = await splitSetup();
  const at = '2026-12-09T07:00:00.000Z';
  await shared.addEntities([{ id: '11111111-1111-4111-8111-111111111111', kind: 'organization', name: 'Nova Events', nameNormalized: 'nova events', attrs: {}, createdAt: at, updatedAt: at }]);
  await run(NEW_FEST);
  const sharedOrgs = (await shared.listEntities({ kind: 'organization' })).filter((e) => e.kind === 'organization');
  assert.equal(sharedOrgs.length, 1);
  assert.equal(sharedOrgs[0].id, '11111111-1111-4111-8111-111111111111');
  assert.deepEqual((await brands.listBrands())[0].organizationIds, ['11111111-1111-4111-8111-111111111111']);
});

// Charlie's save stopped with "Too many subrequests": making an organizer read every record and event first.
test('one saved row with a new organizer stays well inside the request budget', async () => {
  const fs = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'festivals-count-')));
  const calls: string[] = [];
  const counted = new Proxy(fs, {
    get(t, p, r) {
      const v = Reflect.get(t, p, r);
      return typeof v === 'function' ? (...a: unknown[]) => { calls.push(String(p)); return (v as (...x: unknown[]) => unknown).apply(t, a); } : v;
    },
  }) as unknown as LineupStore;
  const out = await commitFestivalsChunk({
    store: counted,
    brands: brandStoreOver(),
    log: createMemoryFestivalImportStore({ newId: () => '00000000-0000-4000-8000-000000000009' }),
    actor: 'owner:test',
    batchId: null,
    filename: 'la.csv',
    csv: NEW_FEST,
    lines: [2],
    decisions: {},
    now: '2026-12-09T08:00:00.000Z',
    newId: () => 'brand-1',
  });
  assert.equal(out.counts.organizationsCreated, 1);
  assert.ok(!calls.includes('listEvents'), 'no read of every event');
  assert.ok(calls.length <= 25, `${calls.length} store calls`);
  const orgs = await fs.listEntities({ kind: 'organization' });
  assert.ok(orgs.some((o) => o.name === 'Nova Events'));
});

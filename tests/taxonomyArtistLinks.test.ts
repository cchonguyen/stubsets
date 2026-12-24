import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  brandCounts,
  planArtists,
  planMerge,
  type BrandRow,
} from '../src/server/brands/plan';
import {
  createMemoryBrandStore,
  mergeBrands,
  setBrandArtists,
  undoBrandChange,
} from '../src/server/brands/store';
import { FileLineupStore } from '../src/server/lineup/store/fileStore';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore';
import { persistentTtlFor } from '../src/services/clientCache';
import { fakeSupabase } from './helpers/fakeSupabase';

test('planArtists normalizes, deduplicates, and preserves order; setBrandArtists + undo round-trip', async () => {
  const brand: BrandRow = { id: 'b1', name: 'Niteharts', aliases: [], organizationIds: [] };
  const change = planArtists(brand, [' ISOxo ', 'Knock2', 'isoxo'], '2026-12-24T00:00:00Z');
  assert.equal(change.operation, 'artists');
  assert.deepEqual(change.after.artistKeys, ['isoxo', 'knock2']);

  const store = createMemoryBrandStore([brand]);
  const deps = { store, newId: () => 'h1', at: () => '2026-12-24T00:00:00Z' };
  const entry = await setBrandArtists(deps, 'b1', ['ISOxo', 'Knock2']);
  assert.deepEqual((await store.getBrand('b1'))?.artistKeys, ['isoxo', 'knock2']);
  assert.deepEqual((await store.listBrandsByArtistKey!('isoxo')).map((b) => b.id), ['b1']);

  const counts = brandCounts(await store.listBrands(), [], []);
  assert.deepEqual(counts[0].artistKeys, ['isoxo', 'knock2']);

  await undoBrandChange(deps, entry.id);
  assert.deepEqual((await store.getBrand('b1'))?.artistKeys, []);
});

test('planMerge unions artistKeys from source and target without duplicates', async () => {
  const source: BrandRow = { id: 'b1', name: 'Ophelia', aliases: [], organizationIds: [], artistKeys: ['seven lions', 'jason ross'] };
  const target: BrandRow = { id: 'b2', name: 'Ophelia Records', aliases: [], organizationIds: [], artistKeys: ['seven lions'] };
  const plan = planMerge(source, target, [], '2026-12-24T00:00:00Z');
  assert.deepEqual(plan.after.artistKeys, ['seven lions', 'jason ross']);

  const store = createMemoryBrandStore([source, target]);
  const deps = { store, newId: () => 'h-merge', at: () => '2026-12-24T00:00:00Z' };
  const entry = await mergeBrands(deps, 'b1', 'b2');
  assert.deepEqual((await store.getBrand('b2'))?.artistKeys, ['seven lions', 'jason ross']);

  await undoBrandChange(deps, entry.id);
  assert.deepEqual((await store.getBrand('b2'))?.artistKeys, ['seven lions']);
  assert.deepEqual((await store.getBrand('b1'))?.artistKeys, ['seven lions', 'jason ross']);
});

test('FileLineupStore persists series.artistKeys, queries by artistKey, enriches editions, and cascades key replacements', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stubsets-tax-'));
  try {
    const store = new FileLineupStore(path.join(dir, 'store.json'));
    await store.upsertSeries({
      slug: 'shelter-live-tour',
      name: 'Shelter Live Tour',
      kind: 'tour',
      qualifier: 'Shelter Live Tour',
      artistKeys: ['porter robinson', 'madeon'],
    });
    await store.upsertEdition({
      id: 'ed1',
      key: 'shelter-live-tour/2016',
      seriesSlug: 'shelter-live-tour',
      year: 2016,
      name: 'Shelter Live Tour – Los Angeles',
      status: 'verified',
      performances: [],
      updatedAt: '2026-12-24T00:00:00Z',
    });

    const found = await store.listSeriesByArtistKey('Porter Robinson');
    assert.deepEqual(found.map((s) => s.slug), ['shelter-live-tour']);

    const [header] = await store.getEditionHeaders(['ed1']);
    assert.deepEqual(header?.seriesArtistKeys, ['porter robinson', 'madeon']);
    assert.equal(header?.seriesQualifier, 'Shelter Live Tour');

    await store.replaceTaxonomyArtistKey('madeon', 'hugo leclercq');
    const updated = await store.getSeries('shelter-live-tour');
    assert.deepEqual(updated?.artistKeys, ['porter robinson', 'hugo leclercq']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SupabaseLineupStore listSeriesByArtistKey and replaceTaxonomyArtistKey use indexed contains queries', async () => {
  const fake = fakeSupabase();
  fake.seed('event_series', [
    { slug: 'ctrl-escape', name: 'CTRL ESCAPE', kind: 'tour', artist_keys: ['john summit'] },
    { slug: 'edc-las-vegas', name: 'EDC Las Vegas', kind: 'festival', artist_keys: [] },
  ]);
  fake.seed('brands', [
    { id: 'b1', name: 'Experts Only', artist_keys: ['john summit'] },
  ]);
  const store = new SupabaseLineupStore(fake.db);

  const tours = await store.listSeriesByArtistKey('John Summit');
  assert.deepEqual(tours.map((s) => s.slug), ['ctrl-escape']);

  await store.replaceTaxonomyArtistKey('john summit', 'johnny summit');
  assert.deepEqual(fake.tables.get('event_series')?.[0].artist_keys, ['johnny summit']);
  assert.deepEqual(fake.tables.get('brands')?.[0].artist_keys, ['johnny summit']);
});

test('listCanonicalArtistNames returns slim key+name pairs and /api/canon/artists/suggest is persistently cached', async () => {
  const fake = fakeSupabase();
  fake.seed('canonical_artists', [
    { key: 'seven lions', name: 'Seven Lions', mbid: 'mb-1' },
    { key: 'isoxo', name: 'ISOxo', mbid: 'mb-2' },
  ]);
  const store = new SupabaseLineupStore(fake.db);
  const rows = await store.listCanonicalArtistNames();
  assert.deepEqual(rows, [
    { key: 'isoxo', name: 'ISOxo' },
    { key: 'seven lions', name: 'Seven Lions' },
  ]);
  assert.equal(persistentTtlFor('/api/canon/artists/suggest'), 30 * 60_000);
});

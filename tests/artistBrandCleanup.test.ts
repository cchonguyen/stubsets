import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  applyArtistBrandCleanup,
  planArtistBrandCleanup,
  previewArtistBrandCleanup,
} from '../src/server/entities/artistBrandCleanup';
import { createMemoryBrandStore, createSupabaseBrandStore } from '../src/server/brands/store';
import { FileLineupStore } from '../src/server/lineup/store/fileStore';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore';
import { makeBudget, runWithBudget } from '../src/server/lineup/budget';
import { fakeSupabase } from './helpers/fakeSupabase';
import type { BrandRow } from '../src/server/brands/plan';
import type { SeriesRecord } from '../src/server/lineup/types';

test('planArtistBrandCleanup converts artist-named tour brands, keeps brands with festivals/organizers, and skips non-artist brands', () => {
  const brands: BrandRow[] = [
    { id: 'b-mg', name: 'Martin Garrix', aliases: [], organizationIds: [] },
    { id: 'b-zedd', name: 'Zedd', aliases: [], organizationIds: ['org-1'] },
    { id: 'b-ophelia', name: 'Ophelia Records', aliases: [], organizationIds: [], artistKeys: ['seven lions'] },
  ];
  const series: SeriesRecord[] = [
    { slug: 'mg-americas', name: 'Martin Garrix: Martin Garrix Americas Tour', kind: 'tour', brand: 'Martin Garrix', brandId: 'b-mg', qualifier: 'Martin Garrix Americas Tour' },
    { slug: 'zedd-vegas', name: 'Zedd: Vegas Residency', kind: 'tour', brand: 'Zedd', brandId: 'b-zedd', qualifier: 'Vegas Residency' },
    { slug: 'zedd-park', name: 'Zedd in the Park', kind: 'festival', brand: 'Zedd', brandId: 'b-zedd' },
    { slug: 'ophelia-popup', name: 'Ophelia Records Pop-Up', kind: 'tour', brand: 'Ophelia Records', brandId: 'b-ophelia' },
  ];
  const artists = [
    { key: 'martin garrix', name: 'Martin Garrix' },
    { key: 'zedd', name: 'Zedd' },
    { key: 'seven lions', name: 'Seven Lions' },
  ];

  const preview = planArtistBrandCleanup({ brands, series, artists });
  assert.equal(preview.groups.length, 2);

  const mg = preview.groups.find((g) => g.brandId === 'b-mg')!;
  assert.equal(mg.removeBrand, true);
  assert.equal(mg.seriesMoves.length, 1);
  assert.equal(mg.seriesMoves[0].toName, 'Martin Garrix: Americas Tour');
  assert.equal(mg.seriesMoves[0].toQualifier, 'Americas Tour');
  assert.deepEqual(mg.seriesMoves[0].toArtistKeys, ['martin garrix']);

  const zedd = preview.groups.find((g) => g.brandId === 'b-zedd')!;
  assert.equal(zedd.removeBrand, false);
  assert.match(zedd.keptReason ?? '', /non-tour series remain/);
  assert.equal(zedd.seriesMoves.length, 1);
  assert.deepEqual(zedd.seriesMoves[0].toArtistKeys, ['zedd']);
});

test('applyArtistBrandCleanup moves approved tour series to artistKeys and deletes only empty artist brands', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stubsets-abc-'));
  try {
    const store = new FileLineupStore(path.join(dir, 'store.json'));
    await store.upsertArtist({ key: 'martin garrix', name: 'Martin Garrix' });
    await store.upsertSeries({
      slug: 'mg-americas',
      name: 'Martin Garrix: Martin Garrix Americas Tour',
      kind: 'tour',
      brand: 'Martin Garrix',
      brandId: 'b-mg',
      qualifier: 'Martin Garrix Americas Tour',
    });
    const brandStore = createMemoryBrandStore([
      { id: 'b-mg', name: 'Martin Garrix', aliases: [], organizationIds: [] },
    ]);

    const res = await applyArtistBrandCleanup(store, brandStore, ['b-mg']);
    assert.equal(res.seriesUpdated, 1);
    assert.equal(res.brandsRemoved, 1);
    assert.deepEqual(res.remainingBrandIds, []);

    const updated = await store.getSeries('mg-americas');
    assert.equal(updated?.brand, undefined);
    assert.equal(updated?.name, 'Martin Garrix: Americas Tour');
    assert.equal(updated?.qualifier, 'Americas Tour');
    assert.deepEqual(updated?.artistKeys, ['martin garrix']);
    assert.equal(await brandStore.getBrand('b-mg'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('previewArtistBrandCleanup uses targeted getArtists lookup and stays well within Workers Free subrequest & egress budgets', async () => {
  const fake = fakeSupabase({
    rpc: {
      list_canonical_series_summary: () => [
        { slug: 'mg-americas', name: 'Martin Garrix: Americas Tour', kind: 'tour', brand: 'Martin Garrix', edition_count: 4 },
      ],
    },
  });
  fake.seed('brands', [
    { id: 'b-mg', name: 'Martin Garrix', aliases: [], organization_ids: [], artist_keys: [] },
    { id: 'b-edc', name: 'EDC', aliases: [], organization_ids: [], artist_keys: [] },
  ]);
  fake.seed('event_series', [
    { slug: 'mg-americas', name: 'Martin Garrix: Americas Tour', kind: 'tour', brand: 'Martin Garrix', brand_id: 'b-mg', qualifier: 'Americas Tour', artist_keys: [] },
  ]);
  // Seed 3,000 unrelated artists plus 1 matching artist to verify we do NOT scan the full artists table.
  const artists = Array.from({ length: 3000 }, (_, i) => ({ key: `artist ${i}`, name: `Artist ${i}` }));
  artists.push({ key: 'martin garrix', name: 'Martin Garrix' });
  fake.seed('canonical_artists', artists);

  const store = new SupabaseLineupStore(fake.db);
  const brandStore = createSupabaseBrandStore(fake.db);
  const budget = makeBudget();
  const preview = await runWithBudget(budget, () => previewArtistBrandCleanup(store, brandStore));

  assert.equal(preview.groups.length, 1);
  assert.equal(preview.groups[0].brandId, 'b-mg');
  assert.ok(budget.used <= 6, `expected <= 6 subrequests, got ${budget.used}`);
  assert.ok(fake.rowsRead.n <= 20, `expected targeted read (<= 20 rows), got ${fake.rowsRead.n}`);
});

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';

test('FileLineupStore: updateVenueFormat and getVenueFormatMap persist and clear defaultFormat and setting', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'venue-format-store-'));
  try {
    const store = new FileLineupStore(dir);
    const v1 = await store.upsertVenue({ name: 'Red Rocks Amphitheatre', city: 'Morrison', region: 'CO', country: 'United States' });
    const v2 = await store.upsertVenue({ name: 'Sound Nightclub', city: 'Los Angeles', region: 'CA', country: 'United States' });

    assert.equal((await store.getVenueFormatMap([v1.id, v2.id])).size, 0);

    const updated1 = await store.updateVenueFormat(v1.id, { defaultFormat: 'amphitheatre', setting: 'outdoor' });
    assert.equal(updated1?.defaultFormat, 'amphitheatre');
    assert.equal(updated1?.setting, 'outdoor');

    const updated2 = await store.updateVenueFormat(v2.id, { setting: 'indoor' });
    assert.equal(updated2?.defaultFormat, undefined);
    assert.equal(updated2?.setting, 'indoor');

    const map = await store.getVenueFormatMap([v1.id, v2.id, 'missing']);
    assert.equal(map.size, 2);
    assert.deepEqual(map.get(v1.id), { id: v1.id, defaultFormat: 'amphitheatre', setting: 'outdoor' });
    assert.deepEqual(map.get(v2.id), { id: v2.id, setting: 'indoor' });

    const cleared = await store.updateVenueFormat(v1.id, { defaultFormat: null });
    assert.equal(cleared?.defaultFormat, undefined);
    assert.equal(cleared?.setting, 'outdoor');

    assert.equal(await store.updateVenueFormat('no-such-venue', { setting: 'outdoor' }), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('SupabaseLineupStore: getVenueFormatMap selects slim columns and gracefully handles pre-migration missing columns', async () => {
  const calls: Array<{ table: string; select?: string }> = [];
  const fakeDb = (mode: 'ok' | 'pre-migration') => ({
    from(table: string) {
      const q: any = {
        select(cols: string) {
          calls.push({ table, select: cols });
          return q;
        },
        in() {
          if (mode === 'pre-migration') {
            return Promise.resolve({ data: null, error: { message: 'column canonical_venues.default_format does not exist' } });
          }
          return Promise.resolve({
            data: [
              { id: 'v1', default_format: 'club_night', setting: 'indoor' },
              { id: 'v2', default_format: null, setting: null },
            ],
            error: null,
          });
        },
      };
      return q;
    },
  });

  const storeOk = new SupabaseLineupStore(fakeDb('ok') as any);
  const map = await storeOk.getVenueFormatMap(['v1', 'v2', 'v1']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].select, 'id, default_format, setting');
  assert.equal(map.size, 1);
  assert.deepEqual(map.get('v1'), { id: 'v1', defaultFormat: 'club_night', setting: 'indoor' });

  const storePre = new SupabaseLineupStore(fakeDb('pre-migration') as any);
  const preMap = await storePre.getVenueFormatMap(['v1']);
  assert.equal(preMap.size, 0);
});

test('FileLineupStore: listEditionsByVenueIds returns slim edition summaries sorted newest first', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'venue-editions-'));
  try {
    const store = new FileLineupStore(dir);
    const v1 = await store.upsertVenue({ name: 'The Gorge Amphitheatre', city: 'George', region: 'WA', country: 'United States' });
    await store.upsertEdition({ id: 'ed-1', key: 'show-1/2022', year: 2022, name: 'Show 2022', startDate: '2022-07-01', venueId: v1.id, status: 'verified', performances: [], updatedAt: '2022-07-02T00:00:00Z' });
    await store.upsertEdition({ id: 'ed-2', key: 'show-2/2026', year: 2026, name: 'Show 2026', startDate: '2026-09-11', venueId: v1.id, status: 'verified', performances: [], updatedAt: '2026-01-02T00:00:00Z' });
    await store.upsertEdition({ id: 'ed-other', key: 'other/2025', year: 2025, name: 'Other', startDate: '2025-05-01', venueId: 'venue:other', status: 'verified', performances: [], updatedAt: '2025-05-02T00:00:00Z' });

    const rows = await store.listEditionsByVenueIds([v1.id]);
    assert.deepEqual(rows.map((r) => [r.id, r.name, r.year]), [
      ['ed-2', 'Show 2026', 2026],
      ['ed-1', 'Show 2022', 2022],
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('FileLineupStore: listEditionsByPlace, listEditionsByArtistKey, and listEditionsBySeriesSlugs filter and sort newest first', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'entity-editions-'));
  try {
    const store = new FileLineupStore(dir);
    await store.upsertEdition({
      id: 'ed-tor-1',
      key: 'veld/2024',
      seriesSlug: 'veld',
      year: 2024,
      name: 'Veld 2024',
      startDate: '2024-08-02',
      venue: 'Downsview Park',
      city: 'Toronto',
      region: 'ON',
      country: 'Canada',
      status: 'verified',
      performances: [{ artistKey: 'illenium', name: 'ILLENIUM', status: 'performed', days: [], stages: [], confidence: 1, sources: [] }],
      updatedAt: '2024-08-03T00:00:00Z',
    });
    await store.upsertEdition({
      id: 'ed-tor-2',
      key: 'veld/2025',
      seriesSlug: 'veld',
      year: 2025,
      name: 'Veld 2025',
      startDate: '2025-08-01',
      venue: 'Downsview Park',
      city: 'Toronto',
      region: 'Ontario',
      country: 'CA',
      status: 'verified',
      performances: [{ artistKey: 'illenium', name: 'ILLENIUM', status: 'cancelled', days: [], stages: [], confidence: 1, sources: [] }],
      updatedAt: '2025-08-02T00:00:00Z',
    });
    await store.upsertEdition({
      id: 'ed-tor-oh',
      key: 'ohio-show/2025',
      year: 2025,
      name: 'Ohio Show',
      startDate: '2025-06-01',
      city: 'Toronto',
      region: 'OH',
      country: 'United States',
      status: 'verified',
      performances: [],
      updatedAt: '2025-06-02T00:00:00Z',
    });

    const byPlace = await store.listEditionsByPlace({ city: 'Toronto', region: 'ON', country: 'Canada' });
    assert.deepEqual(byPlace.map((e) => e.id), ['ed-tor-2', 'ed-tor-1']);

    const byArtist = await store.listEditionsByArtistKey('illenium');
    assert.deepEqual(byArtist.map((e) => e.id), ['ed-tor-1']);

    const bySeries = await store.listEditionsBySeriesSlugs(['veld']);
    assert.deepEqual(bySeries.map((e) => e.id), ['ed-tor-2', 'ed-tor-1']);

    const placeSummaries = await store.listCatalogPlaceSummaries();
    assert.deepEqual(
      placeSummaries.map((p) => [p.key, p.editionCount]).sort(),
      [
        ['toronto oh united states', 1],
        ['toronto on canada', 2],
      ],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

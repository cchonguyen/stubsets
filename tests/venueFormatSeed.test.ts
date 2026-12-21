import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { applyVenueFormatSeed, planVenueFormatSeed } from '../src/server/canon/venueFormatSeed.ts';

test('planVenueFormatSeed and applyVenueFormatSeed seed canonical venues from Manage labels and clean up standalone Outdoor links', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'venue-format-seed-'));
  try {
    const store = new FileLineupStore(dir);
    const vClub = await store.upsertVenue({ name: 'Sound Nightclub', city: 'Los Angeles', region: 'CA', country: 'United States' });
    const vPark = await store.upsertVenue({ name: 'Grant Park', city: 'Chicago', region: 'IL', country: 'United States' });
    const vAlready = await store.upsertVenue({ name: 'Red Rocks', city: 'Morrison', region: 'CO', country: 'United States' });
    await store.updateVenueFormat(vAlready.id, { defaultFormat: 'amphitheatre', setting: 'outdoor' });

    const now = '2026-01-01T00:00:00Z';
    const eClub = { id: 'e-club', kind: 'venue' as const, name: 'Sound Nightclub', nameNormalized: 'sound nightclub', attrs: {}, createdAt: now, updatedAt: now };
    const ePark = { id: 'e-park', kind: 'venue' as const, name: 'Grant Park', nameNormalized: 'grant park', attrs: {}, createdAt: now, updatedAt: now };
    const eRed = { id: 'e-red', kind: 'venue' as const, name: 'Red Rocks', nameNormalized: 'red rocks', attrs: {}, createdAt: now, updatedAt: now };
    const lNightclub = { id: 'l-nc', kind: 'label' as const, name: 'Nightclub', nameNormalized: 'nightclub', attrs: { group: 'Indoor' }, createdAt: now, updatedAt: now };
    const lPark = { id: 'l-park', kind: 'label' as const, name: 'Park', nameNormalized: 'park', attrs: { group: 'Outdoor' }, createdAt: now, updatedAt: now };
    const lOutdoor = { id: 'l-out', kind: 'label' as const, name: 'Outdoor', nameNormalized: 'outdoor', attrs: {}, createdAt: now, updatedAt: now };
    await store.addEntities([eClub, ePark, eRed, lNightclub, lPark, lOutdoor]);

    await store.addEntityLinks([
      { fromId: eClub.id, toId: lNightclub.id, role: 'has_label', createdAt: now },
      { fromId: ePark.id, toId: lPark.id, role: 'has_label', createdAt: now },
      { fromId: ePark.id, toId: lOutdoor.id, role: 'has_label', createdAt: now },
      { fromId: eRed.id, toId: lOutdoor.id, role: 'has_label', createdAt: now },
    ]);

    const plan = await planVenueFormatSeed(store);
    assert.equal(plan.standaloneSettingLinks, 2);
    assert.deepEqual(
      plan.rows.map((r) => [r.venueName, r.defaultFormat, r.setting]),
      [
        ['Grant Park', undefined, 'outdoor'],
        ['Sound Nightclub', 'club_night', 'indoor'],
      ],
    );

    const res = await applyVenueFormatSeed(store, { cleanupStandaloneSettingLabels: true });
    assert.deepEqual(res, { updated: 2, skipped: 0, cleanedLinks: 2 });

    const map = await store.getVenueFormatMap([vClub.id, vPark.id, vAlready.id]);
    assert.deepEqual(map.get(vClub.id), { id: vClub.id, defaultFormat: 'club_night', setting: 'indoor' });
    assert.deepEqual(map.get(vPark.id), { id: vPark.id, setting: 'outdoor' });
    assert.deepEqual(map.get(vAlready.id), { id: vAlready.id, defaultFormat: 'amphitheatre', setting: 'outdoor' });

    const remainingLinks = await store.listEntityLinks();
    assert.deepEqual(
      remainingLinks.map((l) => [l.fromId, l.toId]),
      [
        [eClub.id, lNightclub.id],
        [ePark.id, lPark.id],
      ],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

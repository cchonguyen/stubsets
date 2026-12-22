import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { applyPlaceCleanup, applyPlaceMerge, planPlaceCleanup } from '../src/server/canon/placeCleanup.ts';

test('placeCleanup normalizes ISO codes/redundant regions and fills unanimous partial places without guessing ambiguous cities', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'place-cleanup-'));
  try {
    const store = new FileLineupStore(dir);
    await store.upsertEdition({
      id: 'ed-rotterdam',
      key: 'rot/2025',
      year: 2025,
      name: 'Rotterdam Show',
      city: 'Rotterdam',
      region: 'South Holland',
      country: 'NL',
      status: 'verified',
      performances: [],
      updatedAt: '2025-01-01T00:00:00Z',
    });
    await store.upsertEdition({
      id: 'ed-bangkok',
      key: 'bkk/2025',
      year: 2025,
      name: 'Bangkok Show',
      city: 'Bangkok',
      region: 'Bangkok',
      country: 'Thailand',
      status: 'verified',
      performances: [],
      updatedAt: '2025-01-01T00:00:00Z',
    });
    await store.upsertEdition({
      id: 'ed-portland-full',
      key: 'pdx-full/2025',
      year: 2025,
      name: 'PDX Full',
      city: 'Portland',
      region: 'OR',
      country: 'United States',
      status: 'verified',
      performances: [],
      updatedAt: '2025-01-01T00:00:00Z',
    });
    await store.upsertEdition({
      id: 'ed-portland-partial',
      key: 'pdx-part/2025',
      year: 2025,
      name: 'PDX Partial',
      city: 'Portland',
      status: 'verified',
      performances: [],
      updatedAt: '2025-01-01T00:00:00Z',
    });
    // Ambiguous city (two different regions) must NOT be auto-filled.
    await store.upsertEdition({
      id: 'ed-tor-on',
      key: 'tor-on/2025',
      year: 2025,
      name: 'Toronto ON',
      city: 'Toronto',
      region: 'ON',
      country: 'Canada',
      status: 'verified',
      performances: [],
      updatedAt: '2025-01-01T00:00:00Z',
    });
    await store.upsertEdition({
      id: 'ed-tor-oh',
      key: 'tor-oh/2025',
      year: 2025,
      name: 'Toronto OH',
      city: 'Toronto',
      region: 'OH',
      country: 'United States',
      status: 'verified',
      performances: [],
      updatedAt: '2025-01-01T00:00:00Z',
    });
    await store.upsertEdition({
      id: 'ed-tor-bare',
      key: 'tor-bare/2025',
      year: 2025,
      name: 'Toronto Bare',
      city: 'Toronto',
      status: 'verified',
      performances: [],
      updatedAt: '2025-01-01T00:00:00Z',
    });

    const plan = await planPlaceCleanup(store);
    const byId = new Map(plan.changes.map((c) => [c.editionId, c]));
    assert.deepEqual(byId.get('ed-rotterdam')?.to, { city: 'Rotterdam', region: 'South Holland', country: 'Netherlands' });
    assert.deepEqual(byId.get('ed-bangkok')?.to, { city: 'Bangkok', country: 'Thailand' });
    assert.deepEqual(byId.get('ed-portland-partial')?.to, { city: 'Portland', region: 'OR', country: 'United States' });
    assert.equal(byId.get('ed-portland-partial')?.reason, 'fill');
    assert.equal(byId.has('ed-tor-bare'), false);

    const applied = await applyPlaceCleanup(store);
    assert.equal(applied.updated, 3);
    assert.equal(applied.remaining, 0);

    const pdx = await store.getEdition('ed-portland-partial');
    assert.equal(pdx?.region, 'OR');
    assert.equal(pdx?.country, 'United States');
    const bkk = await store.getEdition('ed-bangkok');
    assert.equal(bkk?.region, undefined);

    const changes = await store.listEditionChanges('ed-portland-partial');
    assert.equal(changes.length, 1);

    // Manual merge moves editions and logs change.
    const merged = await applyPlaceMerge(
      store,
      { city: 'Toronto', region: 'OH', country: 'United States' },
      { city: 'Toronto', region: 'Ontario', country: 'CA' },
    );
    assert.equal(merged.updated, 1);
    const moved = await store.getEdition('ed-tor-oh');
    assert.equal(moved?.region, 'ON');
    assert.equal(moved?.country, 'Canada');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

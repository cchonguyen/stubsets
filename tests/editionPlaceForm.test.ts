import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { writeEdition } from '../src/server/canon/editions.ts';
import { tidyPlace } from '../src/server/events/regions.ts';
import type { Edition } from '../src/server/lineup/types.ts';

const base = (over: Partial<Edition> = {}): Edition => ({
  id: 'ed-1',
  key: 'night/2025',
  year: 2025,
  name: 'Night 2025',
  startDate: '2025-03-01',
  venue: 'Kia Forum',
  status: 'verified',
  performances: [],
  updatedAt: '2025-03-02T00:00:00Z',
  ...over,
});

test('tidyPlace writes one country form and splits "City, ST"', () => {
  assert.deepEqual(tidyPlace({ city: 'Inglewood, CA' }), { city: 'Inglewood', region: 'CA', country: 'United States' });
  assert.deepEqual(tidyPlace({ city: 'Austin', country: 'USA' }), { city: 'Austin', country: 'United States' });
  assert.deepEqual(tidyPlace({ city: 'Toronto, ON', country: 'CA' }), { city: 'Toronto', region: 'ON', country: 'Canada' });
  assert.deepEqual(tidyPlace({ city: 'London', country: 'UK' }), { city: 'London', country: 'United Kingdom' });
  // Anything else stays as typed, and a city part that is not a state code stays in the city.
  const boom = { city: 'Boom', country: 'Belgium' };
  assert.equal(tidyPlace(boom), boom);
  assert.deepEqual(tidyPlace({ city: 'Paris, France' }), { city: 'Paris, France' });
  // A stored state that disagrees with the city box is left alone.
  assert.deepEqual(tidyPlace({ city: 'Portland, OR', region: 'ME' }), { city: 'Portland, OR', region: 'ME' });
  // Global ISO-2 country codes and redundant region == city.
  assert.deepEqual(tidyPlace({ city: 'Rotterdam', region: 'South Holland', country: 'NL' }), {
    city: 'Rotterdam',
    region: 'South Holland',
    country: 'Netherlands',
  });
  assert.deepEqual(tidyPlace({ city: 'Bangkok', region: 'Bangkok', country: 'Thailand' }), {
    city: 'Bangkok',
    country: 'Thailand',
  });
});

test('writeEdition stores the tidy form and logs it', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'edition-place-'));
  try {
    const store = new FileLineupStore(dir);
    await writeEdition(store, { edition: base({ city: 'Inglewood, CA', country: 'US' }), actor: 'owner', reason: 'create' });
    const saved = await store.getEdition('ed-1');
    assert.equal(saved?.city, 'Inglewood');
    assert.equal(saved?.region, 'CA');
    assert.equal(saved?.country, 'United States');
    // Saving the same place in another spelling changes nothing.
    const again = await writeEdition(store, { edition: { ...saved!, country: 'USA' }, before: saved, actor: 'owner', reason: 'same' });
    assert.equal(again.changed, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

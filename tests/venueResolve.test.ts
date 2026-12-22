import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { cleanVenuePlace, pickVenue, resolveVenue } from '../src/server/canon/venueResolve.ts';
import type { CanonicalVenue } from '../src/server/lineup/types.ts';

const fresh = async () => new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'vr-')));
const venue = (id: string, over: Partial<CanonicalVenue> = {}): CanonicalVenue => ({ id, name: 'Kia Forum', createdAt: '2026-01-01T00:00:00Z', ...over });

test('a place is cleaned to one form', () => {
  assert.deepEqual(cleanVenuePlace({ name: ' Kia Forum ', city: 'Inglewood, CA', country: 'USA' }), {
    name: 'Kia Forum', city: 'Inglewood', region: 'CA', country: 'United States',
  });
  assert.deepEqual(cleanVenuePlace({ name: 'X', city: 'Seattle', region: 'Washington', country: 'US' }), {
    name: 'X', city: 'Seattle', region: 'WA', country: 'United States',
  });
  assert.deepEqual(cleanVenuePlace({ name: 'X', city: 'Boom', country: 'BE' }), { name: 'X', city: 'Boom', country: 'Belgium' });
});

test('a same-named venue in the same city is reused whatever the city and country spelling', () => {
  const a = venue('a', { city: 'Inglewood, CA' });
  const b = venue('b', { city: 'Inglewood', region: 'CA', country: 'US' });
  assert.equal(pickVenue({ name: 'Kia Forum', city: 'Inglewood', country: 'United States' }, [a, b])?.id, 'b');
  assert.equal(pickVenue({ name: 'Kia Forum', city: 'Inglewood, CA' }, [a])?.id, 'a');
});

test('same name in another city or country is not reused', () => {
  const roxy = venue('la', { name: 'The Roxy', city: 'Los Angeles', country: 'US' });
  assert.equal(pickVenue({ name: 'The Roxy', city: 'Boston' }, [roxy]), null);
  assert.equal(pickVenue({ name: 'The Roxy', city: 'Los Angeles', country: 'Canada' }, [roxy]), null);
});

test('a missing city reuses only the one venue with that name', () => {
  const blankCity = venue('blank', { name: 'Cow Palace' });
  assert.equal(pickVenue({ name: 'Cow Palace', city: 'Daly City' }, [blankCity])?.id, 'blank');
  const one = venue('dc', { name: 'Cow Palace', city: 'Daly City' });
  assert.equal(pickVenue({ name: 'Cow Palace' }, [one])?.id, 'dc');
  const two = venue('sf', { name: 'Cow Palace', city: 'San Francisco' });
  assert.equal(pickVenue({ name: 'Cow Palace' }, [one, two]), null);
});

test('resolveVenue reuses a stored venue and stores new ones in one form', async () => {
  const s = await fresh();
  const first = await s.upsertVenue({ name: 'Kia Forum', city: 'Inglewood, CA' });
  const again = await resolveVenue(s, { name: 'Kia Forum', city: 'Inglewood', country: 'United States' });
  assert.equal(again.id, first.id);
  const fresh1 = await resolveVenue(s, { name: 'Shrine Expo Hall', city: 'Los Angeles, CA', country: 'USA' });
  assert.equal(fresh1.city, 'Los Angeles');
  assert.equal(fresh1.region, 'CA');
  assert.equal(fresh1.country, 'United States');
  const fresh2 = await resolveVenue(s, { name: 'Shrine Expo Hall', city: 'Los Angeles', country: 'US' });
  assert.equal(fresh2.id, fresh1.id);
});

import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { writeEdition, undoEditionChange } from '../src/server/canon/editions.ts';
import { applyVenueMerge, findVenueGroups, planVenueMerges, syncCanonicalVenueMerge } from '../src/server/canon/venueMerge.ts';
import { resolveVenue } from '../src/server/canon/venueResolve.ts';
import type { CanonicalVenue, Edition } from '../src/server/lineup/types.ts';

const fresh = async () => new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'vm-')));
const v = (id: string, over: Partial<CanonicalVenue> = {}): CanonicalVenue => ({ id, name: 'Kia Forum', createdAt: '2026-01-01T00:00:00Z', ...over });
const edition = (id: string, over: Partial<Edition> = {}): Edition => ({
  id, key: `k/${id}`, seriesSlug: undefined as any, year: 2026, name: `Show ${id}`, startDate: '2026-06-01',
  status: 'verified', updatedAt: '2026-01-01T00:00:00.000Z', performances: [], ...over,
});

test('same-named venues in one place group; the fullest is kept; another city stays apart', () => {
  const venues = [
    v('a', { city: 'Inglewood, CA' }),
    v('b', { city: 'Inglewood', region: 'CA', country: 'US' }),
    v('c'),
    v('roxy-la', { name: 'The Roxy', city: 'Los Angeles' }),
    v('roxy-bos', { name: 'Roxy', city: 'Boston' }),
    v('unused', { name: 'Kia Forum ' }),
  ];
  const headers = [{ venueId: 'a' }, { venueId: 'b' }, { venueId: 'c' }, { venueId: 'roxy-la' }, { venueId: 'roxy-bos' }];
  const groups = findVenueGroups(venues, headers);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].keep.id, 'b');
  assert.deepEqual(groups[0].drop.map((d) => d.id).sort(), ['a', 'c']);
});

test('merging moves editions through logged writes, fills empty places, and can be undone', async () => {
  const s = await fresh();
  const keep = await s.upsertVenue({ name: 'Cow Palace', city: 'Daly City', region: 'CA', country: 'United States' });
  const drop = await s.upsertVenue({ name: 'Cow Palace' });
  const odd = await s.upsertVenue({ name: 'Cow Palace Arena', city: 'Daly City' });
  await writeEdition(s, { edition: edition('e1', { venue: 'Cow Palace', venueId: drop.id }), actor: 'owner:x', reason: 't' });
  await writeEdition(s, { edition: edition('e2', { venue: 'Cow Palace', city: 'San Francisco', venueId: drop.id }), actor: 'owner:x', reason: 't' });
  await writeEdition(s, { edition: edition('e3', { venue: 'Cow Palace Arena', venueId: odd.id }), actor: 'owner:x', reason: 't' });
  await writeEdition(s, { edition: edition('e4', { venue: 'Cow Palace', venueId: keep.id }), actor: 'owner:x', reason: 't' });

  const plan = await planVenueMerges(s);
  assert.deepEqual(plan.map((g) => [g.keep.id, g.drop.map((d) => d.id)]), [[keep.id, [drop.id]]]);

  const r = await applyVenueMerge(s, { keepId: keep.id, dropIds: [drop.id, odd.id] });
  assert.equal(r.moved.length, 3);
  assert.equal(r.left, 0);
  const e1 = (await s.getEdition('e1'))!;
  assert.equal(e1.venueId, keep.id);
  assert.equal(e1.city, 'Daly City');
  assert.equal(e1.region, 'CA');
  const e2 = (await s.getEdition('e2'))!;
  assert.equal(e2.city, 'San Francisco', 'a city already there is never changed');
  assert.ok((await s.listVenuesByAlias('cow palace arena')).some((x) => x.id === keep.id), 'the dropped spelling now finds the kept venue');
  assert.deepEqual(await planVenueMerges(s), []);
  // The bare name now resolves to the kept venue, not the emptied copy.
  assert.equal((await resolveVenue(s, { name: 'Cow Palace' })).id, keep.id);

  const change = r.moved.find((m) => m.editionId === 'e1')!.changeId!;
  const undone = await undoEditionChange(s, 'e1', change, 'owner');
  assert.equal(undone.ok ?? true, true);
  assert.equal((await s.getEdition('e1'))!.venueId, drop.id);
});

test('a merge stops when the request budget runs low and reports what is left', async () => {
  const s = await fresh();
  const keep = await s.upsertVenue({ name: 'Grand Park', city: 'Los Angeles', region: 'CA', country: 'United States' });
  const drop = await s.upsertVenue({ name: 'Grand Park', city: 'Los Angeles, CA' });
  for (const id of ['g1', 'g2', 'g3']) await writeEdition(s, { edition: edition(id, { venueId: drop.id }), actor: 'owner:x', reason: 't' });
  let calls = 0;
  const r = await applyVenueMerge(s, { keepId: keep.id, dropIds: [drop.id], budgetLeft: () => (calls++ < 1 ? 100 : 0) });
  assert.equal(r.moved.length, 1);
  assert.equal(r.left, 2);
});

test('a merge needs a venue to keep and another to drop', async () => {
  const s = await fresh();
  const keep = await s.upsertVenue({ name: 'X' });
  await assert.rejects(applyVenueMerge(s, { keepId: keep.id, dropIds: [keep.id] }), /at least one other venue/);
  await assert.rejects(applyVenueMerge(s, { keepId: 'nope', dropIds: ['x'] }), /not found/);
});

test('consolidating a 0-edition alias-bearing duplicate repoints stranded aliases without deleting historical venue row', async () => {
  const s = await fresh();
  const keep = await s.upsertVenue({ name: 'Red Rocks Amphitheatre', city: 'Morrison', region: 'CO', country: 'United States' });
  const ghostShort = await s.upsertVenue({ name: 'Red Rocks', city: 'Morrison, CO' });
  const ghostNoCity = await s.upsertVenue({ name: 'Red Rocks Amphitheatre' });
  await writeEdition(s, { edition: edition('rr-1', { venue: 'Red Rocks Amphitheatre', venueId: keep.id }), actor: 'owner:x', reason: 't' });

  const plan = await planVenueMerges(s);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].keep.id, keep.id);
  assert.deepEqual(plan[0].drop.map((d) => d.id).sort(), [ghostShort.id, ghostNoCity.id].sort());

  const r = await applyVenueMerge(s, { keepId: keep.id, dropIds: [ghostShort.id, ghostNoCity.id] });
  assert.equal(r.moved.length, 0);
  assert.ok(r.aliases >= 1);

  // "red rocks" now points strictly to keep (and ghostShort still exists for undo history).
  const byAlias = await s.listVenuesByAlias('red rocks');
  assert.deepEqual(byAlias.map((x) => x.id), [keep.id]);
  assert.deepEqual(await planVenueMerges(s), []);
});

test('updateVenueFormat persists region updates on canonical venue', async () => {
  const s = await fresh();
  const gothic = await s.upsertVenue({ name: 'Gothic Theatre', city: 'Englewood', country: 'United States' });
  assert.equal(gothic.region, undefined);
  const updated = await s.updateVenueFormat(gothic.id, { region: 'CO' });
  assert.equal(updated?.region, 'CO');
  const reloaded = await s.listVenuesByAlias('gothic theatre');
  assert.equal(reloaded[0]?.region, 'CO');
});

test('syncCanonicalVenueMerge merges compatible canonical source (including 0-edition) and repoints aliases', async () => {
  const s = await fresh();
  const keep = await s.upsertVenue({ name: 'Downtown Las Vegas Events Center', city: 'Las Vegas', region: 'NV', country: 'United States' });
  const drop = await s.upsertVenue({ name: 'Downtown Las Vegas Event Center' });
  await writeEdition(s, { edition: edition('dlv-1', { venue: 'Downtown Las Vegas Events Center', venueId: keep.id }), actor: 'owner:x', reason: 't' });

  const r = await syncCanonicalVenueMerge(s, {
    fromName: 'Downtown Las Vegas Event Center',
    intoName: 'Downtown Las Vegas Events Center',
    keepId: keep.id,
  });
  assert.equal(r.keepId, keep.id);
  assert.deepEqual(r.droppedIds, [drop.id]);
  assert.equal(r.moved.length, 0);
  assert.equal(r.aliasAdded, true);

  const byAlias = await s.listVenuesByAlias('downtown las vegas event center');
  assert.deepEqual(byAlias.map((x) => x.id), [keep.id]);
});

test('syncCanonicalVenueMerge moves editions when source canonical venue has editions', async () => {
  const s = await fresh();
  const keep = await s.upsertVenue({ name: 'The Gorge Amphitheatre', city: 'George', region: 'WA', country: 'United States' });
  const drop = await s.upsertVenue({ name: 'Gorge Amph', city: 'George', region: 'WA', country: 'United States' });
  await writeEdition(s, { edition: edition('gorge-1', { venue: 'Gorge Amph', venueId: drop.id }), actor: 'owner:x', reason: 't' });

  const r = await syncCanonicalVenueMerge(s, { fromName: 'Gorge Amph', intoName: 'The Gorge Amphitheatre' });
  assert.equal(r.keepId, keep.id);
  assert.deepEqual(r.droppedIds, [drop.id]);
  assert.equal(r.moved.length, 1);
  assert.equal((await s.getEdition('gorge-1'))?.venueId, keep.id);
  assert.deepEqual((await s.listVenuesByAlias('gorge amph')).map((x) => x.id), [keep.id]);
});

test('syncCanonicalVenueMerge adds alias when source only existed personally, and refuses cross-city merge', async () => {
  const s = await fresh();
  const keep = await s.upsertVenue({ name: 'The Roxy Theatre', city: 'Los Angeles', region: 'CA', country: 'United States' });
  const boston = await s.upsertVenue({ name: 'Roxy', city: 'Boston', region: 'MA', country: 'United States' });
  await writeEdition(s, { edition: edition('roxy-1', { venue: 'Roxy', venueId: boston.id }), actor: 'owner:x', reason: 't' });

  // Personal-only spelling with no conflicting canonical venue -> adds alias on keep.
  const added = await syncCanonicalVenueMerge(s, { fromName: 'Roxy on Sunset', intoName: 'The Roxy Theatre' });
  assert.equal(added.keepId, keep.id);
  assert.deepEqual(added.droppedIds, []);
  assert.equal(added.aliasAdded, true);
  assert.deepEqual((await s.listVenuesByAlias('roxy on sunset')).map((x) => x.id), [keep.id]);

  // Conflicting city canonical venue -> refuses to merge or steal alias.
  const skipped = await syncCanonicalVenueMerge(s, { fromName: 'Roxy', intoName: 'The Roxy Theatre' });
  assert.equal(skipped.keepId, keep.id);
  assert.deepEqual(skipped.droppedIds, []);
  assert.equal(skipped.aliasAdded, false);
  assert.equal((await s.getEdition('roxy-1'))?.venueId, boston.id);
});

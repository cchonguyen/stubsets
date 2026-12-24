import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import { undoEditionChange, writeEdition } from '../src/server/canon/editions.ts';
import { planTourNightRenames, renameTourNights, TOUR_RENAME_ACTOR } from '../src/server/entities/tourNames.ts';
import { makeBudget, runWithBudget } from '../src/server/lineup/budget.ts';

const fresh = async () => new FileLineupStore(await mkdtemp(join(tmpdir(), 'tournames-')));
const ed = (id: string, extra: Partial<Edition> = {}): Edition => ({
  id,
  key: `night-${id}/2026`,
  year: 2026,
  name: `Night ${id}`,
  startDate: '2026-01-15',
  status: 'verified',
  performances: [],
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});
const save = (s: FileLineupStore, e: Edition) => writeEdition(s, { edition: e, actor: 'test', reason: 'test' });

async function seed() {
  const s = await fresh();
  await s.upsertSeries({ slug: 'i-love-my-computer', name: 'I Love My Computer and It Loves Me', kind: 'tour' });
  await s.upsertSeries({ slug: 'duality', name: 'Andrew Bayer: Duality Tour', kind: 'tour', brand: 'Andrew Bayer', qualifier: 'Duality Tour' });
  await s.upsertSeries({ slug: 'edc', name: 'EDC Las Vegas', kind: 'festival' });
  await save(s, ed('a', { seriesSlug: 'i-love-my-computer', name: 'Ninajirachi at Monarch', venue: 'Monarch', city: 'San Francisco' }));
  await save(s, ed('b', { seriesSlug: 'i-love-my-computer', name: 'I Love My Computer and It Loves Me - 2nd Show', venue: 'Fonda', city: 'Los Angeles' }));
  await save(s, ed('c', { seriesSlug: 'duality', name: 'Andrew Bayer', venue: 'Q Nightclub', city: 'Seattle, WA' }));
  await save(s, ed('d', { seriesSlug: 'edc', name: 'EDC Las Vegas 2026', venue: 'Las Vegas Motor Speedway', city: 'Las Vegas' }));
  return s;
}

test('the preview renames made names, keeps typed ones, and leaves festivals alone', async () => {
  const s = await seed();
  const plan = planTourNightRenames(await s.listSeries({ limit: 100 }), await s.listEditionHeaders({ limit: 100 }));
  assert.deepEqual(plan.renames.map((r) => [r.id, r.to]), [
    ['c', 'Duality Tour – Seattle'],
    ['a', 'I Love My Computer and It Loves Me – San Francisco'],
  ]);
  assert.deepEqual(plan.kept.map((r) => r.id), ['b']);
});

test('renames are logged and undoable, and a second run has nothing left', async () => {
  const s = await seed();
  const r = await renameTourNights(s);
  assert.equal(r.renamed.length, 2);
  assert.equal(r.left, 0);
  assert.equal((await s.getEdition('a'))?.name, 'I Love My Computer and It Loves Me – San Francisco');
  const changeId = r.renamed.find((x) => x.editionId === 'a')!.changeId!;
  assert.ok(changeId);
  const changes = await s.listEditionChanges('a');
  assert.ok(changes.some((c) => c.actor === TOUR_RENAME_ACTOR));
  await undoEditionChange(s, 'a', changeId, 'owner:test');
  assert.equal((await s.getEdition('a'))?.name, 'Ninajirachi at Monarch');
  const again = await renameTourNights(s);
  assert.deepEqual(again.renamed.map((x) => x.editionId), ['a']);
});

test('a short budget renames nothing it cannot finish and reports what is left', async () => {
  const s = await seed();
  const budget = makeBudget();
  budget.used = budget.limit - budget.reserve - 5;
  const r = await runWithBudget(budget, () => renameTourNights(s));
  assert.equal(r.renamed.length, 0);
  assert.equal(r.left, 2);
});

test('artist-only series keep their night names; a brandless tour still renames', async () => {
  const s = await fresh();
  await s.upsertSeries({ slug: 'martin-garrix', name: 'Martin Garrix', kind: 'tour', brand: 'Martin Garrix' });
  await s.upsertSeries({ slug: 'hardwell', name: 'Hardwell', kind: 'tour' });
  await s.upsertSeries({ slug: 'john-summit', name: 'CTRL ESCAPE', kind: 'tour' });
  await save(s, ed('g', { seriesSlug: 'martin-garrix', name: 'Martin Garrix at OMNIA Nightclub', venue: 'OMNIA Nightclub', city: 'Las Vegas' }));
  await save(s, ed('h', { seriesSlug: 'hardwell', name: 'Hardwell at Echostage', venue: 'Echostage', city: 'Washington' }));
  await save(s, ed('j', { seriesSlug: 'john-summit', name: 'John Summit at TD Garden', venue: 'TD Garden', city: 'Boston' }));
  const plan = planTourNightRenames(await s.listSeries({ limit: 100 }), await s.listEditionHeaders({ limit: 100 }));
  assert.deepEqual(plan.renames.map((r) => [r.id, r.to]), [['j', 'CTRL ESCAPE – Boston']]);
  assert.deepEqual(plan.kept, []);
});

test('multi-stop cities get Day 1 / Day 2 while Afterparty sits in its own bucket without inflating Day N', async () => {
  const s = await fresh();
  await s.upsertSeries({
    slug: 'ctrl-escape',
    name: 'John Summit: CTRL ESCAPE',
    kind: 'tour',
    qualifier: 'CTRL ESCAPE',
    artistKeys: ['john summit'],
  });
  await save(s, ed('la1', { seriesSlug: 'ctrl-escape', name: 'John Summit at Kia Forum', venue: 'Kia Forum', city: 'Los Angeles, CA', startDate: '2026-11-14' }));
  await save(s, ed('la2', { seriesSlug: 'ctrl-escape', name: 'John Summit at Kia Forum', venue: 'Kia Forum', city: 'Los Angeles, CA', startDate: '2026-11-15' }));
  await save(s, ed('la-after', { seriesSlug: 'ctrl-escape', name: 'John Summit at Sound', venue: 'Sound', city: 'Los Angeles, CA', startDate: '2026-11-15', format: 'afterparty' }));
  await save(s, ed('sea', { seriesSlug: 'ctrl-escape', name: 'John Summit at WAMU', venue: 'WAMU', city: 'Seattle, WA', startDate: '2026-11-20' }));

  const plan = planTourNightRenames(await s.listSeries({ limit: 100 }), await s.listEditionHeaders({ limit: 100 }));
  assert.deepEqual(
    plan.renames.map((r) => [r.id, r.to]),
    [
      ['la1', 'CTRL ESCAPE – Los Angeles Day 1'],
      ['la2', 'CTRL ESCAPE – Los Angeles Day 2'],
      ['la-after', 'CTRL ESCAPE – Los Angeles Afterparty'],
      ['sea', 'CTRL ESCAPE – Seattle'],
    ],
  );
});

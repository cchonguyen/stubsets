import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTypeOf, setDetail, storedWordingFor, SET_TYPES } from '../src/shared/setTypes.ts';

// Every set wording stored in the live lineups on 2026-12-15 (docs/specs/special-set-types.md), with its type.
const LIVE: Array<[string, string | undefined, string?]> = [
  ['DJ Set', 'dj'], ['dj', 'dj'], ['Live', 'live'], ['Live 3.0', 'live'], ['Sound System', 'dj'], ['Club Set', 'dj'],
  ['Acoustic', 'acoustic'], ['acoustic', 'acoustic'], ['Hybrid Set', 'hybrid'], ['Hybrid Warfare Set', 'hybrid'],
  ['All Vinyl Set', 'vinyl'], ['In The Round', 'av'], ['Face II Face A/V', 'av'], ['5D', 'av'], ['Laser Harp', 'av'],
  ['Sunrise Set', 'sunrise'], ['Daybreak session', 'sunrise'], ['sunset', 'sunset'], ['sunset set', 'sunset'], ['Sunset Set', 'sunset'],
  ['Opening Ceremony', 'opening'], ['After Hours Set', 'afterhours'], ['Open to Close', 'open_to_close'], ['Open-to-Close Set', 'open_to_close'], ['Extended Set', 'extended'],
  ['House Set', 'genre'], ['Techno Set', 'genre'], ['Trance Set', 'genre'], ['DnB', 'genre'], ['Hardstyle Set', 'genre'],
  ['T-Pain Bass Set', 'genre'], ['Wholesome Riddim Set', 'genre'], ['YeeDM Set', 'genre'], ['K-Pop Set', 'genre'], ['Grave Rave Set', 'genre'],
  ['Throwback Set', 'throwback'], ['Anjunabeats Classics', 'throwback'], ['Decades', 'throwback'],
  ['30 Years', 'anniversary'], ['30 Years of Endtroducing', 'anniversary'],
  ['HOLO', 'show', 'Eric Prydz presents HOLO'], ['CHROMA', 'show', 'BICEP PRESENT CHROMA'], ['Xtreme', 'show', 'Ben Nicky Presents Xtreme'],
  ['Essence of Acid', 'show', 'Paul van Dyk pres Essence of Acid'], ['Genesis', 'show', 'Yoshi + Razner pres Genesis'],
  // Not set types: credits, causes, repeat slots, pairs.
  ['& Friends', undefined], ['w/ MC Dino', undefined], ['w/ Phantom', undefined], ['of dvsn', undefined], ['Set 2', undefined],
  ['2nd Set', undefined], ['?', undefined], ['Dom Dolla + John Summit', undefined], ['Bowling For Soup', undefined],
  ['PETA2', undefined], ['Keep A Breast', undefined], ['Pass The Bass', undefined], ['Desert Hearts Crew', undefined],
  ['Rabbit in the Moon', undefined, 'Bunny (Rabbit in the Moon)'], ['Life Of The Party', undefined], ['Rock Against Racism', undefined],
  // A show name with no "presents" in its quote is not typed from words alone.
  ['Detox', undefined, 'Excision'],
];

test('every live wording gets the expected type', () => {
  for (const [wording, key, quote] of LIVE) assert.equal(setTypeOf(wording, quote)?.key, key, wording);
});

test('a "presents" wording is a Named show without a quote', () => {
  assert.equal(setTypeOf('presents HOLO')?.key, 'show');
  assert.equal(setTypeOf('pres. Solikien')?.key, 'show');
});

test('blank and junk are no type', () => {
  for (const v of [undefined, null, '', '  ', '()']) assert.equal(setTypeOf(v as string), undefined);
});

test('the list has 17 types with unique keys', () => {
  assert.equal(SET_TYPES.length, 17);
  assert.equal(new Set(SET_TYPES.map((t) => t.key)).size, 17);
});

test('detail shows the genre or show name only', () => {
  assert.equal(setDetail('Riddim Set', setTypeOf('Riddim Set')!), 'Riddim Set');
  assert.equal(setDetail('presents HOLO', setTypeOf('presents HOLO')!), 'HOLO');
  assert.equal(setDetail('Sunrise Set', setTypeOf('Sunrise Set')!), undefined);
});

test('a pick stores wording that reads back as the same type', () => {
  for (const t of SET_TYPES) {
    const w = storedWordingFor(t.key);
    if (t.key === 'show' || t.key === 'genre') { assert.equal(w, undefined); continue; }
    assert.equal(setTypeOf(w)?.key, t.key, t.key);
  }
  assert.equal(storedWordingFor('dj'), 'DJ Set');
  assert.equal(storedWordingFor('live'), 'Live');
  assert.equal(storedWordingFor('open_to_close'), 'Open to Close');
});

test('resolveEvent keeps Who You Saw set type in sync with the linked edition lineup', async () => {
  const { resolveEvent } = await import('../src/server/events/inherit.ts');
  const event = {
    id: 'ev-1',
    input: 'Show',
    name: 'Show',
    editionId: 'ed-1',
    seen: [
      { key: 'prydz', name: 'Eric Prydz', from: 'lineup' as const, set: 'DJ Set' },
      { key: 'tiesto', name: 'Tiësto', from: 'lineup' as const, set: 'Sunrise Set' },
      { key: 'local', name: 'Local Opener', from: 'you' as const, set: 'Vinyl Only' },
    ],
    companions: [],
    daysAttended: [],
    sources: {},
    details: { status: 'none' as const, candidates: [], notes: [] },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
  const edition = {
    id: 'ed-1',
    key: 'show/2026',
    year: 2026,
    name: 'Show',
    status: 'verified' as const,
    updatedAt: '2026-01-01T00:00:00Z',
    performances: [
      { artistKey: 'prydz', name: 'Eric Prydz', set: 'Open to Close', sources: [], confidence: 1, status: 'confirmed' as const },
      { artistKey: 'tiesto', name: 'Tiësto', sources: [], confidence: 1, status: 'confirmed' as const },
    ],
  };
  const resolved = resolveEvent(event, edition);
  assert.equal(resolved.seen[0].set, 'Open to Close');
  assert.equal(resolved.seen[1].set, undefined);
  assert.equal(resolved.seen[2].set, 'Vinyl Only');
});

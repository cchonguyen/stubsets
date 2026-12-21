import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guessFormat } from '../src/server/events/formatGuess.ts';
import { FORMAT_GROUPS, FORMATS, HOUSE_RULES, formatLabel, isFormatKey, isHouseRuleKey, settingOf } from '../src/shared/formats.ts';

test('Format list: keys are unique, every Format has a valid group, and every guess uses a listed key', () => {
  const keys = FORMATS.map((f) => f.key);
  const groupKeys = new Set(FORMAT_GROUPS.map((g) => g.key));
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(FORMATS.length, 26);
  for (const f of FORMATS) assert.ok(groupKeys.has(f.group), f.key);
  assert.equal(formatLabel('warehouse'), 'Warehouse party');
  assert.equal(formatLabel('charity'), 'Charity or benefit');
  assert.ok(isFormatKey('boat') && isFormatKey('charity') && !isFormatKey('Boat party') && !isFormatKey(''));
  assert.ok(isHouseRuleKey('no_phones') && !isHouseRuleKey('festival'));
  assert.equal(new Set(HOUSE_RULES.map((r) => r.key)).size, HOUSE_RULES.length);
  const names = ['x afterparty', 'Boiler Room LA', 'Sunset Cruise', 'Rooftop sessions', 'Warehouse 1', 'Label Showcase', 'FireAid Benefit Concert', 'Anime Expo'];
  for (const name of names) assert.ok(isFormatKey(guessFormat({ name })?.format), name);
});

test('Setting comes from the Format first, then the venue label group', () => {
  assert.equal(settingOf('club_night', 'Outdoor'), 'indoor');
  assert.equal(settingOf('rooftop'), 'rooftop');
  assert.equal(settingOf('boat'), 'water');
  assert.equal(settingOf('festival', 'Outdoor'), 'outdoor');
  assert.equal(settingOf('festival', ' indoor '), 'indoor');
  assert.equal(settingOf('festival'), undefined);
  assert.equal(settingOf(undefined, 'Somewhere'), undefined);
});

test('name words win over festival scale and venue labels, with reason and inputs', () => {
  const g = guessFormat({ name: 'Dreamstate After Party', festival: true, festivalReason: '6 acts', venueLabels: ['Nightclub'] });
  assert.deepEqual(g, { format: 'afterparty', by: 'name', reason: 'The name says "After Party"', inputs: ['name: Dreamstate After Party'] });
  assert.equal(guessFormat({ name: 'Holy Ship! Cruise' })?.format, 'boat');
  assert.equal(guessFormat({ name: 'Pre-Party at the pier' })?.format, 'pre_party');
  assert.equal(guessFormat({ name: 'Silent Disco Night' })?.format, 'silent_disco');
  assert.equal(guessFormat({ name: 'Album release party' })?.format, 'listening_party');
  assert.equal(guessFormat({ name: 'LA FireAid Benefit Concert' })?.format, 'charity');
  assert.equal(guessFormat({ name: 'Annual Charity Gala' })?.format, 'charity');
  assert.equal(guessFormat({ name: 'Community Fundraiser' })?.format, 'charity');
});

test('whole words only', () => {
  assert.equal(guessFormat({ name: 'Warehousesss' }), null);
  assert.equal(guessFormat({ name: 'Expositional' }), null);
  assert.equal(guessFormat({ name: 'Conference' }), null);
  assert.equal(guessFormat({ name: 'Beneficial' }), null);
});

test('festival scale gives Festival with its reason', () => {
  assert.deepEqual(guessFormat({ name: 'Coachella', festival: true, festivalReason: 'Festival series' }), {
    format: 'festival',
    by: 'scale',
    reason: 'Festival: Festival series',
    inputs: ['scale'],
  });
});

test('venue label maps when exactly one Format agrees', () => {
  assert.deepEqual(guessFormat({ name: 'Eric Prydz', venueLabels: ['nightclub', 'Indoor'] }), {
    format: 'club_night',
    by: 'venue-label',
    reason: 'The venue is labelled nightclub',
    inputs: ['venue label: nightclub'],
  });
  assert.equal(guessFormat({ name: 'Show', venueLabels: ['Arena/Stadium'] })?.format, 'arena');
  assert.equal(guessFormat({ name: 'Show', venueLabels: ['Nightclub', 'Rooftop'] }), null);
  assert.equal(guessFormat({ name: 'Show', venueLabels: ['Park', 'Outdoor'] }), null);
});

test('no clue means no guess', () => {
  assert.equal(guessFormat({ name: 'Kaskade' }), null);
  assert.equal(guessFormat({ name: '' }), null);
});

test('only code guesses count as an inferred Format', async () => {
  const { isGuessedFormat } = await import('../src/services/format.ts');
  for (const by of ['name', 'scale', 'venue-label']) assert.equal(isGuessedFormat({ by }), true, by);
  for (const by of ['owner', 'member', 'quote']) assert.equal(isGuessedFormat({ by }), false, by);
  assert.equal(isGuessedFormat(null), false);
});

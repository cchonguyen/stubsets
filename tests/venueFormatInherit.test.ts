import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settingOf } from '../src/shared/formats.ts';
import { isGuessedFormat, settingLabelOf } from '../src/services/format.ts';
import { resolveEvent, resolveEvents } from '../src/server/events/inherit.ts';
import type { LoggedEvent } from '../src/server/events/types.ts';
import type { EditionHeader, VenueFormatInfo } from '../src/server/lineup/types.ts';

const baseEvent = (over: Partial<LoggedEvent> = {}): LoggedEvent => ({
  id: 'ev-1',
  input: 'Show',
  name: 'Show',
  editionId: 'ed-1',
  seen: [],
  companions: [],
  daysAttended: [],
  sources: {},
  details: { status: 'none', candidates: [], notes: [] },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

const baseEdition = (over: Partial<EditionHeader> = {}): EditionHeader => ({
  id: 'ed-1',
  key: 'show/2026',
  year: 2026,
  name: 'Show',
  venue: 'The Park',
  venueId: 'v-1',
  status: 'verified',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

test('settingOf resolves Format implied setting first, else any shared venue Setting', () => {
  assert.equal(settingOf('club_night', 'outdoor'), 'indoor');
  assert.equal(settingOf('festival', 'outdoor'), 'outdoor');
  assert.equal(settingOf('festival', 'rooftop'), 'rooftop');
  assert.equal(settingOf('festival', 'water'), 'water');
  assert.equal(settingOf(undefined, 'outdoor'), 'outdoor');
  assert.equal(settingLabelOf({ editionFormat: 'festival', venueSetting: 'outdoor' }), 'Outdoor');
  assert.equal(settingLabelOf({ editionFormat: undefined, venueSetting: 'outdoor' }), 'Outdoor');
});

test('resolveEvent inherits venue defaultFormat and setting when edition has no Format', () => {
  const venueFormats = new Map<string, VenueFormatInfo>([
    ['v-1', { id: 'v-1', defaultFormat: 'club_night', setting: 'indoor' }],
  ]);
  const resolved = resolveEvent(baseEvent(), baseEdition(), venueFormats);
  assert.equal(resolved.editionFormat, 'club_night');
  assert.deepEqual(resolved.editionFormatReason, { by: 'venue', reason: 'From venue' });
  assert.equal(isGuessedFormat(resolved.editionFormatReason), false);
  assert.equal(resolved.venueSetting, 'indoor');
});

test('edition Format always wins over venue defaultFormat while venue setting still falls back', () => {
  const venueFormats = new Map<string, VenueFormatInfo>([
    ['v-1', { id: 'v-1', defaultFormat: 'concert', setting: 'outdoor' }],
  ]);
  const ed = baseEdition({ format: 'festival', formatReason: { by: 'owner', reason: 'Set by the owner' } });
  const resolved = resolveEvents([baseEvent()], [ed], venueFormats)[0];
  assert.equal(resolved.editionFormat, 'festival');
  assert.equal(resolved.editionFormatReason?.by, 'owner');
  assert.equal(resolved.venueSetting, 'outdoor');
  assert.equal(settingLabelOf(resolved), 'Outdoor');
});

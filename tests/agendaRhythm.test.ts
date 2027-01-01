import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LoggedEvent } from '../src/server/events/types.ts';
import type { Badge } from '../src/services/badges.ts';
import { agendaBlocks, buildTimelineModel } from '../src/services/timeline.ts';
import { formatGroupOf } from '../src/shared/formats.ts';
import {
  agendaBadgeShortLabel,
  agendaHighlightBadges,
  agendaWeatherSummary,
  agendaYears,
  gapDurationLabel,
  isFestivalCard,
  primaryAgendaArtist,
  yearBlockStats,
  yearMonthDensity,
} from '../src/services/agendaRhythm.ts';

function makeEvent(patch: Partial<LoggedEvent> & { id: string; name: string }): LoggedEvent {
  return {
    input: patch.name,
    sources: {},
    details: { status: 'none', candidates: [], notes: [] },
    seen: [],
    daysAttended: [],
    companions: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...patch,
  };
}

test('formatGroupOf maps canonical format keys to groups and returns undefined for unknown', () => {
  assert.equal(formatGroupOf('festival'), 'shows');
  assert.equal(formatGroupOf('warehouse'), 'nightlife');
  assert.equal(formatGroupOf('rooftop'), 'outdoor');
  assert.equal(formatGroupOf('showcase'), 'special');
  assert.equal(formatGroupOf('unknown_key'), undefined);
  assert.equal(formatGroupOf(undefined), undefined);
});

test('isFestivalCard detects festival kind and festival/camping_festival edition formats', () => {
  assert.equal(isFestivalCard({ editionFormat: undefined }, 'festival'), true);
  assert.equal(isFestivalCard({ editionFormat: 'festival' }, 'concert'), true);
  assert.equal(isFestivalCard({ editionFormat: 'camping_festival' }, undefined), true);
  assert.equal(isFestivalCard({ editionFormat: 'club_night' }, 'concert'), false);
  assert.equal(isFestivalCard({ editionFormat: undefined }, undefined), false);
});

test('yearMonthDensity counts dated spans, month-only partials, festivals, acts, and peak month', () => {
  const events: LoggedEvent[] = [
    makeEvent({
      id: 'e1',
      name: 'Portola',
      startDate: '2026-09-26',
      endDate: '2026-09-28',
      kind: 'festival',
      seen: [
        { key: 'disclosure', name: 'Disclosure', from: 'you' },
        { key: 'bicep', name: 'Bicep', from: 'you' },
      ],
    }),
    makeEvent({
      id: 'e2',
      name: 'Club Show 1',
      startDate: '2026-11-14',
      kind: 'concert',
      seen: [{ key: 'caribou', name: 'Caribou', from: 'you' }],
    }),
    makeEvent({
      id: 'e3',
      name: 'Club Show 2',
      startDate: '2026-11-15',
      kind: 'concert',
      seen: [{ key: 'overmono', name: 'Overmono', from: 'you' }],
    }),
    makeEvent({
      id: 'e4',
      name: 'Month-only Nov Show',
      year: 2026,
      month: 11,
      kind: 'concert',
    }),
    makeEvent({
      id: 'e5',
      name: 'Year-only Show',
      year: 2026,
      kind: 'concert',
    }),
    makeEvent({
      id: 'e6',
      name: 'Upcoming 2027',
      startDate: '2027-03-14',
      attendance: 'planned',
    }),
  ];

  const model = buildTimelineModel(events, '2027-01-01');
  const d2026 = yearMonthDensity(model, 2026);
  assert.equal(d2026.totalShows, 4); // year-only without month is not placed in a month bucket
  assert.equal(d2026.totalFestivals, 1);
  assert.equal(d2026.totalActs, 4);
  assert.equal(d2026.peakMonth, 11);
  assert.equal(d2026.peakCount, 3);
  assert.equal(d2026.months[8].festivals, 1); // Sep
  assert.equal(d2026.months[10].shows, 3); // Nov

  const d2027 = yearMonthDensity(model, 2027);
  assert.equal(d2027.totalShows, 1);
  assert.equal(d2027.months[2].hasUpcoming, true);
});

test('agendaYears and yearBlockStats summarize blocks without counting Today rows', () => {
  const events: LoggedEvent[] = [
    makeEvent({ id: 'a', name: 'Show A', startDate: '2026-05-10', kind: 'festival', seen: [{ key: 'x', name: 'X', from: 'you' }] }),
    makeEvent({ id: 'b', name: 'Show B', startDate: '2027-03-01', attendance: 'planned' }),
  ];
  const model = buildTimelineModel(events, '2027-01-01');
  const blocks = agendaBlocks(model, { kind: 'all' }, true, 'newest');
  assert.deepEqual(agendaYears(blocks), [2027, 2026]);

  const stats = yearBlockStats(blocks);
  assert.equal(stats.shows, 2);
  assert.equal(stats.festivals, 1);
  assert.equal(stats.acts, 1);
  assert.equal(stats.upcoming, 1);
});

test('gapDurationLabel formats singular, multi-month, and multi-year quiet stretches', () => {
  assert.equal(
    gapDurationLabel({ kind: 'gap', from: { year: 2026, month: 6 }, to: { year: 2026, month: 6 } }),
    '1 quiet month',
  );
  assert.equal(
    gapDurationLabel({ kind: 'gap', from: { year: 2026, month: 6 }, to: { year: 2026, month: 8 } }),
    '3 quiet months',
  );
  assert.equal(
    gapDurationLabel({ kind: 'gap', from: { year: 2025, month: 1 }, to: { year: 2025, month: 12 } }),
    '1 year quiet',
  );
  assert.equal(
    gapDurationLabel({ kind: 'gap', from: { year: 2024, month: 3 }, to: { year: 2025, month: 4 } }),
    '1 yr 2 mo quiet',
  );
});

test('primaryAgendaArtist resolves headliner, then editionArtistKeys, then single seen act', () => {
  const withHeadliner = makeEvent({
    id: '1',
    name: 'Tour',
    seen: [
      { key: 'opener', name: 'Opener', from: 'you', role: 'support' },
      { key: 'overmono', name: 'Overmono', from: 'you', role: 'headliner' },
    ],
  });
  assert.deepEqual(primaryAgendaArtist(withHeadliner), { key: 'overmono', name: 'Overmono' });

  const fromEdition = makeEvent({
    id: '2',
    name: 'Four Tet Live',
    editionArtistKeys: ['four tet'],
  });
  assert.deepEqual(primaryAgendaArtist(fromEdition), { key: 'four tet', name: 'four tet' });

  const singleSeen = makeEvent({
    id: '3',
    name: 'Club Night',
    seen: [{ key: 'salute', name: 'salute', from: 'you' }],
  });
  assert.deepEqual(primaryAgendaArtist(singleSeen), { key: 'salute', name: 'salute' });

  const multiNoRole = makeEvent({
    id: '4',
    name: 'Showcase',
    seen: [
      { key: 'a', name: 'A', from: 'you' },
      { key: 'b', name: 'B', from: 'you' },
    ],
  });
  assert.equal(primaryAgendaArtist(multiNoRole), null);
});

test('agendaWeatherSummary extracts factual F temperature and rain/hot/cold flags from attended days', () => {
  assert.equal(agendaWeatherSummary({ weather: undefined, daysAttended: [] }), null);

  const rainy = agendaWeatherSummary({
    daysAttended: ['2026-11-15'],
    weather: {
      place: 'San Francisco',
      latitude: 37.7,
      longitude: -122.4,
      sourceUrl: 'https://open-meteo.com',
      checkedAt: '2026-11-16',
      days: [
        { date: '2026-11-14', high: 36, precipitation: 0 }, // not attended
        { date: '2026-11-15', high: 14, precipitation: 3.2 },
      ],
    },
  });
  assert.deepEqual(rainy, { tempLabel: '57°F', kind: 'rain' });

  const multiDayHot = agendaWeatherSummary({
    daysAttended: [],
    weather: {
      place: 'Las Vegas',
      latitude: 36.1,
      longitude: -115.1,
      sourceUrl: 'https://open-meteo.com',
      checkedAt: '2026-05-18',
      days: [
        { date: '2026-05-15', high: 31 },
        { date: '2026-05-16', high: 36 },
      ],
    },
  });
  assert.deepEqual(multiDayHot, { tempLabel: '88–97°F', kind: 'hot' });
});

test('agendaHighlightBadges prioritizes high-signal badges and excludes weather/companions duplicates', () => {
  const badges: Badge[] = [
    { id: 'rain', label: 'Rain' },
    { id: 'with_friends', label: 'With friends' },
    { id: 'weeknight', label: 'Weeknight' },
    { id: 'marathon', label: 'Marathon' },
    { id: 'back_to_back', label: 'Back-to-back' },
    { id: 'regular', label: 'Regular', count: 6 },
  ];
  const top = agendaHighlightBadges(badges, 2);
  assert.deepEqual(
    top.map((b) => b.id),
    ['marathon', 'back_to_back'],
  );
  assert.equal(agendaBadgeShortLabel({ id: 'regular', label: 'Regular', count: 6 }), 'Regular #6');
  assert.equal(agendaBadgeShortLabel({ id: 'tour_multi_stop', label: 'Tour follower', count: 2, total: 4 }), 'Stop 2/4');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LoggedEvent } from '../src/server/events/types.ts';
import type { ArtistGenres } from '../src/server/events/genreTypes.ts';
import { genresByArtist } from '../src/services/genres.ts';
import {
  comingUpEvents,
  mostSeenThisYear,
  nextMilestone,
  onThisDayCard,
  spotlightCards,
  startIndex,
  STREAK_MIN_MONTHS,
  streakOrGap,
} from '../src/services/spotlight.ts';

const TODAY = '2026-12-07';

function ev(id: string, startDate: string | undefined, seenNames: string[], extra: Partial<LoggedEvent> = {}): LoggedEvent {
  return {
    id,
    input: extra.name ?? `Event ${id}`,
    name: extra.name ?? `Event ${id}`,
    startDate,
    sources: {},
    details: { status: 'resolved', candidates: [], notes: [] },
    seen: seenNames.map((name) => ({ key: name.toLowerCase(), name, from: 'you' as const })),
    daysAttended: [],
    companions: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

function artist(name: string, genres: Array<{ parent: string; style: string; weight: number }>): ArtistGenres {
  return {
    key: name.toLowerCase(),
    name,
    source: 'music-story',
    genres,
    checkedAt: '2026-01-01T00:00:00Z',
  };
}

test('comingUpEvents gives one line per event, even when one act has three genres', () => {
  const byArtist = genresByArtist([
    artist('Lost Frequencies', [
      { parent: 'Electronic', style: 'Tropical house', weight: 0.4 },
      { parent: 'Electronic', style: 'Deep house', weight: 0.3 },
      { parent: 'Electronic', style: 'Melodic house', weight: 0.3 },
    ]),
  ]);
  const events = [ev('u1', '2026-12-20', ['Lost Frequencies'], { attendance: 'planned', venue: 'Club B' })];

  const res = comingUpEvents(events, byArtist, TODAY);
  assert.deepEqual(res, [
    {
      eventId: 'u1',
      eventName: 'Lost Frequencies - Event u1',
      date: '2026-12-20',
      venue: 'Club B',
      acts: ['Lost Frequencies'],
      genres: ['Tropical house', 'Deep house', 'Melodic house'],
      moreGenres: 0,
    },
  ]);
});

test('comingUpEvents dedupes genres across acts, keeps 3, and counts the rest in moreGenres', () => {
  const byArtist = genresByArtist([
    artist('Act A', [
      { parent: 'Electronic', style: 'House', weight: 0.5 },
      { parent: 'Electronic', style: 'Techno', weight: 0.5 },
    ]),
    artist('Act B', [
      { parent: 'Electronic', style: 'house', weight: 0.5 },
      { parent: 'Electronic', style: 'Trance', weight: 0.25 },
      { parent: 'Electronic', style: 'Ambient', weight: 0.25 },
    ]),
  ]);
  const events = [ev('u1', '2026-12-20', ['Act A', 'Act B'], { attendance: 'planned' })];

  const [line] = comingUpEvents(events, byArtist, TODAY);
  assert.deepEqual(line.acts, ['Act A', 'Act B']);
  assert.deepEqual(line.genres, ['House', 'Techno', 'Trance']);
  assert.equal(line.moreGenres, 1);
});

test('comingUpEvents keeps events with no acts or no genres, with empty lists', () => {
  const byArtist = genresByArtist([]);
  const events = [ev('u1', '2026-12-20', [], { attendance: 'planned' })];
  const [line] = comingUpEvents(events, byArtist, TODAY);
  assert.deepEqual(line.acts, []);
  assert.deepEqual(line.genres, []);
  assert.equal(line.moreGenres, 0);
});

test('comingUpEvents excludes went, confirm and missed events', () => {
  const byArtist = genresByArtist([]);
  const events = [
    ev('went', '2026-10-01', ['A'], { attendance: undefined }),
    ev('confirm', '2026-11-01', ['B'], { attendance: 'planned' }),
    ev('missed', '2026-12-30', ['C'], { attendance: 'missed' }),
    ev('upcoming', '2026-12-30', ['D'], { attendance: 'planned' }),
  ];
  assert.deepEqual(comingUpEvents(events, byArtist, TODAY).map((x) => x.eventId), ['upcoming']);
});

test('comingUpEvents sorts soonest first and respects limit', () => {
  const byArtist = genresByArtist([]);
  const events = [
    ev('c', '2027-01-10', ['C'], { attendance: 'planned' }),
    ev('a', '2026-12-08', ['A'], { attendance: 'planned' }),
    ev('b', '2026-12-20', ['B'], { attendance: 'planned' }),
    ev('d', '2027-02-01', ['D'], { attendance: 'planned' }),
  ];
  assert.deepEqual(comingUpEvents(events, byArtist, TODAY).map((x) => x.eventId), ['a', 'b', 'c']);
  assert.deepEqual(comingUpEvents(events, byArtist, TODAY, 2).map((x) => x.eventId), ['a', 'b']);
});

test('spotlightCards has no comingUp card when nothing is planned', () => {
  const byArtist = genresByArtist([]);
  const events = [ev('went', '2026-10-01', ['A'])];
  const kinds = spotlightCards({ events, byArtist, today: TODAY }).map((c) => c.kind);
  assert.deepEqual(kinds, ['streakOrGap', 'nextMilestone']);
});

test('spotlightCards returns a comingUp card only when there are upcoming items', () => {
  const byArtist = genresByArtist([]);
  const events = [ev('u1', '2026-12-20', ['A'], { attendance: 'planned' })];
  const cards = spotlightCards({ events, byArtist, today: TODAY });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].kind, 'comingUp');
  assert.equal(cards[0].kind === 'comingUp' && cards[0].items.length, 1);
});

test('startIndex stays in bounds and is 0 for counts of 0 or 1', () => {
  assert.equal(startIndex(0, () => 0.99), 0);
  assert.equal(startIndex(1, () => 0.99), 0);
  assert.equal(startIndex(3, () => 0.99), 2);
  assert.equal(startIndex(3, () => 0), 0);
  assert.equal(startIndex(3, () => 0.5), 1);
});

test('onThisDayCard matches went events on today month-day from earlier years', () => {
  const events = [
    ev('y1', '2025-12-07', ['Band A'], { venue: 'Hall', attendance: undefined }),
    ev('same-year', '2026-12-07', ['Band B']),
    ev('other-day', '2025-12-08', ['Band C']),
    ev('planned-past', '2025-12-07', ['Band D'], { attendance: 'planned' }),
    ev('future', '2027-12-07', ['Band E'], { attendance: 'planned' }),
  ];
  const card = onThisDayCard(events, TODAY);
  assert.deepEqual(card, {
    items: [
      {
        eventId: 'y1',
        eventName: 'Band A - Event y1',
        venue: 'Hall',
        date: '2025-12-07',
        yearsAgo: 1,
        acts: ['Band A'],
      },
    ],
  });
});

test('onThisDayCard lists newest first and caps at 3', () => {
  const events = [
    ev('a', '2021-12-07', ['A']),
    ev('b', '2024-12-07', ['B']),
    ev('c', '2022-12-07', ['C']),
    ev('d', '2023-12-07', ['D']),
  ];
  const card = onThisDayCard(events, TODAY);
  assert.deepEqual(card?.items.map((x) => x.eventId), ['b', 'd', 'c']);
  assert.deepEqual(card?.items.map((x) => x.yearsAgo), [2, 3, 4]);
});

test('onThisDayCard returns null when nothing matches', () => {
  const events = [ev('a', '2025-06-01', ['A']), ev('b', undefined, ['B'], { year: 2025 })];
  assert.equal(onThisDayCard(events, TODAY), null);
});

test('streakOrGap finds a run of 3 months ending this month', () => {
  const events = [
    ev('o', '2026-10-03', ['A']),
    ev('n', '2026-11-05', ['B']),
    ev('d', '2026-12-02', ['C']),
  ];
  assert.deepEqual(streakOrGap(events, TODAY), { kind: 'streak', months: 3, fromMonth: '2026-10' });
});

test('streakOrGap keeps a run ending last month when this month has no show', () => {
  const events = [
    ev('s', '2026-09-10', ['A']),
    ev('o', '2026-10-03', ['B']),
    ev('n', '2026-11-05', ['C']),
  ];
  assert.equal(STREAK_MIN_MONTHS, 3);
  assert.deepEqual(streakOrGap(events, TODAY), { kind: 'streak', months: 3, fromMonth: '2026-09' });
});

test('streakOrGap counts month-only events for their month', () => {
  const events = [
    ev('o', undefined, ['A'], { year: 2026, month: 10 }),
    ev('n', '2026-11-05', ['B']),
    ev('d', '2026-12-02', ['C']),
  ];
  assert.deepEqual(streakOrGap(events, TODAY), { kind: 'streak', months: 3, fromMonth: '2026-10' });
});

test('streakOrGap falls back to a gap for a 2-month run', () => {
  const events = [
    ev('n', '2026-11-05', ['B']),
    ev('d', '2026-12-02', ['C']),
  ];
  assert.deepEqual(streakOrGap(events, TODAY), {
    kind: 'gap',
    days: 5,
    lastEventId: 'd',
    lastEventName: 'C - Event d',
    lastDate: '2026-12-02',
  });
});

test('streakOrGap returns null when no went event has a full date', () => {
  const events = [ev('m', undefined, ['A'], { year: 2026, month: 3 })];
  assert.equal(streakOrGap(events, TODAY), null);
  assert.equal(streakOrGap([], TODAY), null);
});

test('spotlightCards orders comingUp, onThisDay, streakOrGap, then nextMilestone', () => {
  const byArtist = genresByArtist([]);
  const events = [
    ev('u1', '2026-12-20', ['A'], { attendance: 'planned' }),
    ev('y1', '2025-12-07', ['B']),
    ev('d', '2026-12-02', ['C']),
  ];
  const kinds = spotlightCards({ events, byArtist, today: TODAY }).map((c) => c.kind);
  assert.deepEqual(kinds, ['comingUp', 'onThisDay', 'streakOrGap', 'nextMilestone']);
});

test('mostSeenThisYear returns top and runner-up with counts of distinct went events', () => {
  const events = [
    ev('a', '2026-03-01', ['Alpha', 'Beta']),
    ev('b', '2026-05-01', ['Alpha', 'Gamma']),
    ev('c', '2026-09-01', ['Alpha', 'Beta']),
  ];
  assert.deepEqual(mostSeenThisYear(events, TODAY), {
    year: 2026,
    top: { key: 'alpha', name: 'Alpha', count: 3 },
    runnerUp: { key: 'beta', name: 'Beta', count: 2 },
  });
});

test('mostSeenThisYear counts an act once per event even when listed twice', () => {
  const events = [ev('a', '2026-03-01', ['Alpha', 'Alpha']), ev('b', '2026-04-01', ['Alpha'])];
  const res = mostSeenThisYear(events, TODAY);
  assert.equal(res?.top.count, 2);
  assert.equal(res?.runnerUp, undefined);
});

test('mostSeenThisYear ignores last year, upcoming and not-went events', () => {
  const events = [
    ev('a', '2026-03-01', ['Alpha']),
    ev('y1', '2025-03-01', ['Zed']),
    ev('y2', '2025-04-01', ['Zed']),
    ev('u', '2026-12-20', ['Zed'], { attendance: 'planned' }),
    ev('m', '2026-02-01', ['Zed'], { attendance: 'missed' }),
    ev('n', '2026-01-15', ['Zed'], { attendance: 'missed' }),
  ];
  assert.equal(mostSeenThisYear(events, TODAY), null);
});

test('mostSeenThisYear returns null when the top act has one show', () => {
  assert.equal(mostSeenThisYear([ev('a', '2026-03-01', ['Alpha']), ev('b', '2026-04-01', ['Beta'])], TODAY), null);
});

test('mostSeenThisYear omits the runner-up when its count is 1', () => {
  const events = [
    ev('a', '2026-03-01', ['Alpha', 'Beta']),
    ev('b', '2026-04-01', ['Alpha']),
  ];
  const res = mostSeenThisYear(events, TODAY);
  assert.equal(res?.top.name, 'Alpha');
  assert.equal(res?.runnerUp, undefined);
});

test('mostSeenThisYear breaks ties by name', () => {
  const events = [
    ev('a', '2026-03-01', ['Beta', 'Alpha']),
    ev('b', '2026-04-01', ['Beta', 'Alpha']),
  ];
  const res = mostSeenThisYear(events, TODAY);
  assert.equal(res?.top.name, 'Alpha');
  assert.equal(res?.runnerUp?.name, 'Beta');
});

test('spotlightCards includes mostSeen and nextMilestone in order', () => {
  const byArtist = genresByArtist([]);
  const events = [
    ev('u1', '2026-12-20', ['A'], { attendance: 'planned' }),
    ev('y1', '2025-12-07', ['Alpha']),
    ev('a', '2026-03-01', ['Alpha']),
    ev('b', '2026-06-01', ['Alpha']),
  ];
  const kinds = spotlightCards({ events, byArtist, today: TODAY }).map((c) => c.kind);
  assert.deepEqual(kinds, ['comingUp', 'onThisDay', 'streakOrGap', 'mostSeen', 'nextMilestone']);
});

test('nextMilestone returns null when there are no went events', () => {
  assert.equal(nextMilestone([], TODAY), null);
  assert.equal(
    nextMilestone(
      [
        ev('u1', '2026-12-20', ['Alpha'], { attendance: 'planned' }),
        ev('m1', '2026-03-01', ['Beta'], { attendance: 'missed' }),
      ],
      TODAY,
    ),
    null,
  );
});

test('nextMilestone follows the 10, 25, 50, then every 50 ladder', () => {
  const makeShows = (n: number) =>
    Array.from({ length: n }, (_, i) => ev(`e${i}`, '2026-03-01', [], { venue: undefined }));

  assert.deepEqual(nextMilestone(makeShows(7), TODAY), { kind: 'shows', current: 7, target: 10, remaining: 3 });
  assert.deepEqual(nextMilestone(makeShows(10), TODAY), { kind: 'shows', current: 10, target: 25, remaining: 15 });
  assert.deepEqual(nextMilestone(makeShows(25), TODAY), { kind: 'shows', current: 25, target: 50, remaining: 25 });
  assert.deepEqual(nextMilestone(makeShows(50), TODAY), { kind: 'shows', current: 50, target: 100, remaining: 50 });
  assert.deepEqual(nextMilestone(makeShows(100), TODAY), { kind: 'shows', current: 100, target: 150, remaining: 50 });
});

test('nextMilestone picks the kind with fewest remaining', () => {
  // 2 shows (8 to 10), 8 distinct artists (2 to 10), 1 venue (9 to 10) -> artists wins
  const events = [
    ev('e1', '2026-03-01', ['A1', 'A2', 'A3', 'A4'], { venue: 'Shrine' }),
    ev('e2', '2026-04-01', ['A5', 'A6', 'A7', 'A8'], { venue: 'Shrine' }),
  ];
  assert.deepEqual(nextMilestone(events, TODAY), { kind: 'artists', current: 8, target: 10, remaining: 2 });
});

test('nextMilestone breaks ties shows -> artists -> venues and folds venue names', () => {
  // 2 shows, 2 artists, 2 venues (same remaining = 8) -> shows wins
  const tiedAll = [
    ev('e1', '2026-03-01', ['A1'], { venue: 'Café' }),
    ev('e2', '2026-04-01', ['A2'], { venue: 'Shrine' }),
  ];
  assert.deepEqual(nextMilestone(tiedAll, TODAY), { kind: 'shows', current: 2, target: 10, remaining: 8 });

  // 10 shows (15 to 25), 9 distinct venues (1 to 10), 1 artist (9 to 10) -> venues wins; folded duplicate stays 9
  const venueEvents = [
    ...Array.from({ length: 9 }, (_, i) => ev(`v${i}`, '2026-03-01', ['Solo'], { venue: `Venue ${i}` })),
    ev('v9', '2026-04-01', ['Solo'], { venue: '  venue 0 ' }),
  ];
  assert.deepEqual(nextMilestone(venueEvents, TODAY), { kind: 'venues', current: 9, target: 10, remaining: 1 });
});

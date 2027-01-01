import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LoggedEvent } from '../src/server/events/types.ts';
import { allTime, discoveryByYear, facts, formatMix, formatMixDetailed, habitTally, loyalty, loyaltyDepth, pastEvents, perYear, settingMix, showRhythm, top, weatherTally, yearInReview } from '../src/services/stats.ts';

const ev = (id: string, patch: Partial<LoggedEvent>): LoggedEvent => ({
  id,
  input: id,
  name: id,
  sources: {},
  details: { status: 'resolved', candidates: [], notes: [] },
  seen: [],
  daysAttended: [],
  companions: [],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...patch,
});
const act = (name: string) => ({ key: name.toLowerCase(), name, from: 'you' as const });

const events = [
  ev('a', { startDate: '2021-03-01', venue: 'The Shrine', city: 'Los Angeles', seen: [act('Odesza')], companions: ['Sam'] }),
  ev('b', { startDate: '2021-03-20', venue: 'the shrine', city: 'Los Angeles', seen: [act('Odesza'), act('Bonobo')], rating: 4 }),
  ev('c', { startDate: '2023-06-01', endDate: '2023-06-03', venue: 'The Shrine', seen: [act('Bonobo'), act('Fred again..')], companions: ['Sam'], rating: 5 }),
  ev('d', { year: 2023, city: 'Indio' }),
  ev('e', { name: 'Undated' }),
  ev('ahead', { startDate: '2026-12-01', seen: [act('Odesza')] }),
];
const past = pastEvents(events, '2026-10-21');

test('stats leave out events still ahead', () => {
  assert.deepEqual(past.map((e) => e.id), ['a', 'b', 'c', 'd', 'e']);
});

test('stats count events per year with empty years as gaps', () => {
  const { years, undated } = perYear(past);
  assert.deepEqual(years, [
    { year: 2021, events: 2, newArtists: 2 },
    { year: 2022, events: 0, newArtists: 0 },
    { year: 2023, events: 2, newArtists: 1 },
  ]);
  assert.equal(undated, 1);
});

test('stats rank by events and count spellings together', () => {
  assert.deepEqual(top(past, 'artist', 2), [
    { key: 'bonobo', label: 'Bonobo', count: 2 },
    { key: 'odesza', label: 'Odesza', count: 2 },
  ]);
  assert.deepEqual(top(past, 'venue'), [{ key: 'The Shrine', label: 'The Shrine', count: 3 }]);
  assert.deepEqual(top(past, 'companion'), [{ key: 'Sam', label: 'Sam', count: 2 }]);
});

test('year in review uses only that year and says how many are rated', () => {
  const r = yearInReview(past, 2021);
  assert.equal(r.events, 2);
  assert.equal(r.artists, 2);
  assert.deepEqual(r.newArtists, ['Bonobo', 'Odesza']);
  assert.deepEqual(r.topArtist, { key: 'odesza', label: 'Odesza', count: 2 });
  assert.equal(r.topVenue?.count, 2);
  assert.deepEqual(r.busiestMonth, { month: 3, events: 2 });
  assert.equal(r.rated, 1);
  assert.equal(r.averageRating, 4);
  const empty = yearInReview(past, 2022);
  assert.equal(empty.events, 0);
  assert.equal(empty.averageRating, undefined);
  assert.equal(empty.topArtist, undefined);
});

test('fun facts: first event, longest break, busiest stretch, acts per event', () => {
  const f = facts(past);
  assert.equal(f.first?.id, 'a');
  assert.equal(f.longestGap?.from.id, 'b');
  assert.equal(f.longestGap?.to.id, 'c');
  assert.equal(f.longestGap?.days, 803);
  assert.deepEqual(f.busiestStretch, { events: 2, from: '2021-03-01', to: '2021-03-20' });
  assert.deepEqual(f.actsPerEvent, { average: 1.7, events: 3 });
  assert.equal(facts([]).first, undefined);
});

test('All time counts shows, acts, venues, cities, years, rating and spend over events you went to', () => {
  const all = [...events, ev('priced', { startDate: '2024-02-02', venue: 'Pier 70', city: 'San Francisco', region: 'CA', ticketPrice: 80, seen: [act('Bonobo')] })];
  const t = allTime(all, '2026-10-21');
  assert.equal(t.events, 6, 'the show still ahead is left out');
  assert.equal(t.upcoming, 1);
  assert.equal(t.acts, 3);
  assert.equal(t.venues, 2, 'The Shrine is one venue however it is spelled');
  assert.equal(t.cities, 3);
  assert.equal(t.firstYear, 2021);
  assert.equal(t.lastYear, 2024);
  assert.equal(t.rated, 2);
  assert.equal(t.averageRating, 4.5);
  assert.equal(t.priced, 1);
  assert.equal(t.totalPrice, 80);
});

test('All time over nothing is all zeros with no rating, spend or years', () => {
  const t = allTime([], '2026-10-21');
  assert.deepEqual([t.events, t.acts, t.venues, t.cities, t.rated, t.priced], [0, 0, 0, 0, 0, 0]);
  assert.equal(t.averageRating, undefined);
  assert.equal(t.totalPrice, undefined);
  assert.equal(t.firstYear, undefined);
});

test('discovery rate: the share of each year acts that were new', () => {
  assert.deepEqual(discoveryByYear(past), [
    { year: 2021, acts: 2, newActs: 2, rate: 1 },
    { year: 2023, acts: 2, newActs: 1, rate: 0.5 },
  ]);
});

test('format mix counts each year by Format and keeps unset apart', () => {
  const labels: Record<string, string> = { a: 'Concert', b: 'Concert', c: 'Festival' };
  assert.deepEqual(formatMix(past, (e) => labels[e.id]), [
    { year: 2021, formats: [{ label: 'Concert', count: 2 }], unset: 0 },
    { year: 2023, formats: [{ label: 'Festival', count: 1 }], unset: 1 },
  ]);
});

test('loyalty counts acts seen again and the longest-followed act', () => {
  assert.deepEqual(loyalty(past), { acts: 3, returned: 2, longest: { key: 'bonobo', name: 'Bonobo', years: 2, from: 2021, to: 2023 } });
});

test('weather tally counts weather badges and events with weather', () => {
  const withW = ev('w', { startDate: '2024-01-01', weather: { place: 'X', latitude: 0, longitude: 0, days: [{ date: '2024-01-01' }], sourceUrl: '', checkedAt: '' } });
  const badges = new Map([['w', [{ id: 'rain' }, { id: 'cold' }]], ['a', [{ id: 'first_time' }]]]);
  assert.deepEqual(weatherTally([withW, ...past], badges), { withWeather: 1, rain: 1, hot: 0, cold: 1 });
});

test('formatMixDetailed preserves format keys and groups alongside unset counts', () => {
  const list = [
    ev('f1', { startDate: '2024-05-01', editionFormat: 'club_night' }),
    ev('f2', { startDate: '2024-06-01', editionFormat: 'club_night' }),
    ev('f3', { startDate: '2024-07-01', editionFormat: 'festival' }),
    ev('f4', { startDate: '2024-08-01' }),
    ev('f5', { name: 'Undated', editionFormat: 'concert' }),
  ];
  assert.deepEqual(formatMixDetailed(list), [
    {
      year: 2024,
      formats: [
        { key: 'club_night', label: 'Club night', group: 'nightlife', count: 2 },
        { key: 'festival', label: 'Festival', group: 'shows', count: 1 },
      ],
      unset: 1,
    },
  ]);
});

test('loyaltyDepth computes return tiers and longest-followed act timeline', () => {
  const list = [
    ev('l1', { startDate: '2018-04-01', seen: [act('Alpha'), act('Beta')] }),
    ev('l2', { startDate: '2019-04-01', seen: [act('Alpha'), act('Beta')] }),
    ev('l3', { startDate: '2021-04-01', seen: [act('Alpha'), act('Gamma')] }),
    ev('l4', { startDate: '2023-04-01', seen: [act('Alpha'), act('Gamma')] }),
    ev('l5', { startDate: '2025-04-01', seen: [act('Alpha'), act('Gamma'), act('Delta')] }),
  ];
  const res = loyaltyDepth(list);
  assert.equal(res.acts, 4);
  assert.equal(res.returned, 3);
  assert.deepEqual(res.tiers, { once: 1, twice: 1, threeToFour: 1, fivePlus: 1 });
  assert.deepEqual(res.longest, {
    key: 'alpha',
    name: 'Alpha',
    years: 7,
    from: 2018,
    to: 2025,
    times: 5,
    seenYears: [2018, 2019, 2021, 2023, 2025],
  });
});

test('settingMix derives setting from Format implied setting or venue setting without guessing', () => {
  const list = [
    ev('s1', { editionFormat: 'club_night' }), // implied indoor
    ev('s2', { editionFormat: 'rooftop' }), // implied rooftop
    ev('s3', { editionFormat: 'concert', venueSetting: 'outdoor' }), // venue outdoor
    ev('s4', { editionFormat: 'boat' }), // implied water
    ev('s5', { editionFormat: 'concert' }), // unknown
  ];
  assert.deepEqual(settingMix(list), {
    withSetting: 4,
    unset: 1,
    items: [
      { key: 'indoor', label: 'Indoor', count: 1 },
      { key: 'outdoor', label: 'Outdoor', count: 1 },
      { key: 'rooftop', label: 'Rooftop', count: 1 },
      { key: 'water', label: 'On water', count: 1 },
    ],
  });
});

test('showRhythm credits multi-day show days for weekdays and includes month-only events for months', () => {
  const list = [
    // Fri–Sun festival, all 3 days attended via range (2024-05-17 is Fri)
    ev('r1', { startDate: '2024-05-17', endDate: '2024-05-19' }),
    // Fri–Sun festival, only Sat & Sun attended explicitly
    ev('r2', { startDate: '2024-06-14', endDate: '2024-06-16', daysAttended: ['2024-06-15', '2024-06-16'] }),
    // Month-only event: counts in May months, never guesses a weekday
    ev('r3', { year: 2023, month: 5 }),
    // Undated event: contributes to neither
    ev('r4', { name: 'Mystery' }),
  ];
  const r = showRhythm(list);
  assert.equal(r.datedEvents, 2);
  assert.equal(r.showDays, 5);
  assert.deepEqual(
    r.weekdays.map((w) => [w.label, w.count]),
    [
      ['Mon', 0],
      ['Tue', 0],
      ['Wed', 0],
      ['Thu', 0],
      ['Fri', 1],
      ['Sat', 2],
      ['Sun', 2],
    ],
  );
  assert.equal(r.monthEvents, 3);
  assert.equal(r.months[4].count, 2, 'May has 2 events (r1 + month-only r3)');
  assert.equal(r.months[5].count, 1, 'June has 1 event (r2)');
});

test('habitTally counts earned behavioral badges sorted by frequency', () => {
  const list = [ev('h1', {}), ev('h2', {}), ev('h3', {}), ev('h4', {})];
  const badges = new Map([
    ['h1', [{ id: 'weeknight' }, { id: 'marathon' }, { id: 'first_time' }]],
    ['h2', [{ id: 'weeknight' }, { id: 'b2b' }]],
    ['h3', [{ id: 'marathon' }, { id: 'sunrise' }]],
    ['h4', [{ id: 'weeknight' }]],
  ]);
  assert.deepEqual(habitTally(list, badges), {
    totalEvents: 4,
    items: [
      { id: 'weeknight', count: 3, share: 0.75 },
      { id: 'marathon', count: 2, share: 0.5 },
      { id: 'b2b', count: 1, share: 0.25 },
      { id: 'sunrise', count: 1, share: 0.25 },
    ],
  });
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LoggedEvent } from '../src/server/events/types.ts';
import {
  actsInOrder,
  applyWherePatch,
  EMPTY_FILTERS,
  eventYearMonth,
  filterEvents,
  filterOptions,
  filtersFromQuery,
  filtersToQuery,
  groupEventsByYearMonth,
  needsOf,
  nextSort,
  summarize,
  tableDate,
  TableFilters,
  todayLineIndex,
  whereOptions,
} from '../src/services/table.ts';

const ev = (id: string, patch: Partial<LoggedEvent>): LoggedEvent => ({
  id,
  input: patch.name ?? id,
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

const events = [
  ev('a', {
    name: 'Porter Robinson',
    startDate: '2024-10-05',
    venue: 'Greek Theatre',
    city: 'Los Angeles, CA',
    seen: [{ key: 'porter robinson', name: 'Porter Robinson', from: 'you' }],
    companions: ['Sam'],
    rating: 5,
    ticketPrice: 80,
  }),
  ev('b', {
    name: 'Coachella',
    startDate: '2023-04-14',
    endDate: '2023-04-16',
    city: 'Indio, CA',
    seen: [
      { key: 'porter robinson', name: 'Porter Robinson', from: 'lineup' },
      { key: 'fred again', name: 'Fred again..', from: 'lineup' },
    ],
    editionId: 'ed1',
    sources: { startDate: { sourceType: 'email', sourceUrl: 'https://mail.google.com/x' } },
  }),
  ev('c', { name: 'Some show', year: 2023, details: { status: 'choose', candidates: [], notes: [] } }),
  ev('d', { name: 'Mystery night', details: { status: 'needs_date', candidates: [], notes: [] } }),
];

const f = (patch: Partial<TableFilters>): TableFilters => ({ ...EMPTY_FILTERS, ...patch });
const ids = (list: LoggedEvent[]) => list.map((e) => e.id);

test('table sorts newest first by default, with undated events last', () => {
  assert.deepEqual(ids(filterEvents(events, EMPTY_FILTERS)), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids(filterEvents(events, f({ desc: false }))), ['c', 'b', 'a', 'd']);
  // Missing ratings sort last in both directions; they are gaps, not zeros.
  assert.deepEqual(ids(filterEvents(events, f({ sort: 'rating', desc: false }))).slice(0, 1), ['a']);
});

test('table search folds case and accents across acts, people and places', () => {
  assert.deepEqual(ids(filterEvents(events, f({ q: 'fred' }))), ['b']);
  assert.deepEqual(ids(filterEvents(events, f({ q: 'sam greek' }))), ['a']);
  assert.deepEqual(ids(filterEvents(events, f({ q: 'INDIO' }))), ['b']);
});

test('table filters by year, artist, rating and missing fields', () => {
  assert.deepEqual(ids(filterEvents(events, f({ yearFrom: 2023, yearTo: 2023 }))), ['b', 'c']);
  assert.deepEqual(ids(filterEvents(events, f({ artist: 'porter robinson' }))), ['a', 'b']);
  assert.deepEqual(ids(filterEvents(events, f({ minRating: 4 }))), ['a']);
  assert.deepEqual(ids(filterEvents(events, f({ has: { rating: 'no' } }))), ['b', 'c', 'd']);
  assert.deepEqual(ids(filterEvents(events, f({ has: { lineup: 'yes' } }))), ['b']);
  assert.deepEqual(ids(filterEvents(events, f({ origin: 'email' }))), ['b']);
  assert.deepEqual(ids(filterEvents(events, f({ origin: 'typed' }))), ['a', 'c', 'd']);
});

test('table needs filter matches the hints, including a lineup to review', () => {
  const lineups = { a: { jobId: 'j', status: 'needs_review' as const, actCount: 12 } };
  assert.equal(needsOf(events[3]), 'date');
  assert.equal(needsOf(events[2]), 'pick');
  assert.equal(needsOf(events[0], lineups.a), 'review');
  assert.equal(needsOf(events[1]), null);
  assert.deepEqual(ids(filterEvents(events, f({ needs: 'review' }), lineups)), ['a']);
});

test('table summary counts only what is set', () => {
  assert.deepEqual(summarize(events), {
    events: 4,
    acts: 2,
    venues: 1,
    firstYear: 2023,
    lastYear: 2024,
    rated: 1,
    averageRating: 5,
    priced: 1,
    totalPrice: 80,
    upcoming: 0,
    toConfirm: 0,
  });
  const empty = summarize([events[3]]);
  assert.equal(empty.averageRating, undefined);
  assert.equal(empty.firstYear, undefined);
  // Upcoming and unconfirmed events are counted apart, never in the figures.
  const planned = [
    ...events,
    ev('u', { startDate: '2026-12-01', attendance: 'planned', rating: 1, seen: [{ key: 'x', name: 'X', from: 'you' }] }),
    ev('p', { startDate: '2026-10-01', attendance: 'planned', venue: 'Shrine' }),
    ev('m', { startDate: '2026-09-01', attendance: 'missed', ticketPrice: 50 }),
  ];
  const s = summarize(planned, '2026-10-21');
  assert.equal(s.events, 4);
  assert.equal(s.acts, 2);
  assert.equal(s.venues, 1);
  assert.equal(s.averageRating, 5);
  assert.equal(s.totalPrice, 80);
  assert.equal(s.upcoming, 1);
  assert.equal(s.toConfirm, 1);
});

test('table pick lists come from your own log, most used first', () => {
  const o = filterOptions(events);
  assert.deepEqual(o.artists, [
    { key: 'porter robinson', name: 'Porter Robinson' },
    { key: 'fred again', name: 'Fred again..' },
  ]);
  assert.deepEqual(o.years, [2024, 2023]);
  assert.deepEqual(o.companions, ['Sam']);
});

test('table filters round-trip through the page address and ignore junk', () => {
  const filters = f({ q: 'porter', yearFrom: 2020, artist: 'porter robinson', has: { rating: 'no' }, needs: 'pick', sort: 'name', desc: false });
  const unset = { yearFrom: undefined, yearTo: undefined, minRating: undefined };
  assert.deepEqual(filtersFromQuery(filtersToQuery(filters)), { ...unset, ...filters });
  assert.equal(filtersToQuery(EMPTY_FILTERS), '');
  assert.deepEqual(filtersFromQuery('rating=9&needs=everything&sort=bogus&from=abc'), { ...EMPTY_FILTERS, ...unset });
});

test('a sort key cycles usual direction, then the other, then off', () => {
  let s: Pick<TableFilters, 'sort' | 'desc'> = { sort: 'date', desc: true };
  s = { ...s, ...nextSort(s, 'date') };
  assert.deepEqual(s, { sort: 'date', desc: false });
  s = { ...s, ...nextSort(s, 'date') };
  assert.deepEqual(s, { sort: 'none', desc: true });
  s = { ...s, ...nextSort(s, 'name') };
  assert.deepEqual(s, { sort: 'name', desc: false });
  s = { ...s, ...nextSort(s, 'rating') };
  assert.deepEqual(s, { sort: 'rating', desc: true });
});

test('order added lists the newest added first and the address says none', () => {
  const list = [
    { id: 'a', name: 'Alpha', startDate: '2024-01-01', createdAt: '2024-05-01T00:00:00Z', seen: [] },
    { id: 'b', name: 'Beta', startDate: '2020-01-01', createdAt: '2024-06-01T00:00:00Z', seen: [] },
  ] as unknown as LoggedEvent[];
  assert.deepEqual(ids(filterEvents(list, f({ sort: 'none' }))), ['b', 'a']);
  assert.equal(filtersToQuery(f({ sort: 'none' })), 'sort=none');
  assert.equal(filtersFromQuery('sort=none').sort, 'none');
});

test('table dates split into aligned parts and never fill what is missing', () => {
  assert.deepEqual(tableDate({ startDate: '2024-10-05' }), { day: '5', month: 'Oct', year: '2024', note: 'Sat' });
  assert.deepEqual(tableDate({ startDate: '2023-04-14', endDate: '2023-04-16' }), {
    day: '14',
    month: 'Apr',
    year: '2023',
    note: '3 days, to 16 Apr',
  });
  assert.deepEqual(tableDate({ startDate: '2024-12-30', endDate: '2025-01-01' })?.note, '3 days, to 1 Jan 2025');
  assert.deepEqual(tableDate({ startDate: '2024-06-01', endDate: '2024-06-01' })?.note, 'Sat');
  assert.deepEqual(tableDate({ year: 2024, month: 10 }), { month: 'Oct', year: '2024', note: 'Day not known' });
  assert.deepEqual(tableDate({ year: 2023 }), { year: '2023', note: 'Month not known' });
  assert.equal(tableDate({}), null);
});

test('table cells list headliners first, then your favourite set', () => {
  const act = (name: string, patch: Partial<LoggedEvent['seen'][number]> = {}) => ({ key: name, name, from: 'you' as const, ...patch });
  const order = actsInOrder([act('a'), act('b', { favourite: true }), act('c', { role: 'headliner' }), act('d')]);
  assert.deepEqual(
    order.map((s) => s.name),
    ['c', 'b', 'a', 'd'],
  );
});

test('format holds several values, and the format filter matches any of them', async () => {
  const { formatsOf, joinFormats } = await import('../src/services/format.ts');
  assert.deepEqual(formatsOf(' Club night, Rave ,, club night'), ['Club night', 'Rave']);
  assert.deepEqual(formatsOf(undefined), []);
  assert.equal(joinFormats(['Club night', 'Rave', 'rave']), 'Club night, Rave');
  assert.equal(joinFormats([]), null);
  // Filters and options read the shared edition Format (one per event), not the old personal note.
  const list = [ev('x', { format: 'Rave', editionFormat: 'club_night' }), ev('y', { editionFormat: 'club_night' }), ev('z', { editionFormat: 'rooftop' }), ev('w', { format: 'Rave' })];
  assert.deepEqual(ids(filterEvents(list, f({ format: 'club night', sort: 'name', desc: false }))), ['x', 'y']);
  assert.deepEqual(filterOptions(list).formats, ['Club night', 'Rooftop party']);
  assert.deepEqual(filterOptions(list).settings, ['Indoor', 'Rooftop']);
  assert.deepEqual(ids(filterEvents(list, f({ setting: 'rooftop' }))), ['z']);
});

test('order added: ties on createdAt are broken by id, newest first', () => {
  const list = [
    { id: 'a', name: 'A', startDate: '2026-01-01', createdAt: '2026-01-02T00:00:00Z', seen: [] },
    { id: 'c', name: 'C', startDate: '2026-01-01', createdAt: '2026-01-03T00:00:00Z', seen: [] },
    { id: 'b', name: 'B', startDate: '2026-01-01', createdAt: '2026-01-03T00:00:00Z', seen: [] },
  ] as unknown as LoggedEvent[];
  assert.deepEqual(ids(filterEvents(list, f({ sort: 'none' }))), ['c', 'b', 'a']);
});

test('today line indicator sits between future and past events when sorted by date', () => {
  const TODAY = '2026-10-21';
  const fut = ev('fut', { startDate: '2026-11-01' });
  const onToday = ev('today', { startDate: '2026-10-21' });
  const past = ev('past', { startDate: '2026-09-01' });
  const undated = ev('undated', {});

  // Newest first (desc: true): future -> Today line -> on-today -> past -> undated
  const descRows = [fut, onToday, past, undated];
  assert.equal(todayLineIndex(descRows, { sort: 'date', desc: true }, TODAY), 1);

  // Newest first with no on-today event: future -> Today line -> past
  assert.equal(todayLineIndex([fut, past], { sort: 'date', desc: true }, TODAY), 1);

  // Newest first with only past and undated: Today line sits at the top (0)
  assert.equal(todayLineIndex([past, undated], { sort: 'date', desc: true }, TODAY), 0);

  // Newest first with only future events: Today line sits at the end
  assert.equal(todayLineIndex([fut], { sort: 'date', desc: true }, TODAY), 1);

  // Newest first with future and undated: Today line sits before undated
  assert.equal(todayLineIndex([fut, undated], { sort: 'date', desc: true }, TODAY), 1);

  // Oldest first (desc: false): past -> on-today -> Today line -> future -> undated
  const ascRows = [past, onToday, fut, undated];
  assert.equal(todayLineIndex(ascRows, { sort: 'date', desc: false }, TODAY), 2);

  // Oldest first with only past events: Today line sits after past events
  assert.equal(todayLineIndex([past], { sort: 'date', desc: false }, TODAY), 1);
  assert.equal(todayLineIndex([past, undated], { sort: 'date', desc: false }, TODAY), 1);

  // Oldest first with only future events: Today line sits at the top (0)
  assert.equal(todayLineIndex([fut], { sort: 'date', desc: false }, TODAY), 0);
  assert.equal(todayLineIndex([fut, undated], { sort: 'date', desc: false }, TODAY), 0);

  // Only undated rows: no today line (-1)
  assert.equal(todayLineIndex([undated], { sort: 'date', desc: true }, TODAY), -1);

  // Sorted by another column or none: no today line (-1)
  assert.equal(todayLineIndex(descRows, { sort: 'name', desc: true }, TODAY), -1);
  assert.equal(todayLineIndex(descRows, { sort: 'none', desc: true }, TODAY), -1);

  // Year range excluding today's year: no today line (-1)
  assert.equal(todayLineIndex(descRows, { sort: 'date', desc: true, yearFrom: 2027 }, TODAY), -1);
  assert.equal(todayLineIndex(descRows, { sort: 'date', desc: true, yearTo: 2025 }, TODAY), -1);

  // Year range including today's year: today line shows
  assert.equal(todayLineIndex(descRows, { sort: 'date', desc: true, yearFrom: 2026, yearTo: 2026 }, TODAY), 1);
});

test("the table hides events you didn't go to until you ask for everything", () => {
  const list = [
    ev('went', { startDate: '2024-05-01' }),
    ev('missed', { startDate: '2024-06-01', attendance: 'missed' }),
    ev('ahead', { startDate: '2999-01-01', attendance: 'planned' }),
    ev('confirm', { startDate: '2024-07-01', attendance: 'planned' }),
  ];
  const ids = (f: Partial<TableFilters>) => filterEvents(list, { ...EMPTY_FILTERS, ...f }).map((e) => e.id).sort();
  assert.deepEqual(ids({}), ['ahead', 'confirm', 'went']);
  assert.deepEqual(ids({ went: 'all' }), ['ahead', 'confirm', 'missed', 'went']);
  assert.deepEqual(ids({ went: 'missed' }), ['missed']);
  assert.equal(filtersToQuery({ ...EMPTY_FILTERS, went: 'all' }), 'went=all');
  assert.equal(filtersFromQuery('went=all').went, 'all');
  assert.equal(filtersFromQuery('').went, 'any');
});

test('whereOptions cascades Country -> State -> City -> Venue and applyWherePatch clears incompatible children', () => {
  const list = [
    ev('a', { country: 'US', region: 'CA', city: 'Los Angeles', venue: 'LA Coliseum' }),
    ev('b', { country: 'US', region: 'NV', city: 'Las Vegas', venue: 'MGM Grand' }),
    ev('c', { country: 'CA', region: 'ON', city: 'Toronto', venue: 'Downsview Park' }),
  ];

  // Unselected parents leave all children available (bottom-up freedom)
  const all = whereOptions(list, { country: '', region: '', city: '' });
  assert.equal(all.countries.length, 2);
  assert.equal(all.regions.length, 3);
  assert.equal(all.cities.length, 3);
  assert.equal(all.venues.length, 3);

  // Picking country narrows states, cities, venues
  const inUs = whereOptions(list, { country: 'US', region: '', city: '' });
  assert.deepEqual(inUs.regions.sort(), ['CA', 'NV']);
  assert.deepEqual(inUs.venues.sort(), ['LA Coliseum', 'MGM Grand']);

  // Changing parent clears incompatible child selections
  const switched = applyWherePatch(
    list,
    { country: 'US', region: 'CA', city: 'Los Angeles, CA', venue: 'LA Coliseum' },
    { region: 'NV' },
  );
  assert.deepEqual(switched, { country: 'US', region: 'NV', city: '', venue: '' });

  // Keeping a compatible child preserves it
  const kept = applyWherePatch(
    list,
    { country: '', region: 'CA', city: 'Los Angeles, CA', venue: 'LA Coliseum' },
    { country: 'US' },
  );
  assert.deepEqual(kept, { country: 'US', region: 'CA', city: 'Los Angeles, CA', venue: 'LA Coliseum' });
});

test('eventYearMonth reads startDate first, then explicit year/month, keeping missing parts null', () => {
  assert.deepEqual(eventYearMonth({ startDate: '2026-10-24', year: 2025, month: 1 }), { year: 2026, month: 10 });
  assert.deepEqual(eventYearMonth({ year: 2024, month: 6 }), { year: 2024, month: 6 });
  assert.deepEqual(eventYearMonth({ year: 2024 }), { year: 2024, month: null });
  assert.deepEqual(eventYearMonth({ year: 2024, month: 13 }), { year: 2024, month: null });
  assert.deepEqual(eventYearMonth({}), { year: null, month: null });
});

test('groupEventsByYearMonth groups by Year then Month preserving sort order and handling partial dates', () => {
  const sample = [
    ev('oct-late', { name: 'Fred', startDate: '2026-10-24' }),
    ev('oct-early', { name: 'Portola', startDate: '2026-10-10' }),
    ev('aug', { name: 'Outside Lands', startDate: '2026-08-08' }),
    ev('partial-2024', { name: 'Ambient Night', year: 2024 }),
    ev('undated', { name: 'Mystery' }),
  ];

  const descGroups = groupEventsByYearMonth(sample);
  assert.deepEqual(
    descGroups.map((y) => ({
      label: y.label,
      count: y.count,
      months: y.months.map((m) => ({ label: m.label, ids: ids(m.events) })),
    })),
    [
      {
        label: '2026',
        count: 3,
        months: [
          { label: 'October', ids: ['oct-late', 'oct-early'] },
          { label: 'August', ids: ['aug'] },
        ],
      },
      {
        label: '2024',
        count: 1,
        months: [{ label: 'Month not known', ids: ['partial-2024'] }],
      },
      {
        label: 'No date yet',
        count: 1,
        months: [{ label: 'No date yet', ids: ['undated'] }],
      },
    ],
  );

  // Ascending date sort reverses group order automatically
  const ascRows = filterEvents(sample, f({ sort: 'date', desc: false }));
  const ascGroups = groupEventsByYearMonth(ascRows);
  assert.deepEqual(
    ascGroups.map((y) => ({
      label: y.label,
      months: y.months.map((m) => m.label),
    })),
    [
      { label: '2024', months: ['Month not known'] },
      { label: '2026', months: ['August', 'October'] },
      { label: 'No date yet', months: ['No date yet'] },
    ],
  );
});

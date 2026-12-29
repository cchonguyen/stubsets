import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LoggedEvent } from '../src/server/events/types.ts';
import type { MemberPortraitsResponse } from '../src/services/portraits.ts';
import {
  buildGigPosterModel,
  defaultPressForTheme,
  GIG_POSTER_PREFS_KEY,
  loadGigPosterPrefs,
  matchesPosterFilter,
  POSTER_PRESSES,
  posterFileName,
  saveGigPosterPrefs,
  type GigPosterOptions,
} from '../src/services/gigPoster.ts';

const TODAY = '2026-12-29';

function makeEvent(overrides: Partial<LoggedEvent> = {}): LoggedEvent {
  return {
    id: overrides.id ?? 'ev-1',
    input: overrides.input ?? 'Show',
    name: overrides.name ?? 'Test Show',
    sources: {},
    details: { status: 'none', candidates: [], notes: [] },
    seen: [],
    daysAttended: [],
    companions: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function baseOpts(overrides: Partial<GigPosterOptions> = {}): GigPosterOptions {
  return {
    template: 'swiss',
    ratio: '4:5',
    press: 'riso_classic',
    scope: { kind: 'year', year: 2026 },
    filter: 'all',
    highlightFavorites: true,
    proportionalScale: true,
    misregistrationPx: 2,
    showGrain: true,
    showPortrait: true,
    showLogos: true,
    shareSafe: true,
    ...overrides,
  };
}

test('empty set returns empty model and zero counts', () => {
  const model = buildGigPosterModel([], baseOpts(), { today: TODAY });
  assert.equal(model.empty, true);
  assert.equal(model.totals.shows, 0);
  assert.equal(model.tour.rows.length, 0);
  assert.equal(model.keepsake, undefined);
});

test('excludes upcoming, unconfirmed, and missed events and never counts surprise guests', () => {
  const events: LoggedEvent[] = [
    makeEvent({
      id: 'went-1',
      name: 'Club Night',
      startDate: '2026-03-15',
      seen: [
        {
          key: 'alpha',
          name: 'Alpha',
          from: 'you',
          guests: [{ key: 'surprise', name: 'Surprise Guest', from: 'you' }],
        },
      ],
    }),
    makeEvent({ id: 'upcoming-1', name: 'Future Show', startDate: '2027-02-01', attendance: 'planned' }),
    makeEvent({ id: 'missed-1', name: 'Skipped Show', startDate: '2026-04-01', attendance: 'missed' }),
    makeEvent({ id: 'confirm-1', name: 'Unconfirmed Show', startDate: '2026-05-01', attendance: 'planned' }),
  ];

  const model = buildGigPosterModel(events, baseOpts(), { today: TODAY });
  assert.equal(model.totals.shows, 1);
  assert.equal(model.totals.acts, 1);
  assert.deepEqual(
    model.swissArtists.map((a) => a.key),
    ['alpha'],
  );
});

test('adaptive density across sparse (4), typical (12), heavy (20), and overflow (38) years', () => {
  const makeN = (n: number) =>
    Array.from({ length: n }, (_, i) => {
      const month = String((i % 12) + 1).padStart(2, '0');
      const day = String(((i * 2) % 27) + 1).padStart(2, '0');
      return makeEvent({
        id: `ev-${i + 1}`,
        name: `Show ${i + 1}`,
        startDate: `2026-${month}-${day}`,
        city: 'Los Angeles',
        region: 'CA',
        venue: `Venue ${(i % 4) + 1}`,
        rating: i === 0 ? 5 : 4,
      });
    });

  const sparse = buildGigPosterModel(makeN(4), baseOpts({ template: 'tour', shareSafe: false }), { today: TODAY });
  assert.equal(sparse.density, 'sparse');
  assert.equal(sparse.tour.columns, 1);
  assert.equal(sparse.tour.rows.length, 4);
  assert.equal(sparse.tour.moreDates, 0);
  assert.equal(sparse.tour.rows.some((r) => r.fiveStar), true);

  const typical = buildGigPosterModel(makeN(12), baseOpts({ template: 'tour' }), { today: TODAY });
  assert.equal(typical.density, 'typical');
  assert.equal(typical.tour.columns, 1);
  assert.equal(typical.tour.rows.length, 12);

  const heavy = buildGigPosterModel(makeN(20), baseOpts({ template: 'tour', shareSafe: false }), { today: TODAY });
  assert.equal(heavy.density, 'heavy');
  assert.equal(heavy.tour.columns, 2);
  assert.equal(heavy.tour.rows.length, 20);
  // ★5 mark omitted in 2-column mode.
  assert.equal(heavy.tour.rows.some((r) => r.fiveStar), false);

  const overflow45 = buildGigPosterModel(makeN(38), baseOpts({ template: 'tour', ratio: '4:5' }), { today: TODAY });
  assert.equal(overflow45.density, 'overflow');
  assert.equal(overflow45.tour.columns, 2);
  assert.equal(overflow45.tour.rows.length, 30);
  assert.equal(overflow45.tour.moreDates, 8);

  const overflow916 = buildGigPosterModel(makeN(38), baseOpts({ template: 'tour', ratio: '9:16' }), { today: TODAY });
  assert.equal(overflow916.tour.rows.length, 38);
  assert.equal(overflow916.tour.moreDates, 0);
});

test('handles all 4 partial-date shapes in year and All-Time scopes', () => {
  const events: LoggedEvent[] = [
    makeEvent({ id: 'exact', name: 'Exact Show', startDate: '2026-05-10' }),
    makeEvent({ id: 'month-only', name: 'Month Show', year: 2026, month: 5 }),
    makeEvent({ id: 'year-only', name: 'Year Only Show', year: 2026 }),
    makeEvent({ id: 'undated', name: 'Undated Show' }),
  ];

  const yearModel = buildGigPosterModel(events, baseOpts({ scope: { kind: 'year', year: 2026 } }), { today: TODAY });
  assert.equal(yearModel.totals.shows, 3);
  assert.equal(yearModel.months[4].count, 2); // May has both exact and year+month
  assert.equal(yearModel.yearOnlyCount, 1);
  assert.equal(yearModel.undatedCount, 0);
  assert.deepEqual(
    yearModel.tour.rows.map((r) => [r.id, r.dateLabel]),
    [
      ['exact', 'MAY 10'],
      ['month-only', 'MAY'],
      ['year-only', 'YEAR ONLY'],
    ],
  );

  const allTime = buildGigPosterModel(events, baseOpts({ scope: { kind: 'all_time' } }), { today: TODAY });
  assert.equal(allTime.totals.shows, 4);
  assert.equal(allTime.yearOnlyCount, 1);
  assert.equal(allTime.undatedCount, 1);
  assert.equal(allTime.tour.rows[3].dateLabel, 'UNDATED');
});

test('filter predicates separate festivals, nightlife, and outdoor formats cleanly', () => {
  const fest = makeEvent({ id: 'f1', name: 'EDC', startDate: '2026-05-16', endDate: '2026-05-18', editionFormat: 'festival' });
  const camp = makeEvent({ id: 'f2', name: 'Camp', startDate: '2026-06-01', editionFormat: 'camping_festival' });
  const club = makeEvent({ id: 'c1', name: 'Sound Nightclub', startDate: '2026-07-01', editionFormat: 'club_night' });
  const afters = makeEvent({ id: 'c2', name: 'Afters', startDate: '2026-07-02', editionFormat: 'afterparty' });
  const rooftop = makeEvent({ id: 'o1', name: 'Rooftop', startDate: '2026-08-01', editionFormat: 'rooftop' });
  const pool = makeEvent({ id: 'o2', name: 'Pool Party', startDate: '2026-08-02', editionFormat: 'pool_party' });

  assert.equal(matchesPosterFilter(fest, 'festivals'), true);
  assert.equal(matchesPosterFilter(camp, 'festivals'), true);
  assert.equal(matchesPosterFilter(club, 'festivals'), false);
  assert.equal(matchesPosterFilter(club, 'nightlife'), true);
  assert.equal(matchesPosterFilter(afters, 'nightlife'), true);
  assert.equal(matchesPosterFilter(fest, 'nightlife'), false);
  // Outdoor party formats stay under All only.
  assert.equal(matchesPosterFilter(rooftop, 'nightlife'), false);
  assert.equal(matchesPosterFilter(pool, 'nightlife'), false);
  assert.equal(matchesPosterFilter(rooftop, 'festivals'), false);
  assert.equal(matchesPosterFilter(rooftop, 'all'), true);
});

test('artist ranking uses events.length with sets/favourite/headliner/alpha tie-breaks and flat 1x tier promotion', () => {
  const flatEvents: LoggedEvent[] = [
    makeEvent({
      id: 'e1',
      startDate: '2026-01-10',
      seen: [
        { key: 'zoe', name: 'Zoe', from: 'you' },
        { key: 'fav', name: 'Fav Act', from: 'you', favourite: true },
        { key: 'head', name: 'Head Act', from: 'you', role: 'headliner' },
        { key: 'double-set', name: 'Double Set', from: 'you' },
        { key: 'double-set', name: 'Double Set', from: 'you', b2b: ['zoe'] },
      ],
    }),
  ];

  const flatModel = buildGigPosterModel(flatEvents, baseOpts({ template: 'riso' }), { today: TODAY });
  // Double Set has 1 event but 2 sets, so ranks ahead of 1-event/1-set acts.
  assert.equal(flatModel.swissArtists[0].key, 'double-set');
  assert.equal(flatModel.swissArtists[0].count, 1);
  assert.equal(flatModel.swissArtists[0].sets, 2);
  // Flat 1x promotes favourite & headliner to Tier 1; others stay in Tier 2.
  assert.deepEqual(
    flatModel.riso.tier1.map((a) => a.key).sort(),
    ['fav', 'head'],
  );
  assert.deepEqual(
    flatModel.riso.tier2.map((a) => a.key).sort(),
    ['double-set', 'zoe'],
  );
  assert.equal(flatModel.riso.tier3.length, 0);
});

test('strict shareSafe PII redaction and vault/ciphertext guards in keepsake mode', () => {
  const events: LoggedEvent[] = [
    makeEvent({
      id: 'e1',
      startDate: '2026-03-01',
      rating: 5,
      companions: ['Alex', 'v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBB'],
      notes: 'Secret personal note',
      ticketPrice: 250,
      ticketCurrency: 'USD',
    }),
    makeEvent({
      id: 'e2',
      startDate: '2026-04-01',
      rating: 4,
      companions: ['Locked Person'],
      peopleLocked: true,
    }),
    makeEvent({
      id: 'e3',
      startDate: '2026-05-01',
      companions: ['Alex', 'Sam'],
    }),
  ];

  const safe = buildGigPosterModel(events, baseOpts({ shareSafe: true }), { today: TODAY });
  assert.equal(safe.keepsake, undefined);
  assert.equal(safe.tour.rows.some((r) => r.fiveStar), false);
  const serialized = JSON.stringify(safe);
  assert.equal(serialized.includes('Alex'), false);
  assert.equal(serialized.includes('Secret personal note'), false);
  assert.equal(serialized.includes('250'), false);

  const keepsake = buildGigPosterModel(events, baseOpts({ shareSafe: false }), { today: TODAY });
  assert.ok(keepsake.keepsake);
  assert.equal(keepsake.keepsake.avgRating, 4.5);
  assert.equal(keepsake.keepsake.ratedCount, 2);
  assert.deepEqual(keepsake.keepsake.topCrew, [
    { name: 'Alex', count: 2 },
    { name: 'Sam', count: 1 },
  ]);
  assert.equal(keepsake.tour.rows[0].fiveStar, true);
  assert.equal(JSON.stringify(keepsake).includes('Locked Person'), false);
  assert.equal(JSON.stringify(keepsake).includes('BBBBBBBBBBBBBBBB'), false);
});

test('portrait resolution respects resolveArtistPortraits suppression, aliases, and sample mode', () => {
  const events: LoggedEvent[] = [
    makeEvent({
      id: 'e1',
      startDate: '2026-02-01',
      seen: [{ key: 'alias act', name: 'Alias Act', from: 'you' }],
    }),
  ];

  const withAlias: MemberPortraitsResponse = {
    portraits: {
      'real act': { artistKey: 'real act', status: 'ready', url96: '/portraits/a-96.webp', url256: '/portraits/a-256.webp', urlLg: '/portraits/a-640.webp' },
    },
    alterEgoOf: {},
    aliases: { 'alias act': 'Real Act' },
  };
  const resolved = buildGigPosterModel(events, baseOpts({ template: 'riso' }), { today: TODAY, portraits: withAlias });
  assert.equal(resolved.hasAvailablePortrait, true);
  assert.equal(resolved.portrait?.urlLg, '/portraits/a-640.webp');

  const suppressed: MemberPortraitsResponse = {
    portraits: {
      'alias act': { artistKey: 'alias act', status: 'suppressed' },
      'real act': { artistKey: 'real act', status: 'ready', url96: '/portraits/a-96.webp', url256: '/portraits/a-256.webp', urlLg: '/portraits/a-640.webp' },
    },
    alterEgoOf: {},
    aliases: { 'alias act': 'Real Act' },
  };
  const supModel = buildGigPosterModel(events, baseOpts({ template: 'riso' }), { today: TODAY, portraits: suppressed });
  assert.equal(supModel.hasAvailablePortrait, false);
  assert.equal(supModel.portrait, null);

  const sampleModel = buildGigPosterModel(events, baseOpts({ template: 'riso' }), {
    today: TODAY,
    portraits: withAlias,
    sampleMode: true,
  });
  assert.equal(sampleModel.hasAvailablePortrait, false);
  assert.equal(sampleModel.portrait, null);
});

test('festival logos pass logoTreatment through and suppress cleanly in sample mode', () => {
  const events: LoggedEvent[] = [
    makeEvent({
      id: 'f1',
      name: 'EDC Las Vegas 2026',
      seriesBrand: 'EDC',
      startDate: '2026-05-16',
      logoKey: 'logos/abc123-512.webp',
      logoWidth: 800,
      logoHeight: 300,
      logoTreatment: 'mono_dark',
    }),
    makeEvent({
      id: 'f2',
      name: 'Coachella 2026',
      seriesBrand: 'Coachella',
      startDate: '2026-04-12',
      logoKey: 'logos/def456-512.webp',
      logoWidth: 600,
      logoHeight: 200,
      logoTreatment: 'full_color',
    }),
  ];

  const live = buildGigPosterModel(events, baseOpts(), { today: TODAY });
  assert.equal(live.hasAvailableLogos, true);
  assert.equal(live.logos.length, 2);
  assert.equal(live.logos.find((l) => l.logoKey === 'logos/abc123-512.webp')?.treatment, 'mono_dark');
  assert.equal(live.logos.find((l) => l.logoKey === 'logos/def456-512.webp')?.treatment, 'full_color');

  const demo = buildGigPosterModel(events, baseOpts(), { today: TODAY, sampleMode: true });
  assert.equal(demo.hasAvailableLogos, false);
  assert.equal(demo.logos.length, 0);
});

test('press auto-seeding, persistence (never persisting shareSafe), contrast token, and filenames', () => {
  assert.equal(defaultPressForTheme({ stubStyle: 'thermal', resolvedTheme: 'dark' }), 'thermal_ink');
  assert.equal(defaultPressForTheme({ stubStyle: 'riso', resolvedTheme: 'dark' }), 'riso_classic');
  assert.equal(defaultPressForTheme({ stubStyle: 'original', resolvedTheme: 'light' }), 'hatch_ochre');
  assert.equal(defaultPressForTheme({ stubStyle: 'original', resolvedTheme: 'dark' }), 'stubsets_native');
  assert.equal(defaultPressForTheme({ stubStyle: 'original', themeMode: 'system', systemLight: true }), 'hatch_ochre');

  const risoPress = POSTER_PRESSES.find((p) => p.id === 'riso_classic');
  assert.equal(risoPress?.spot2, '#C81463');

  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
  saveGigPosterPrefs(
    {
      template: 'tour',
      press: 'acid_club',
      ratio: '9:16',
      showGrain: false,
      showPortrait: false,
      showLogos: true,
    },
    mockStorage,
  );
  const raw = store.get(GIG_POSTER_PREFS_KEY) ?? '';
  assert.equal(raw.includes('shareSafe'), false);
  assert.deepEqual(loadGigPosterPrefs(mockStorage), {
    template: 'tour',
    press: 'acid_club',
    ratio: '9:16',
    showGrain: false,
    showPortrait: false,
    showLogos: true,
  });

  assert.equal(posterFileName({ kind: 'year', year: 2026 }, 'riso', '4:5'), 'stubsets-2026-riso-4x5.png');
  assert.equal(posterFileName({ kind: 'all_time' }, 'swiss', '9:16'), 'stubsets-all-time-swiss-9x16.png');
});

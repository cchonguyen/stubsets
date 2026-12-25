import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import { eventScale } from '../src/server/events/scale.ts';
import { resetEventOverrides, resolveEvent } from '../src/server/events/inherit.ts';
import { eventsRouter } from '../src/server/events/routes.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { suggestEditionMatches } from '../src/server/lineup/store/types.ts';
import { tourStopLabel } from '../src/server/tours/nightName.ts';
import { badgesFor } from '../src/services/badges.ts';
import { seriesStreak } from '../src/services/insights.ts';
import { editionTitle, eventTitle, seriesList } from '../src/services/series.ts';
import { tourFollowerCard } from '../src/services/spotlight.ts';
import { seriesStats } from '../src/services/stats.ts';
import type { LoggedEvent } from '../src/server/events/types.ts';
import type { Edition } from '../src/server/lineup/types.ts';

const NOW = new Date('2026-12-25T00:00:00.000Z');
const TODAY = '2026-12-25';

const ev = (over: Partial<LoggedEvent> = {}): LoggedEvent => ({
  id: 'ev1',
  input: 'EDC Las Vegas 2025',
  name: 'EDC Las Vegas',
  year: 2025,
  startDate: '2025-05-16',
  city: 'Las Vegas',
  region: 'NV',
  country: 'United States',
  sources: {},
  details: { status: 'matched', candidates: [], notes: [] },
  seen: [],
  daysAttended: [],
  companions: [],
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
  ...over,
});

const ed = (over: Partial<Edition> = {}): Edition => ({
  id: 'ed1',
  key: 'edc-las-vegas/2025',
  year: 2025,
  name: 'EDC Las Vegas',
  startDate: '2025-05-16',
  city: 'Las Vegas',
  region: 'NV',
  country: 'United States',
  seriesSlug: 'edc-las-vegas',
  seriesName: 'EDC Las Vegas',
  seriesKind: 'festival',
  status: 'verified',
  performances: [],
  updatedAt: NOW.toISOString(),
  ...over,
});

test('side-event formats are excluded from festival and tour rollup metrics', () => {
  const main2024 = ev({ id: 'm24', startDate: '2024-05-17', year: 2024, series: 'EDC Las Vegas', seriesSlug: 'edc-las-vegas', seriesKind: 'festival', refs: { venueId: null, placeId: null, seriesId: 's-edc', companionIds: [] } });
  const after2025 = ev({ id: 'ap25', startDate: '2025-05-16', year: 2025, series: 'EDC Las Vegas', seriesSlug: 'edc-las-vegas', seriesKind: 'festival', editionFormat: 'afterparty', editionSubtitle: 'Pool Party', refs: { venueId: null, placeId: null, seriesId: 's-edc', companionIds: [] } });
  const pool2025 = ev({ id: 'pp25', startDate: '2025-05-17', year: 2025, series: 'EDC Las Vegas', seriesSlug: 'edc-las-vegas', seriesKind: 'festival', editionFormat: 'pool_party', refs: { venueId: null, placeId: null, seriesId: 's-edc', companionIds: [] } });
  const day2025 = ev({ id: 'dp25', startDate: '2025-05-18', year: 2025, series: 'EDC Las Vegas', seriesSlug: 'edc-las-vegas', seriesKind: 'festival', editionFormat: 'day_party', refs: { venueId: null, placeId: null, seriesId: 's-edc', companionIds: [] } });
  const club2025 = ev({ id: 'cn25', startDate: '2025-05-19', year: 2025, series: 'EDC Las Vegas', seriesSlug: 'edc-las-vegas', seriesKind: 'festival', editionFormat: 'club_night', refs: { venueId: null, placeId: null, seriesId: 's-edc', companionIds: [] } });

  // User override still wins over side-event rule.
  assert.equal(eventScale(after2025).kind, 'concert');
  assert.equal(eventScale({ ...after2025, kind: 'festival' }).kind, 'festival');

  const all = [main2024, after2025, pool2025, day2025, club2025];
  assert.deepEqual(seriesStats(all).map((s) => ({ name: s.name, editions: s.editions, years: s.years })), [
    { name: 'EDC Las Vegas', editions: 1, years: [2024] },
  ]);
  assert.deepEqual(seriesStreak(all, 's-edc').years, [2024]);
  assert.deepEqual(seriesList(all).map((g) => g.events.length), [1]);

  const sideOnlyBadges = badgesFor([after2025], { today: TODAY }).get('ap25') ?? [];
  assert.ok(!sideOnlyBadges.some((b) => b.id === 'first_festival'));

  const tourMain = ev({ id: 't1', startDate: '2026-06-01', year: 2026, series: 'John Summit: CTRL ESCAPE', seriesSlug: 'ctrl-escape', seriesKind: 'concert' });
  const tourAfter = ev({ id: 't2', startDate: '2026-06-01', year: 2026, series: 'John Summit: CTRL ESCAPE', seriesSlug: 'ctrl-escape', seriesKind: 'concert', editionFormat: 'afterparty' });
  assert.equal(tourFollowerCard([tourMain, tourAfter], TODAY), null);
  const tBadges = badgesFor([tourMain, tourAfter], { today: TODAY }).get('t1') ?? [];
  assert.ok(!tBadges.some((b) => b.id === 'tour_multi_stop'));
});

test('tourStopLabel numbers only non-cancelled consecutive stops within <= 4 days and isolates side events', () => {
  const siblings = [
    { id: 'c1', city: 'Los Angeles', startDate: '2026-01-27', cancelled: true },
    { id: 's1', city: 'Los Angeles', startDate: '2026-01-28' },
    { id: 's2', city: 'Los Angeles', startDate: '2026-01-30' },
    { id: 'ap1', city: 'Los Angeles', startDate: '2026-01-30', format: 'afterparty' },
    { id: 'far', city: 'Los Angeles', startDate: '2026-02-10' },
  ];
  assert.equal(tourStopLabel(siblings[0], siblings), 'Los Angeles');
  assert.equal(tourStopLabel(siblings[1], siblings), 'Los Angeles Day 1');
  assert.equal(tourStopLabel(siblings[2], siblings), 'Los Angeles Day 2');
  assert.equal(tourStopLabel(siblings[3], siblings), 'Los Angeles Afterparty');
  assert.equal(tourStopLabel(siblings[4], siblings), 'Los Angeles');
});

test('eventTitle and editionTitle format tour city/Day N, festival themes, and side-event subtitles dynamically', () => {
  const tourEd = ed({
    id: 't1',
    name: 'CTRL ESCAPE',
    seriesSlug: 'ctrl-escape',
    seriesName: 'John Summit: CTRL ESCAPE',
    seriesKind: 'tour',
    seriesQualifier: 'CTRL ESCAPE',
    seriesArtistKeys: ['john summit'],
    city: 'Los Angeles',
    startDate: '2026-01-28',
  });
  const siblings = new Map([
    [
      'ctrl-escape',
      [
        { id: 't1', city: 'Los Angeles', startDate: '2026-01-28' },
        { id: 't2', city: 'Los Angeles', startDate: '2026-01-29' },
      ],
    ],
  ]);
  const resolvedTour = resolveEvent(ev({ id: 'ev-t1', editionId: 't1', name: 'CTRL ESCAPE' }), tourEd, undefined, siblings);
  assert.equal(resolvedTour.tourStop, 'Los Angeles Day 1');
  assert.equal(eventTitle(resolvedTour), 'John Summit: CTRL ESCAPE – Los Angeles Day 1');
  assert.equal(editionTitle(tourEd, undefined, siblings.get('ctrl-escape')), 'John Summit: CTRL ESCAPE – Los Angeles Day 1');

  const festTheme = ed({ id: 'ft', seriesSlug: 'tomorrowland-belgium', seriesName: 'Tomorrowland Belgium', name: 'Tomorrowland Belgium', subtitle: 'Orbyz', year: 2025 });
  const resolvedTheme = resolveEvent(ev({ editionId: 'ft', name: 'Tomorrowland Belgium' }), festTheme);
  assert.equal(eventTitle(resolvedTheme), 'Tomorrowland Belgium 2025 · Orbyz');

  const festSide = ed({ id: 'fs', name: 'EDC Las Vegas', subtitle: 'Pool Party', format: 'pool_party', year: 2025 });
  const resolvedSide = resolveEvent(ev({ editionId: 'fs', name: 'EDC Las Vegas' }), festSide);
  assert.equal(eventTitle(resolvedSide), 'EDC Las Vegas 2025 – Pool Party');
  assert.equal(editionTitle(festSide), 'EDC Las Vegas 2025 – Pool Party');
});

test('suggestEditionMatches and FileLineupStore.suggestEditions index city, subtitle, aliases, brand, and venue aliases', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pass1-suggest-'));
  try {
    const store = new FileLineupStore(dir);
    await store.upsertSeries({
      slug: 'tomorrowland-belgium',
      name: 'Tomorrowland Belgium',
      brand: 'Tomorrowland',
      aliases: ['TML Boom'],
      kind: 'festival',
      city: 'Boom',
      country: 'Belgium',
    });
    const venue = await store.upsertVenue({
      name: 'Kia Forum',
      city: 'Inglewood',
      region: 'CA',
      country: 'United States',
    });
    await store.addVenueAlias(venue.id, 'The Fabulous Forum', 'manual');
    await store.upsertEdition(
      ed({
        id: 'tml-25',
        seriesSlug: 'tomorrowland-belgium',
        name: 'Tomorrowland Belgium',
        subtitle: 'Orbyz',
        city: 'Boom',
        venueId: venue.id,
        year: 2025,
      }),
    );

    assert.deepEqual((await store.suggestEditions('orbyz', { excludeIds: [], limit: 8 })).map((s) => s.id), ['tml-25']);
    assert.deepEqual((await store.suggestEditions('boom', { excludeIds: [], limit: 8 })).map((s) => s.id), ['tml-25']);
    assert.deepEqual((await store.suggestEditions('fabulous', { excludeIds: [], limit: 8 })).map((s) => s.id), ['tml-25']);

    const pure = suggestEditionMatches(
      [{ ...ed({ id: 'tml-25', subtitle: 'Orbyz', city: 'Boom', seriesBrand: 'Tomorrowland', seriesAliases: ['TML Boom'] }), venueAliases: ['the fabulous forum'] }],
      'fabulous',
      { excludeIds: [], limit: 8 },
    );
    assert.deepEqual(pure.map((s) => s.id), ['tml-25']);
    assert.equal(pure[0].subtitle, 'Orbyz');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resetEventOverrides and POST /api/events/:id/reset-canon clear overrides and restore canonical series', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pass1-reset-'));
  try {
    const store = new FileLineupStore(dir);
    await store.upsertSeries({ slug: 'edc-las-vegas', name: 'EDC Las Vegas', kind: 'festival' });
    await store.upsertEdition(ed({ id: 'ed-edc', name: 'EDC Las Vegas', seriesSlug: 'edc-las-vegas', year: 2025 }));
    await store.putEvent(
      ev({
        id: 'ev-over',
        editionId: 'ed-edc',
        name: 'Custom Name',
        series: 'My Custom Series',
        seriesSlug: 'wrong-slug',
        overrides: { name: 'Custom Name', series: 'My Custom Series' },
      }),
    );

    const direct = resetEventOverrides(
      (await store.getEvent('ev-over'))!,
      await store.getEdition('ed-edc'),
      NOW,
    );
    assert.deepEqual(direct.overrides, {});
    assert.equal(direct.seriesSlug, 'edc-las-vegas');

    const app = express();
    app.use(express.json());
    app.use('/api', eventsRouter({ store, now: () => NOW } as any, { kick: () => undefined }));
    const res = await dispatch(app, { method: 'POST', url: '/api/events/ev-over/reset-canon' });
    assert.equal(res.status, 200);
    const body = res.json<{ event: LoggedEvent }>();
    assert.equal(body.event.name, 'EDC Las Vegas');
    assert.equal(body.event.series, 'EDC Las Vegas');
    assert.equal(body.event.seriesSlug, 'edc-las-vegas');
    assert.deepEqual(body.event.overrides, {});
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

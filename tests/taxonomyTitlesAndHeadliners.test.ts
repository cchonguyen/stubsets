import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveEvent } from '../src/server/events/inherit';
import type { LoggedEvent } from '../src/server/events/types';
import type { Edition } from '../src/server/lineup/types';
import { eventTitle, seriesDisplayName, stripRedundantLead } from '../src/services/series';
import { ticketLines } from '../src/services/ticket';

const baseEvent = (over: Partial<LoggedEvent> = {}): LoggedEvent => ({
  id: 'ev1',
  input: 'CTRL ESCAPE',
  name: 'CTRL ESCAPE – Los Angeles',
  year: 2025,
  startDate: '2025-11-15',
  editionId: 'ed1',
  sources: {},
  details: { status: 'matched', candidates: [], notes: [] },
  seen: [],
  daysAttended: [],
  companions: [],
  createdAt: '2025-11-16T00:00:00Z',
  updatedAt: '2025-11-16T00:00:00Z',
  ...over,
});

const baseEdition = (over: Partial<Edition> = {}): Edition => ({
  id: 'ed1',
  key: 'ctrl-escape/2025',
  seriesSlug: 'ctrl-escape',
  seriesName: 'John Summit: CTRL ESCAPE',
  seriesKind: 'tour',
  seriesQualifier: 'CTRL ESCAPE',
  seriesArtistKeys: ['john summit'],
  year: 2025,
  name: 'CTRL ESCAPE – Los Angeles',
  startDate: '2025-11-15',
  status: 'verified',
  performances: [],
  updatedAt: '2025-11-16T00:00:00Z',
  ...over,
});

test('stripRedundantLead removes repeated leading artist/brand from tour qualifiers', () => {
  assert.equal(stripRedundantLead('Martin Garrix Americas Tour', 'Martin Garrix'), 'Americas Tour');
  assert.equal(stripRedundantLead('Martin Garrix: Americas Tour', 'Martin Garrix'), 'Americas Tour');
  assert.equal(stripRedundantLead('CTRL ESCAPE', 'John Summit'), 'CTRL ESCAPE');
  assert.equal(stripRedundantLead('Martin Garrix', 'Martin Garrix'), '');
  assert.equal(
    seriesDisplayName({ name: 'Martin Garrix: Martin Garrix Americas Tour', brand: 'Martin Garrix', qualifier: 'Martin Garrix Americas Tour', kind: 'tour' }),
    'Martin Garrix: Americas Tour',
  );
});

test('eventTitle omits trailing year on shared tours and keeps year on festivals', () => {
  const tour = resolveEvent(baseEvent(), baseEdition());
  assert.equal(eventTitle(tour), 'John Summit: CTRL ESCAPE');

  const fest = resolveEvent(
    baseEvent({ name: 'EDC Las Vegas 2025' }),
    baseEdition({
      seriesSlug: 'edc-las-vegas',
      seriesName: 'EDC Las Vegas',
      seriesBrand: 'EDC',
      seriesQualifier: 'Las Vegas',
      seriesKind: 'festival',
      seriesArtistKeys: undefined,
      name: 'EDC Las Vegas 2025',
    }),
  );
  assert.equal(eventTitle(fest), 'EDC Las Vegas 2025');
});

test('structural headliner inheritance marks tour series artists as headliner and others as support', () => {
  const ev = baseEvent({
    seen: [
      { key: 'john summit', name: 'John Summit', from: 'you' },
      { key: 'max styler', name: 'Max Styler', from: 'you' },
    ],
  });
  const resolved = resolveEvent(ev, baseEdition());
  assert.equal(resolved.seen[0].role, 'headliner');
  assert.equal(resolved.seen[1].role, 'support');
});

test('structural headliner inheritance on artist-curated brand marks curating artist as headliner and keeps other acts neutral', () => {
  const ev = baseEvent({
    name: 'Zedd in the Park 2026',
    seen: [
      { key: 'zedd', name: 'Zedd', from: 'you' },
      { key: 'knock2', name: 'Knock2', from: 'you' },
    ],
  });
  const ed = baseEdition({
    seriesSlug: 'zedd-in-the-park',
    seriesName: 'Zedd in the Park',
    seriesBrand: 'Zedd in the Park',
    seriesKind: 'festival',
    seriesArtistKeys: undefined,
    seriesBrandArtistKeys: ['zedd'],
  });
  const resolved = resolveEvent(ev, ed);
  assert.equal(resolved.seen[0].role, 'headliner');
  assert.equal(resolved.seen[1].role, undefined);
});

test('explicit user role and explicit source billing always override structural inheritance', () => {
  const ev = baseEvent({
    seen: [
      { key: 'john summit', name: 'John Summit', role: 'support', from: 'you' },
      { key: 'max styler', name: 'Max Styler', role: 'headliner', from: 'you' },
    ],
  });
  const resolved = resolveEvent(ev, baseEdition());
  assert.equal(resolved.seen[0].role, 'support');
  assert.equal(resolved.seen[1].role, 'headliner');
});

test('ticketLines follows event taxonomy: festivals always show festival title big; artist tours show headliner big + concise tour name below; brand tours show brand big', () => {
  // Festival with only 1 seen act still puts Festival Name in the big headline
  const fest = ticketLines('EDC Las Vegas 2025', [{ name: 'John Summit', role: 'headliner' }], { kind: 'festival', seriesBrand: 'EDC' });
  assert.equal(fest.bigIsEvent, true);
  assert.deepEqual(fest.big, ['EDC Las Vegas 2025']);
  assert.deepEqual(fest.small, ['John Summit']);

  // Artist tour puts Headliner big and concise tour qualifier below (no repeated artist name)
  const tour = ticketLines(
    'John Summit: CTRL ESCAPE',
    [
      { name: 'John Summit', role: 'headliner' },
      { name: 'Max Styler', role: 'support' },
    ],
    { kind: 'concert', seriesQualifier: 'CTRL ESCAPE', seriesArtistKeys: ['john summit'] },
  );
  assert.equal(tour.bigIsEvent, false);
  assert.deepEqual(tour.big, ['John Summit']);
  assert.equal(tour.showEventLine, true);
  assert.equal(tour.eventLine, 'CTRL ESCAPE');
  assert.deepEqual(tour.small, ['Max Styler']);

  // Brand/Label tour (e.g. Ophelia Records Pop-Up) puts Brand/Tour big
  const brandTour = ticketLines(
    'Ophelia Records Pop-Up',
    [{ name: 'Seven Lions', role: 'headliner' }],
    { kind: 'concert', seriesBrand: 'Ophelia Records' },
  );
  assert.equal(brandTour.bigIsEvent, true);
  assert.deepEqual(brandTour.big, ['Ophelia Records Pop-Up']);
  assert.deepEqual(brandTour.small, ['Seven Lions']);
});

test('edition.artistKeys follows precedence ladder and keeps non-matching acts neutral (non-demotion)', async () => {
  const { artistSummaries } = await import('../src/services/artists.ts');
  const standaloneEd = baseEdition({
    seriesSlug: undefined,
    seriesName: undefined,
    seriesKind: undefined,
    seriesQualifier: undefined,
    seriesArtistKeys: undefined,
    name: 'Vegas Residency – Las Vegas',
    artistKeys: ['zedd'],
    performances: [
      { artistKey: 'zedd', name: 'Zedd', days: [], stages: [], status: 'billed', confidence: 1, sources: [] },
      { artistKey: 'madeon', name: 'Madeon', days: [], stages: [], status: 'billed', confidence: 1, sources: [] },
      { artistKey: 'joel corry', name: 'Joel Corry', days: [], stages: [], status: 'billed', billing: 'support', confidence: 1, sources: [] },
    ],
  });

  // 1. edition.artistKeys promotes Zedd to headliner, leaves co-headliner/B2B Madeon neutral (NOT support),
  //    and yields to explicit source billing (Joel Corry) and explicit user role.
  const ev = baseEvent({
    name: 'Vegas Residency – Las Vegas',
    seen: [
      { key: 'zedd', name: 'Zedd', from: 'you' },
      { key: 'madeon', name: 'Madeon', from: 'you' },
      { key: 'joel corry', name: 'Joel Corry', from: 'you' },
    ],
  });
  const resolved = resolveEvent(ev, standaloneEd);
  assert.deepEqual(resolved.editionArtistKeys, ['zedd']);
  assert.equal(resolved.seen[0].role, 'headliner');
  assert.equal(resolved.seen[1].role, undefined, 'non-matching act stays neutral, never demoted to support');
  assert.equal(resolved.seen[2].role, undefined, 'explicit source billing prevents structural override');

  // Ranking > Artists reflects Zedd as headliner cleanly
  const ranked = artistSummaries([resolved]);
  const zeddRow = ranked.find((a) => a.key === 'zedd');
  const madeonRow = ranked.find((a) => a.key === 'madeon');
  assert.equal(zeddRow?.headlined, 1);
  assert.equal(madeonRow?.headlined, 0);

  // 2. Explicit user role overrides edition.artistKeys
  const userOverride = resolveEvent(
    baseEvent({
      name: 'Vegas Residency – Las Vegas',
      seen: [{ key: 'zedd', name: 'Zedd', role: 'support', from: 'you' }],
    }),
    standaloneEd,
  );
  assert.equal(userOverride.seen[0].role, 'support');

  // 3. Festival and brand-precedence editions ignore edition.artistKeys
  const festResolved = resolveEvent(
    baseEvent({ name: 'Big Fest', seen: [{ key: 'zedd', name: 'Zedd', from: 'you' }] }),
    baseEdition({
      seriesSlug: 'big-fest',
      seriesKind: 'festival',
      seriesArtistKeys: undefined,
      artistKeys: ['zedd'],
    }),
  );
  assert.equal(festResolved.seen[0].role, undefined);

  const brandResolved = resolveEvent(
    baseEvent({ name: 'Ophelia Pop-Up', seen: [{ key: 'zedd', name: 'Zedd', from: 'you' }] }),
    baseEdition({
      seriesSlug: 'ophelia-popup',
      seriesBrand: 'Ophelia Records',
      seriesKind: 'tour',
      seriesArtistKeys: undefined,
      artistKeys: ['zedd'],
    }),
  );
  assert.equal(brandResolved.seen[0].role, undefined);
});

test('Stage-1-only standalone concerts surface editionArtistKeys in eventTitle and ticketLines while festivals/brands ignore them', () => {
  // Stage-1-only standalone concert with 0 seen acts / 0 performances
  const stage1 = resolveEvent(
    baseEvent({ name: 'Vegas Residency', seen: [] }),
    baseEdition({
      seriesSlug: undefined,
      seriesName: undefined,
      seriesKind: undefined,
      seriesQualifier: undefined,
      seriesArtistKeys: undefined,
      name: 'Vegas Residency',
      artistKeys: ['zedd'],
      performances: [],
    }),
  );
  assert.equal(eventTitle(stage1), 'Zedd - Vegas Residency');

  const lines = ticketLines('Vegas Residency', [], { kind: 'concert', editionArtistKeys: ['zedd'] });
  assert.equal(lines.bigIsEvent, false);
  assert.deepEqual(lines.big, ['Zedd']);
  assert.equal(lines.showEventLine, true);
  assert.equal(lines.eventLine, 'Vegas Residency');
  assert.equal(lines.askWhoSaw, true);

  // When event name already matches artist key, avoid duplicate title and preserve event casing
  const exact = ticketLines('MaRLo', [], { kind: 'concert', editionArtistKeys: ['marlo'] });
  assert.deepEqual(exact.big, ['MaRLo']);
  assert.equal(exact.showEventLine, false);

  // Festival and brand events ignore editionArtistKeys in ticketLines
  const festLines = ticketLines('EDC Las Vegas 2025', [], {
    kind: 'festival',
    format: 'festival',
    editionArtistKeys: ['martin garrix'],
  });
  assert.equal(festLines.bigIsEvent, true);
  assert.deepEqual(festLines.big, ['EDC Las Vegas 2025']);

  const brandLines = ticketLines('Ophelia Records Pop-Up', [], {
    kind: 'concert',
    seriesBrand: 'Ophelia Records',
    editionArtistKeys: ['seven lions'],
  });
  assert.equal(brandLines.bigIsEvent, true);
  assert.deepEqual(brandLines.big, ['Ophelia Records Pop-Up']);
});

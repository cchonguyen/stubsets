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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { badgesFor } from '../src/services/badges';
import { spotlightCards, tourFollowerCard } from '../src/services/spotlight';
import type { LoggedEvent } from '../src/server/events/types';

const makeEvent = (over: Partial<LoggedEvent>): LoggedEvent => ({
  id: 'e1',
  input: 'CTRL ESCAPE',
  name: 'CTRL ESCAPE – Los Angeles',
  year: 2025,
  startDate: '2025-11-15',
  series: 'John Summit: CTRL ESCAPE',
  seriesSlug: 'ctrl-escape',
  seriesKind: 'concert',
  sources: {},
  details: { status: 'matched', candidates: [], notes: [] },
  seen: [{ key: 'john summit', name: 'John Summit', from: 'you' }],
  daysAttended: [],
  companions: [],
  createdAt: '2025-11-16T00:00:00Z',
  updatedAt: '2025-11-16T00:00:00Z',
  ...over,
});

test('badgesFor awards tour_multi_stop with stop position on 2+ attended tour stops and skips festivals or single stops', () => {
  const events: LoggedEvent[] = [
    makeEvent({ id: 'stop1', startDate: '2025-11-01', city: 'Los Angeles' }),
    makeEvent({ id: 'stop2', startDate: '2025-11-15', city: 'Chicago' }),
    makeEvent({ id: 'stop3', startDate: '2025-12-01', city: 'New York', attendance: 'planned' }),
    makeEvent({ id: 'solo', startDate: '2025-10-01', series: 'Other Tour', seriesSlug: 'other-tour' }),
    makeEvent({ id: 'fest1', startDate: '2024-05-17', series: 'EDC Las Vegas', seriesSlug: 'edc-lv', seriesKind: 'festival' }),
    makeEvent({ id: 'fest2', startDate: '2025-05-16', series: 'EDC Las Vegas', seriesSlug: 'edc-lv', seriesKind: 'festival' }),
  ];

  const map = badgesFor(events, { today: '2025-11-20' });
  const b1 = map.get('stop1')?.find((b) => b.id === 'tour_multi_stop');
  const b2 = map.get('stop2')?.find((b) => b.id === 'tour_multi_stop');
  assert.deepEqual(b1, { id: 'tour_multi_stop', label: 'Tour follower', count: 1, total: 2, series: 'John Summit: CTRL ESCAPE' });
  assert.deepEqual(b2, { id: 'tour_multi_stop', label: 'Tour follower', count: 2, total: 2, series: 'John Summit: CTRL ESCAPE' });

  // Planned stop is excluded, single-stop tour gets no badge, festivals get no tour badge.
  assert.equal(map.get('stop3'), undefined);
  assert.equal(map.get('solo')?.find((b) => b.id === 'tour_multi_stop'), undefined);
  assert.equal(map.get('fest2')?.find((b) => b.id === 'tour_multi_stop'), undefined);
});

test('tourFollowerCard and spotlightCards highlight the most-attended tour with distinct cities', () => {
  const events: LoggedEvent[] = [
    makeEvent({ id: 's1', startDate: '2025-11-01', city: 'Los Angeles, CA' }),
    makeEvent({ id: 's2', startDate: '2025-11-15', city: 'Chicago, IL' }),
    makeEvent({ id: 's3', startDate: '2025-11-20', city: 'Los Angeles, CA' }),
  ];
  const card = tourFollowerCard(events, '2025-12-01');
  assert.deepEqual(card, {
    series: 'John Summit: CTRL ESCAPE',
    stops: 3,
    cities: ['Los Angeles', 'Chicago'],
  });
  const all = spotlightCards({ events, byArtist: new Map(), today: '2025-12-01' });
  assert.ok(all.some((c) => c.kind === 'tourFollower' && c.data.stops === 3));
});

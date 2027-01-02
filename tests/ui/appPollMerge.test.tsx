import assert from 'node:assert/strict';
import test from 'node:test';
import type { LoggedEvent } from '../../src/server/events/types.ts';
import { mergeSlimEvents } from '../../src/services/checkDetails.ts';

function makeEvent(overrides: Partial<LoggedEvent> = {}): LoggedEvent {
  return {
    id: overrides.id ?? 'ev-1',
    input: 'Test Show',
    name: 'Test Show',
    companions: [],
    daysAttended: [],
    seen: [],
    sources: {},
    details: overrides.details ?? { status: 'choose', candidates: [], notes: [] },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: overrides.updatedAt ?? '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

test('mergeSlimEvents preserves hydrated candidates, notes, checkedAt, and nearMatches across slim polls', () => {
  const rich = makeEvent({
    id: 'ev-1',
    updatedAt: '2026-01-01T00:00:00Z',
    details: {
      status: 'choose',
      checkedAt: '2026-01-01T00:00:00Z',
      notes: ['Searched Ticketmaster'],
      candidates: [
        {
          id: 'c1',
          name: 'Rich Candidate',
          sources: [{ sourceType: 'ticketmaster', sourceUrl: 'https://tm.example/1', fields: ['venue'] }],
        },
      ],
      nearMatches: [
        {
          id: 'nm1',
          name: 'Near Match',
          sources: [{ sourceType: 'setlistfm', sourceUrl: 'https://sl.example/1', fields: ['startDate'] }],
        },
      ],
    },
  });

  const slimIncoming = makeEvent({
    id: 'ev-1',
    updatedAt: '2026-01-01T00:00:00Z',
    details: {
      status: 'choose',
      candidates: [],
      notes: [],
    },
  });

  const merged = mergeSlimEvents([rich], [slimIncoming]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].details.checkedAt, '2026-01-01T00:00:00Z');
  assert.deepEqual(merged[0].details.notes, ['Searched Ticketmaster']);
  assert.equal(merged[0].details.candidates.length, 1);
  assert.equal(merged[0].details.candidates[0].id, 'c1');
  assert.equal(merged[0].details.nearMatches?.length, 1);
  assert.equal(merged[0].details.nearMatches?.[0].id, 'nm1');
});

test('mergeSlimEvents accepts newer updatedAt or genuine status transitions from server', () => {
  const oldRich = makeEvent({
    id: 'ev-1',
    updatedAt: '2026-01-01T00:00:00Z',
    details: {
      status: 'pending',
      checkedAt: '2026-01-01T00:00:00Z',
      notes: ['Checking…'],
      candidates: [],
    },
  });

  const transitioned = makeEvent({
    id: 'ev-1',
    updatedAt: '2026-01-01T00:00:00Z',
    details: {
      status: 'choose',
      notes: ['Found 1'],
      candidates: [],
    },
  });
  const afterTransition = mergeSlimEvents([oldRich], [transitioned]);
  assert.equal(afterTransition[0].details.status, 'choose');
  assert.deepEqual(afterTransition[0].details.notes, ['Found 1']);

  const newerServer = makeEvent({
    id: 'ev-1',
    updatedAt: '2026-01-01T01:00:00Z',
    details: {
      status: 'pending',
      notes: [],
      candidates: [],
    },
  });
  const afterNewer = mergeSlimEvents([oldRich], [newerServer]);
  assert.deepEqual(afterNewer[0].details.notes, []);
});

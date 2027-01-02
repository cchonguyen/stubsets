import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { setupDomSuite } from '../helpers/domEnv.ts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { BundleApplyPayload, DetailCandidate } from '../../src/server/events/types.ts';
import {
  buildCandidatePickBundle,
  candidateCacheKey,
  CheckDetails,
  clearRetainedCandidates,
  EditionCheckStrip,
  initialFormatSelection,
  initialPerformerSelection,
} from '../../src/components/CheckDetails.tsx';

setupDomSuite(cleanup);

function makeCandidate(overrides: Partial<DetailCandidate> = {}): DetailCandidate {
  return {
    id: overrides.id ?? 'cand-1',
    name: overrides.name ?? 'Seven Lions at Red Rocks',
    startDate: overrides.startDate ?? '2025-10-12',
    venue: overrides.venue ?? 'Red Rocks Amphitheatre',
    city: overrides.city ?? 'Morrison',
    region: overrides.region ?? 'CO',
    country: overrides.country ?? 'US',
    sources: overrides.sources ?? [
      { sourceType: 'ticketmaster', sourceUrl: 'https://ticketmaster.example/1', fields: ['startDate', 'venue', 'city'] },
    ],
    origin: overrides.origin,
    ...overrides,
  };
}

test('4-state inferredFormat selection handles null, equal, conflict, and missing', () => {
  // 1. current null -> default_on (checked by default)
  const defaultOn = initialFormatSelection(null, { format: 'club_night', reason: 'Venue format' });
  assert.equal(defaultOn.mode, 'default_on');

  // 2. current === inferred -> confirmed (read-only, omitted from payload)
  const confirmed = initialFormatSelection('club_night', { format: 'club_night', reason: 'Venue format' });
  assert.equal(confirmed.mode, 'confirmed');

  // 3. current !== inferred -> conflict (unchecked by default until toggled)
  const conflict = initialFormatSelection('concert', { format: 'club_night', reason: 'Venue format' });
  assert.equal(conflict.mode, 'conflict');

  // 4. inferred null -> hidden
  assert.equal(initialFormatSelection('concert', null).mode, 'hidden');

  const cand = makeCandidate({ inferredFormat: { format: 'club_night', by: 'venue', reason: 'Venue format' } });
  const conflictBundle = buildCandidatePickBundle(cand, { eventFormat: 'concert' });
  assert.equal(conflictBundle.needsReview, true);
  assert.equal(conflictBundle.bundle.replaceFormat, undefined);
  assert.equal(conflictBundle.bundle.format, undefined);

  const defaultBundle = buildCandidatePickBundle(cand, { eventFormat: null });
  assert.equal(defaultBundle.bundle.format, 'club_night');
});

test('stagedPerformers chip defaults obey non-festival <=6 vs festival/>6, already-seen, and unmatched rules', () => {
  const acts = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      name: `Act ${i + 1}`,
      rawName: `Act ${i + 1}`,
      role: 'unknown' as const,
      artistKey: i < n - 1 ? `act-${i + 1}` : null, // last one unmatched
    }));

  const small = initialPerformerSelection(acts(4), ['act-1'], 'concert');
  assert.deepEqual(
    small.checked,
    ['act-2', 'act-3'],
    'small non-festival bill checks matched unseen acts only',
  );
  assert.equal(small.isFestivalBill, false);

  const large = initialPerformerSelection(acts(8), [], 'concert');
  assert.deepEqual(large.checked, [], '>6 acts defaults unchecked');
  assert.equal(large.isFestivalBill, true);

  const fest = initialPerformerSelection(acts(3), [], 'festival');
  assert.deepEqual(fest.checked, [], 'festival bill defaults unchecked');
  assert.equal(fest.isFestivalBill, true);
});

test('CheckDetails conflict format toggle sends replaceFormat: true only after user opt-in', () => {
  let picked: { id: string; bundle?: BundleApplyPayload } | null = null;
  const cand = makeCandidate({
    inferredFormat: { format: 'club_night', by: 'venue', reason: 'Venue default format' },
  });

  render(
    React.createElement(CheckDetails, {
      inline: true,
      busy: false,
      geminiBusy: false,
      checkedAt: '2026-12-01T00:00:00Z',
      status: 'choose',
      candidates: [cand],
      notes: [],
      lineupStatus: null,
      suggestions: [],
      eventId: 'ev-fmt-1',
      eventFormat: 'concert',
      onCheck: () => {},
      onGemini: () => {},
      onPick: (id, bundle) => {
        picked = { id, bundle };
      },
      onNone: () => {},
    }),
  );

  const checkbox = screen.getByRole('checkbox') as HTMLInputElement;
  assert.equal(checkbox.checked, false, 'conflict toggle starts unchecked');
  fireEvent.click(checkbox);
  assert.equal(checkbox.checked, true);

  const applyBtn = screen.getByRole('button', { name: /Apply/i });
  fireEvent.click(applyBtn);
  assert.ok(picked);
  assert.equal((picked as { id: string; bundle?: BundleApplyPayload }).bundle?.replaceFormat, true);
  assert.equal((picked as { id: string; bundle?: BundleApplyPayload }).bundle?.format, 'club_night');
});

test('CheckDetails retains Run 1 candidates across partial apply and clears on eventId change or clearRetainedCandidates', () => {
  const c1 = makeCandidate({ id: 'ret-1', name: 'Show One' });
  const c2 = makeCandidate({ id: 'ret-2', name: 'Show Two' });

  const { rerender } = render(
    React.createElement(CheckDetails, {
      inline: true,
      busy: false,
      geminiBusy: false,
      checkedAt: '2026-12-01T00:00:00Z',
      status: 'choose',
      candidates: [c1, c2],
      notes: [],
      lineupStatus: null,
      suggestions: [],
      eventId: 'ev-ret-1',
      eventName: 'Alpha Show',
      onCheck: () => {},
      onGemini: () => {},
      onPick: () => {},
      onNone: () => {},
    }),
  );
  assert.ok(screen.getByText('Show One'));
  assert.ok(screen.getByText('Show Two'));

  // Partial update drops candidates momentarily while still in choose -> retained Run 1 candidates remain visible.
  rerender(
    React.createElement(CheckDetails, {
      inline: true,
      busy: false,
      geminiBusy: false,
      checkedAt: '2026-12-01T00:00:00Z',
      status: 'choose',
      candidates: [],
      notes: [],
      lineupStatus: null,
      suggestions: [],
      eventId: 'ev-ret-1',
      eventName: 'Alpha Show',
      onCheck: () => {},
      onGemini: () => {},
      onPick: () => {},
      onNone: () => {},
    }),
  );
  assert.ok(screen.queryByText('Show One'), 'Run 1 candidate stays visible while retained');

  // Switching eventId invalidates cache view cleanly.
  rerender(
    React.createElement(CheckDetails, {
      inline: true,
      busy: false,
      geminiBusy: false,
      checkedAt: '2026-12-01T00:00:00Z',
      status: 'choose',
      candidates: [],
      notes: [],
      lineupStatus: null,
      suggestions: [],
      eventId: 'ev-ret-2',
      eventName: 'Beta Show',
      onCheck: () => {},
      onGemini: () => {},
      onPick: () => {},
      onNone: () => {},
    }),
  );
  assert.equal(screen.queryByText('Show One'), null, 'retained candidates never leak across events');

  assert.equal(candidateCacheKey('ev-ret-1', 'Alpha  Show'), 'ev-ret-1::alpha show');
  clearRetainedCandidates('ev-ret-1');

  // After explicit clearRetainedCandidates, remounting ev-ret-1 with empty list shows no stale candidates.
  rerender(
    React.createElement(CheckDetails, {
      inline: true,
      busy: false,
      geminiBusy: false,
      checkedAt: '2026-12-01T00:00:00Z',
      status: 'choose',
      candidates: [],
      notes: [],
      lineupStatus: null,
      suggestions: [],
      eventId: 'ev-ret-1',
      eventName: 'Alpha Show',
      onCheck: () => {},
      onGemini: () => {},
      onPick: () => {},
      onNone: () => {},
    }),
  );
  assert.equal(screen.queryByText('Show One'), null, 'clearRetainedCandidates wipes stale cache');
});

test('CheckDetails keeps Paste toggle accessible after "None of these" and renders Anchored to pill without "using " duplication', () => {
  const { rerender } = render(
    React.createElement(CheckDetails, {
      inline: true,
      busy: false,
      geminiBusy: false,
      checkedAt: '2026-12-01T00:00:00Z',
      status: 'choose',
      candidates: [makeCandidate({ id: 'c-anchor-1' })],
      notes: ['anchor: using Red Rocks 2025.'],
      lineupStatus: null,
      suggestions: [],
      eventId: 'ev-paste-1',
      eventName: 'Warehouse Night',
      eventYear: 2025,
      eventCity: 'Denver',
      onCheck: () => {},
      onGemini: () => {},
      onPick: () => {},
      onNone: () => {},
      onPasteText: async () => {},
    }),
  );

  // Check "Anchored to:" pill renders cleanly without "using " duplication.
  const anchorPill = screen.getByText(/Anchored to:/);
  assert.equal(anchorPill.textContent?.trim(), 'Anchored to: Red Rocks 2025');

  // Transition to resolved / empty after clicking "None of these".
  fireEvent.click(screen.getByRole('button', { name: /None of these/i }));
  clearRetainedCandidates('ev-paste-1');
  rerender(
    React.createElement(CheckDetails, {
      inline: true,
      busy: false,
      geminiBusy: false,
      checkedAt: '2026-12-01T00:00:00Z',
      status: 'resolved',
      candidates: [],
      notes: [],
      lineupStatus: null,
      suggestions: [],
      eventId: 'ev-paste-1',
      eventName: 'Warehouse Night',
      onCheck: () => {},
      onGemini: () => {},
      onPick: () => {},
      onNone: () => {},
      onPasteText: async () => {},
    }),
  );
  assert.ok(screen.getByRole('button', { name: /Paste event \/ ticket text/i }));
});

test('EditionCheckStrip announces checking via aria-live="polite" and disables Apply while pickBusy', () => {
  const { rerender } = render(
    React.createElement(EditionCheckStrip, {
      busy: true,
      pickBusy: false,
      status: 'pending',
      candidates: [],
      error: null,
      onPick: () => {},
      onJumpToSources: () => {},
    }),
  );
  const statusEl = screen.getByRole('status');
  assert.equal(statusEl.getAttribute('aria-live'), 'polite');
  assert.match(statusEl.textContent ?? '', /Checking sources/i);

  rerender(
    React.createElement(EditionCheckStrip, {
      busy: false,
      pickBusy: true,
      status: 'choose',
      candidates: [makeCandidate()],
      error: null,
      onPick: () => {},
      onJumpToSources: () => {},
    }),
  );
  const btn = screen.getByRole('button', { name: /Applying/i }) as HTMLButtonElement;
  assert.equal(btn.disabled, true);
});

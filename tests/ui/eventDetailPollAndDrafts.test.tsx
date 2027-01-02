import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { setupDomSuite } from '../helpers/domEnv.ts';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { DetailCandidate, LoggedEvent } from '../../src/server/events/types.ts';
import { useEventDrafts } from '../../src/components/event-detail/useEventDrafts.ts';
import { EventEditionStrip } from '../../src/components/event-detail/EventEditionStrip.tsx';
import { YourNightCard } from '../../src/components/event-detail/EventFactsCard.tsx';
import { ToastProvider } from '../../src/components/ui/Toast.tsx';
import { clearRetainedCandidates } from '../../src/components/CheckDetails.tsx';

setupDomSuite(cleanup);

function makeEvent(overrides: Partial<LoggedEvent> = {}): LoggedEvent {
  return {
    id: overrides.id ?? 'ev-1',
    input: overrides.input ?? 'Test Show',
    name: overrides.name ?? 'Test Show',
    startDate: overrides.startDate ?? '2025-05-10',
    year: overrides.year ?? 2025,
    venue: overrides.venue ?? 'The Armory',
    city: overrides.city ?? 'Minneapolis',
    region: overrides.region ?? 'MN',
    country: overrides.country ?? 'US',
    companions: overrides.companions ?? [],
    daysAttended: overrides.daysAttended ?? [],
    seen: overrides.seen ?? [],
    sources: overrides.sources ?? {},
    details: overrides.details ?? { status: 'none', candidates: [], notes: [] },
    createdAt: overrides.createdAt ?? '2025-05-11T00:00:00Z',
    updatedAt: overrides.updatedAt ?? '2025-05-11T00:00:00Z',
    ...overrides,
  };
}

function mockJsonFetch(handler: (url: string) => unknown): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    const payload = handler(url);
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof globalThis.fetch;
}

test('useEventDrafts retains openRow across same-event background poll refresh and resets on event.id change', async () => {
  mockJsonFetch((url) => {
    if (url.includes('/api/lineup/status')) return { configured: false, gemini: false };
    if (url.includes('/api/events/') && url.includes('/name-artists')) return [];
    if (url.includes('/api/events/') && url.includes('/facts')) return null;
    if (url.includes('/api/events/')) {
      return { event: makeEvent({ id: 'ev-1' }), job: null, edition: null, inferred: {}, inferredBilling: {}, suggestions: [] };
    }
    return {};
  });

  const initialEvent = makeEvent({ id: 'ev-1', name: 'Original Name', updatedAt: '2025-05-11T00:00:00Z' });
  const { result, rerender } = renderHook(
    ({ propEvent }: { propEvent: LoggedEvent }) =>
      useEventDrafts({ propEvent, onChange: () => {}, onClose: () => {}, onOpen: () => {} }),
    { initialProps: { propEvent: initialEvent } },
  );

  // Open inline venue editor row.
  act(() => {
    result.current.setOpenRow('venue');
  });
  assert.equal(result.current.openRow, 'venue');

  // Simulate background GET /api/events poll returning a NEW object reference with the SAME event.id.
  await act(async () => {
    rerender({ propEvent: makeEvent({ id: 'ev-1', name: 'Original Name', updatedAt: '2025-05-11T00:05:00Z' }) });
  });
  assert.equal(result.current.openRow, 'venue', 'same-event poll refresh must NOT close openRow');

  // Switching to a different event.id resets openRow cleanly.
  await act(async () => {
    rerender({ propEvent: makeEvent({ id: 'ev-2', name: 'Other Show' }) });
  });
  assert.equal(result.current.openRow, null, 'different event.id must reset openRow');
});

test('useEventDrafts stale-pick 400 clears retained candidates, surfaces checkError, and reloads', async () => {
  let getCalls = 0;
  mockJsonFetch((url) => {
    if (url.includes('/api/lineup/status')) return { configured: false, gemini: false };
    if (url.includes('/api/events/') && url.includes('/name-artists')) return [];
    if (url.includes('/api/events/') && url.includes('/facts')) return null;
    if (url.includes('/api/events/ev-stale')) {
      getCalls += 1;
      return { event: makeEvent({ id: 'ev-stale' }), job: null, edition: null, inferred: {}, inferredBilling: {}, suggestions: [] };
    }
    return {};
  });

  const { result } = renderHook(() =>
    useEventDrafts({ propEvent: makeEvent({ id: 'ev-stale' }), onChange: () => {}, onClose: () => {}, onOpen: () => {} }),
  );
  const beforeReloads = getCalls;

  await act(async () => {
    await result.current.run('pick', async () => {
      throw new Error('This candidate is no longer available.');
    });
  });

  clearRetainedCandidates('ev-stale');
  assert.match(result.current.checkError ?? '', /no longer available/i);
  assert.match(result.current.checkError ?? '', /Refreshed with the latest results/i);
  assert.ok(getCalls > beforeReloads, 'stale-pick 400 must trigger reload');

  // Confirm EventEditionStrip displays the inline alert error cleanly.
  const cand: DetailCandidate = {
    id: 'c-stale',
    name: 'Stale Show',
    venue: 'Armory',
    sources: [{ sourceType: 'ticketmaster', sourceUrl: 'https://tm.example/1', fields: ['venue'] }],
  };
  render(
    React.createElement(
      ToastProvider,
      null,
      React.createElement(EventEditionStrip, {
        event: makeEvent({ id: 'ev-stale', details: { status: 'choose', candidates: [cand], notes: [] } }),
        edition: null,
        busy: null,
        checkError: result.current.checkError,
        justChecked: false,
        canDeepSearch: false,
        weekendPromptDismissed: false,
        onDismissWeekendPrompt: () => {},
        onOpenDateRow: () => {},
        onSave: () => {},
        onTopCheckDetails: () => {},
        onRun: async () => undefined,
        onJumpToSources: () => {},
      }),
    ),
  );
  assert.match(screen.getByRole('alert').textContent ?? '', /no longer available/i);
});

test('YourNightCard gates FormatPicker on event.editionId', () => {
  const unlinked = makeEvent({ id: 'ev-unlinked', editionId: undefined, format: 'concert' });
  const { rerender } = render(
    React.createElement(YourNightCard, {
      event: unlinked,
      others: [],
      events: [unlinked],
      canManageEdition: false,
      flashing: [],
      openRow: 'format',
      setOpenRow: () => {},
      formatBusy: false,
      formatNote: null,
      onSaveFormat: async () => {},
      onSave: async () => true,
    }),
  );

  assert.match(
    screen.getByText(/Link this event to an edition first/i).textContent ?? '',
    /Link this event to an edition first/i,
  );

  // Once editionId hydrates, FormatPicker unlocks.
  const linked = makeEvent({ id: 'ev-linked', editionId: 'ed-1', editionFormat: 'club_night' });
  rerender(
    React.createElement(YourNightCard, {
      event: linked,
      others: [],
      events: [linked],
      canManageEdition: false,
      flashing: [],
      openRow: 'format',
      setOpenRow: () => {},
      formatBusy: false,
      formatNote: null,
      onSaveFormat: async () => {},
      onSave: async () => true,
    }),
  );
  assert.equal(screen.queryByText(/Link this event to an edition first/i), null);
  // FormatPicker exposes format selection buttons when unlocked.
  const buttons = screen.getAllByRole('button');
  assert.ok(buttons.length > 0);
  fireEvent.click(buttons[0]);
});

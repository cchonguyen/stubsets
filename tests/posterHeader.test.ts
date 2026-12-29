import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PosterHeader } from '../src/components/PosterHeader.tsx';
import type { LoggedEvent } from '../src/server/events/types.ts';

function baseEvent(over: Partial<LoggedEvent> = {}): LoggedEvent {
  return {
    id: 'ev-1',
    input: 'Martin Garrix',
    name: 'Martin Garrix',
    startDate: '2025-06-28',
    companions: [],
    seen: [
      { key: 'martin garrix', name: 'Martin Garrix', from: 'lineup' },
      { key: 'don diablo', name: 'Don Diablo', from: 'lineup', role: 'support' },
    ],
    sources: {},
    details: { status: 'idle', candidates: [] },
    ...over,
  } as LoggedEvent;
}

test('PosterHeader renders inferred format left-side icon badge and monochrome stub portrait on concerts', () => {
  const html = renderToStaticMarkup(
    React.createElement(PosterHeader, {
      title: 'Martin Garrix',
      dateLine: 'Sat, Jun 28, 2025',
      placeLine: 'LA State Historic Park · Los Angeles, CA',
      kind: 'concert',
      event: baseEvent({
        editionFormat: 'block_party',
        editionFormatReason: { by: 'name', reason: 'Event name mentions block party' },
      }),
      state: 'went',
      seen: baseEvent().seen,
      facts: null,
      showNumber: 12,
      tear: 'idle',
      onWhoSaw: () => {},
      photoUrl: '/portraits/artists/garrix-640.webp',
      stubPhotoUrl: '/portraits/artists/garrix-96.webp',
    }),
  );

  assert.match(html, /data-format-badge="inferred"/);
  assert.match(html, /aria-label="Inferred format: Block party — Event name mentions block party"/);
  assert.match(html, /Block party/);
  assert.match(html, /data-stub-portrait="true"/);
  assert.match(html, /class="ticket-stub-portrait"/);
  assert.match(html, /src="\/portraits\/artists\/garrix-96\.webp"/);
  assert.match(html, /src="\/portraits\/artists\/garrix-640\.webp"/);
});

test('PosterHeader renders explicit format icon badge when format is not inferred', () => {
  const html = renderToStaticMarkup(
    React.createElement(PosterHeader, {
      title: 'Martin Garrix',
      dateLine: 'Sat, Jun 28, 2025',
      placeLine: '',
      kind: 'concert',
      event: baseEvent({
        editionFormat: 'club_night',
        editionFormatReason: { by: 'owner', reason: 'Picked by owner' },
      }),
      state: 'went',
      seen: baseEvent().seen,
      facts: null,
      showNumber: null,
      tear: 'idle',
      onWhoSaw: () => {},
    }),
  );

  assert.match(html, /data-format-badge="explicit"/);
  assert.match(html, /aria-label="Format: Club night"/);
  assert.doesNotMatch(html, /data-stub-portrait/);
});

test('PosterHeader suppresses main and stub artist portraits on festivals and brand-precedence events', () => {
  const festHtml = renderToStaticMarkup(
    React.createElement(PosterHeader, {
      title: 'Zedd in the Park',
      dateLine: 'Sep 7, 2024',
      placeLine: 'Los Angeles, CA',
      kind: 'festival',
      event: baseEvent({ name: 'Zedd in the Park', editionFormat: 'festival' }),
      state: 'went',
      seen: baseEvent().seen,
      facts: null,
      showNumber: null,
      tear: 'idle',
      onWhoSaw: () => {},
      photoUrl: '/portraits/artists/zedd-640.webp',
      stubPhotoUrl: '/portraits/artists/zedd-96.webp',
    }),
  );
  assert.doesNotMatch(festHtml, /data-stub-portrait/);
  assert.doesNotMatch(festHtml, /zedd-640\.webp/);
  assert.doesNotMatch(festHtml, /zedd-96\.webp/);

  const brandHtml = renderToStaticMarkup(
    React.createElement(PosterHeader, {
      title: 'Ophelia Records Pop-Up',
      dateLine: 'Sep 7, 2024',
      placeLine: 'Los Angeles, CA',
      kind: 'concert',
      event: baseEvent({ name: 'Ophelia Records Pop-Up', seriesBrand: 'Ophelia Records' }),
      state: 'went',
      seen: baseEvent().seen,
      facts: null,
      showNumber: null,
      tear: 'idle',
      onWhoSaw: () => {},
      photoUrl: '/portraits/artists/seven-lions-640.webp',
      stubPhotoUrl: '/portraits/artists/seven-lions-96.webp',
    }),
  );
  assert.doesNotMatch(brandHtml, /data-stub-portrait/);
  assert.doesNotMatch(brandHtml, /seven-lions-640\.webp/);
  assert.doesNotMatch(brandHtml, /seven-lions-96\.webp/);
});

test('PosterHeader renders Stage-1-only standalone concert headline and portraits from editionArtistKeys with empty seen', () => {
  const html = renderToStaticMarkup(
    React.createElement(PosterHeader, {
      title: 'Vegas Residency',
      dateLine: 'Sat, Apr 28, 2018',
      placeLine: 'OMNIA · Las Vegas, NV',
      kind: 'concert',
      event: baseEvent({
        name: 'Vegas Residency',
        seen: [],
        editionArtistKeys: ['zedd'],
      }),
      state: 'went',
      seen: [],
      facts: null,
      showNumber: null,
      tear: 'idle',
      onWhoSaw: () => {},
      photoUrl: '/portraits/artists/zedd-640.webp',
      stubPhotoUrl: '/portraits/artists/zedd-96.webp',
    }),
  );
  assert.match(html, /Zedd/);
  assert.match(html, /Vegas Residency/);
  assert.match(html, /Who did you see\?/);
  assert.match(html, /src="\/portraits\/artists\/zedd-640\.webp"/);
  assert.match(html, /src="\/portraits\/artists\/zedd-96\.webp"/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PosterHeader } from '../src/components/PosterHeader.tsx';
import type { LoggedEvent } from '../src/server/events/types.ts';
import { activateSample } from '../src/services/sampleMode.ts';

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

test('PosterHeader renders full_color festival logo watermark and stub mark without inverting', () => {
  const html = renderToStaticMarkup(
    React.createElement(PosterHeader, {
      title: 'EDC Las Vegas 2025',
      dateLine: 'May 16–18, 2025',
      placeLine: 'Las Vegas Motor Speedway · Las Vegas, NV',
      kind: 'festival',
      event: baseEvent({
        name: 'EDC Las Vegas 2025',
        editionFormat: 'festival',
        seriesBrand: 'EDC',
        logoKey: 'logos/edc1234567890abc-512.webp',
        logoWidth: 480,
        logoHeight: 160,
        logoTreatment: 'full_color',
      }),
      state: 'went',
      seen: baseEvent().seen,
      facts: null,
      showNumber: 42,
      tear: 'idle',
      onWhoSaw: () => {},
    }),
  );

  assert.match(html, /data-festival-watermark="true"/);
  assert.match(html, /data-watermark-treatment="full_color"/);
  assert.match(html, /data-stub-logo="true"/);
  assert.match(html, /data-logo-treatment="full_color"/);
  assert.match(html, /src="\/logos\/edc1234567890abc-1024\.webp"/);
  assert.match(html, /src="\/logos\/edc1234567890abc-512\.webp"/);
  assert.doesNotMatch(html, /mask-image/);
  assert.doesNotMatch(html, /data-stub-portrait/);
  // Format badge already reads "Festival", so the kicker shows only the year (not "Festival · 2025")
  assert.doesNotMatch(html, /Festival · 2025/);
  assert.match(html, />2025<\/span>/);
});

test('PosterHeader renders mono_dark and mono_light festival logos via CSS mask-image tinting', () => {
  for (const treatment of ['mono_dark', 'mono_light'] as const) {
    const html = renderToStaticMarkup(
      React.createElement(PosterHeader, {
        title: 'Coachella 2025',
        dateLine: 'Apr 11–13, 2025',
        placeLine: 'Empire Polo Club · Indio, CA',
        kind: 'festival',
        event: baseEvent({
          name: 'Coachella 2025',
          editionFormat: 'festival',
          logoKey: 'logos/coachella1234567-512.webp',
          logoWidth: 512,
          logoHeight: 140,
          logoTreatment: treatment,
        }),
        state: 'went',
        seen: baseEvent().seen,
        facts: null,
        showNumber: null,
        tear: 'idle',
        onWhoSaw: () => {},
      }),
    );

    assert.match(html, /data-festival-watermark="true"/);
    assert.match(html, /data-stub-logo="true"/);
    assert.match(html, new RegExp(`data-logo-treatment="${treatment}"`));
    assert.match(html, /background-color:currentColor/);
    assert.match(html, /mask-image:url\(&quot;\/logos\/coachella1234567-1024\.webp&quot;\)|mask-image:url\("\/logos\/coachella1234567-1024\.webp"\)/);
    assert.match(html, /mask-image:url\(&quot;\/logos\/coachella1234567-512\.webp&quot;\)|mask-image:url\("\/logos\/coachella1234567-512\.webp"\)/);
  }
});

test('PosterHeader never applies festival logos to solo/tour concerts and falls back cleanly when unset', () => {
  const concertHtml = renderToStaticMarkup(
    React.createElement(PosterHeader, {
      title: 'Martin Garrix',
      dateLine: 'Sat, Jun 28, 2025',
      placeLine: 'LA State Historic Park · Los Angeles, CA',
      kind: 'concert',
      event: baseEvent({
        logoKey: 'logos/shouldnotshow123-512.webp',
        logoTreatment: 'full_color',
      }),
      state: 'went',
      seen: baseEvent().seen,
      facts: null,
      showNumber: null,
      tear: 'idle',
      onWhoSaw: () => {},
      photoUrl: '/portraits/artists/garrix-640.webp',
      stubPhotoUrl: '/portraits/artists/garrix-96.webp',
    }),
  );
  assert.doesNotMatch(concertHtml, /data-festival-watermark/);
  assert.doesNotMatch(concertHtml, /data-stub-logo/);
  assert.doesNotMatch(concertHtml, /shouldnotshow123/);
  assert.match(concertHtml, /data-stub-portrait="true"/);

  const festNoLogo = renderToStaticMarkup(
    React.createElement(PosterHeader, {
      title: 'Ultra Music Festival 2025',
      dateLine: 'Mar 28–30, 2025',
      placeLine: 'Bayfront Park · Miami, FL',
      kind: 'festival',
      event: baseEvent({ name: 'Ultra Music Festival 2025', editionFormat: 'festival' }),
      state: 'went',
      seen: baseEvent().seen,
      facts: null,
      showNumber: null,
      tear: 'idle',
      onWhoSaw: () => {},
    }),
  );
  assert.doesNotMatch(festNoLogo, /data-festival-watermark/);
  assert.doesNotMatch(festNoLogo, /data-stub-logo/);
  assert.match(festNoLogo, /Ultra Music Festival 2025/);
});

test('PosterHeader suppresses festival logos in /demo sample mode', async () => {
  await activateSample({ mode: 'demo', email: null });
  const demoHtml = renderToStaticMarkup(
    React.createElement(PosterHeader, {
      title: 'EDC Las Vegas 2025',
      dateLine: 'May 16–18, 2025',
      placeLine: 'Las Vegas, NV',
      kind: 'festival',
      event: baseEvent({
        name: 'EDC Las Vegas 2025',
        editionFormat: 'festival',
        logoKey: 'logos/edc1234567890abc-512.webp',
        logoTreatment: 'full_color',
      }),
      state: 'went',
      seen: baseEvent().seen,
      facts: null,
      showNumber: null,
      tear: 'idle',
      onWhoSaw: () => {},
    }),
  );
  assert.doesNotMatch(demoHtml, /data-festival-watermark/);
  assert.doesNotMatch(demoHtml, /data-stub-logo/);
  assert.doesNotMatch(demoHtml, /edc1234567890abc/);
});

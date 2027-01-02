import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { matchesTypedEvent, rankDiscoveredUrls, registrableRootDomain } from '../src/server/events/match.ts';
import { extractSetlistFmId, hydrateDiscoveredCandidates } from '../src/server/events/urlHydrate.ts';
import { candidateProvenance } from '../src/shared/candidateProvenance.ts';
import { placeFromPage } from '../src/server/events/place.ts';
import { decomposeBlurb, type BlurbStore } from '../src/server/events/blurb.ts';
import { parsePastedEventText } from '../src/server/events/pasteEventText.ts';
import { matchesEventRelevance } from '../src/server/lineup/search.ts';
import { braveFinder, braveResults, mergeCandidates, researchEvent, webQuery, type DetailFinder, type DetailsLookupDiagnostics } from '../src/server/events/details.ts';
import { candidateRowParts, mergeSlimEvents } from '../src/services/checkDetails.ts';
import { readFileSync } from 'node:fs';
import { BudgetExhausted, makeBudget, runWithBudget } from '../src/server/lineup/budget.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildCandidatePickBundle, CheckDetails, EditionCheckStrip } from '../src/components/CheckDetails.tsx';
import { tourSuffixVariants } from '../src/server/lineup/seriesResolve.ts';
import { checkedCandidate, geminiReader, namesEvent } from '../src/server/events/detailsGemini.ts';
import { eventsRouter } from '../src/server/events/routes.ts';
import { newEvent } from '../src/server/events/service.ts';
import { readReaderConfig } from '../src/server/reader/config.ts';
import { guardedFromGemini } from '../src/server/reader/guardedReader.ts';
import { QuotaLedger } from '../src/server/lineup/quota.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { normalizeName } from '../src/server/lineup/text.ts';
import { fakeFetcher } from './fakes.ts';
import { dispatch } from './helpers/testApp.ts';

const NOW = new Date('2026-12-25T12:00:00Z');

function makeBlurbStore(opts: {
  artists?: Record<string, string>;
  aliases?: Record<string, string>;
  venues?: Record<string, { id: string; name: string; city?: string; region?: string }>;
  events?: Array<{
    id: string;
    name: string;
    year?: number;
    startDate?: string;
    endDate?: string;
    venue?: string;
    city?: string;
    region?: string;
    seen?: Array<{ key: string; name: string; from: 'you' | 'lineup' }>;
  }>;
  editionsByVenue?: Record<string, Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; venueId: string }>>;
}): BlurbStore {
  return {
    async resolveArtistKey(norm: string) {
      if (opts.aliases?.[norm]) return opts.aliases[norm];
      if (opts.artists?.[norm]) return norm;
      return null;
    },
    async getArtist(key: string) {
      const name = opts.artists?.[key];
      return name ? { key, name } : null;
    },
    async findVenuesByAliases(aliases: string[]) {
      const out = new Map<string, { id: string; name: string; city?: string; region?: string }>();
      for (const a of aliases) {
        if (opts.venues?.[a]) out.set(a, opts.venues[a]);
      }
      return out;
    },
    async listEventSummaries() {
      return opts.events ?? [];
    },
    async listEditionsByVenueIds(venueIds: string[]) {
      return venueIds.flatMap((id) => opts.editionsByVenue?.[id] ?? []);
    },
  };
}

test('decomposeBlurb parses "seven lions red rocks after party" and infers anchor date/metro without copying Red Rocks as venue', async () => {
  const store = makeBlurbStore({
    artists: { 'seven lions': 'Seven Lions' },
    venues: {
      'red rocks': { id: 'v-rr', name: 'Red Rocks Amphitheatre', city: 'Morrison', region: 'CO' },
    },
    events: [
      {
        id: 'ev-anchor',
        name: 'Seven Lions: Higher Love',
        year: 2024,
        startDate: '2024-09-27',
        venue: 'Red Rocks Amphitheatre',
        city: 'Morrison',
        region: 'CO',
        seen: [{ key: 'seven lions', name: 'Seven Lions', from: 'you' }],
      },
    ],
  });

  const d = await decomposeBlurb(
    { name: 'seven lions red rocks after party', year: 2024, eventId: 'ev-after' },
    store,
  );
  assert.equal(d.artistKey, 'seven lions');
  assert.equal(d.artistName, 'Seven Lions');
  assert.equal(d.venueHint, 'Red Rocks Amphitheatre');
  assert.equal(d.isAfterparty, true);
  assert.equal(d.qualifier, 'after party');
  assert.equal(d.anchorEventId, 'ev-anchor');
  assert.equal(d.anchorDate, '2024-09-27');
  assert.deepEqual(d.dateWindow, { from: '2024-09-26', to: '2024-09-28' });
  assert.equal(d.anchorCity, 'Morrison');
  assert.equal(d.anchorRegion, 'CO');

  // Verify researchEvent uses anchor dateWindow + metro, and NEVER sets query venue to Red Rocks.
  const seenQueries: Array<{ name: string; city?: string; venue?: string; dateWindow?: { from: string; to: string } }> = [];
  const spyFinder: DetailFinder = {
    id: 'setlistfm',
    enabled: () => true,
    withoutYear: true,
    async find(q) {
      seenQueries.push({ name: q.name, city: q.city, venue: q.venue, dateWindow: q.dateWindow });
      if (q.name === 'Seven Lions') {
        return [
          {
            id: 'c-gothic',
            name: 'Seven Lions',
            startDate: '2024-09-27',
            venue: 'Gothic Theatre',
            city: 'Englewood, CO',
            sources: [{ sourceType: 'setlistfm', sourceUrl: 'https://www.setlist.fm/s/1', fields: ['startDate', 'venue', 'city'] }],
          },
        ];
      }
      return [];
    },
  };

  const ev = newEvent('seven lions red rocks after party 2024', NOW);
  const res = await researchEvent(ev, [spyFinder], fakeFetcher({}).fetcher, NOW, undefined, undefined, { store });
  assert.equal(seenQueries.length, 2); // primary 4+ word query + (artist, dateWindow) fallback
  assert.equal(seenQueries[0].venue, undefined, 'must never copy anchor venue onto afterparty query');
  assert.equal(seenQueries[0].city, 'Morrison, CO');
  assert.deepEqual(seenQueries[0].dateWindow, { from: '2024-09-26', to: '2024-09-28' });
  assert.equal(seenQueries[1].name, 'Seven Lions');
  assert.equal(seenQueries[1].venue, undefined);
  assert.equal(res.details.status, 'choose');
  assert.equal(res.details.candidates[0].chooseOnly, true);
  assert.equal(res.details.candidates[0].venue, 'Gothic Theatre');
});

test('decomposeBlurb falls back to event_editions anchor when no logged_event matches', async () => {
  const store = makeBlurbStore({
    artists: { 'seven lions': 'Seven Lions' },
    venues: { 'red rocks': { id: 'v-rr', name: 'Red Rocks Amphitheatre', city: 'Morrison', region: 'CO' } },
    events: [],
    editionsByVenue: {
      'v-rr': [{ id: 'ed-rr', name: 'Seven Lions at Red Rocks', year: 2024, startDate: '2024-09-27', venue: 'Red Rocks Amphitheatre', venueId: 'v-rr' }],
    },
  });
  const d = await decomposeBlurb({ name: 'seven lions red rocks afterparty', year: 2024 }, store);
  assert.equal(d.anchorEditionId, 'ed-rr');
  assert.equal(d.anchorDate, '2024-09-27');
  assert.equal(d.anchorCity, 'Morrison');
  assert.deepEqual(d.dateWindow, { from: '2024-09-26', to: '2024-09-28' });
});

test('namesEvent and matchesEventRelevance accept "Seven Lions at Gothic Theatre" for informal afterparty title', () => {
  const text = 'Seven Lions at Gothic Theatre · September 27, 2024';
  const padded = ` ${normalizeName(text)} `;
  assert.equal(
    matchesEventRelevance(padded, 'seven lions red rocks after party', { artistName: 'Seven Lions' }),
    true,
  );
  assert.equal(
    namesEvent(text, { name: 'seven lions red rocks after party', year: 2024, artistName: 'Seven Lions' }),
    true,
  );
  // Completely unrelated artist still fails.
  assert.equal(
    namesEvent('Madeon at Gothic Theatre · September 27, 2024', {
      name: 'seven lions red rocks after party',
      year: 2024,
      artistName: 'Seven Lions',
    }),
    false,
  );
});

test('geminiReader reads Brave snippets when fetched pages yield nothing, keeps them chooseOnly/origin=snippet, and never writes source_documents', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'snippet-test-')));
    let docsWritten = 0;
    const origPutDocument = store.putDocument.bind(store);
    store.putDocument = async (doc) => {
      docsWritten += 1;
      return origPutDocument(doc);
    };
    const quota = new QuotaLedger(store, { provider: 'gemini', model: 'fake-lite', dailyLimit: 50, perMinute: 100 });
    const calls = { n: 0 };
    const gen = {
      model: 'fake-lite',
      async generate() {
        calls.n += 1;
        return {
          text: JSON.stringify({
            dateQuote: 'September 27, 2024',
            venue: 'Gothic Theatre',
            city: 'Englewood, CO',
            placeQuote: 'Gothic Theatre, Englewood, CO',
          }),
          promptTokens: 10,
          candidatesTokens: 10,
          thoughtsTokens: 0,
        };
      },
    };
    const reader = guardedFromGemini(gen as never, store, quota, () => NOW, readReaderConfig({}));
    const { fetcher, calls: fetched } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: {
          web: {
            results: [
              {
                url: 'https://www.axs.com/events/12345/seven-lions-tickets',
                title: 'Seven Lions Official Red Rocks Afterparty',
                description: 'Fri, September 27, 2024 · Gothic Theatre, Englewood, CO',
              },
            ],
          },
        },
      },
    });
    const ev = { ...newEvent('seven lions red rocks after party Sep 27 2024', NOW) };
    const notes: string[] = [];
    const out = await geminiReader(reader, ev.id, () => NOW).read(
      { name: 'seven lions red rocks after party', year: 2024, artistName: 'Seven Lions' },
      [],
      fetcher,
      notes,
    );
    assert.ok(!fetched.some((u) => u.includes('axs.com')), 'must never fetch AXS');
    assert.equal(calls.n, 1);
    assert.equal(out.length, 1);
    assert.equal(out[0].chooseOnly, true);
    assert.equal(out[0].origin, 'snippet');
    assert.equal(out[0].startDate, '2024-09-27');
    assert.equal(out[0].venue, 'Gothic Theatre');
    assert.equal(out[0].city, 'Englewood, CO');

    // Snippet candidate must remain status: 'choose' (never auto-applied) even when event has full startDate.
    const merged = mergeCandidates(out);
    assert.equal(merged[0].chooseOnly, true);
    assert.equal(merged[0].origin, 'snippet');

    const res = await researchEvent(ev, [], fetcher, NOW, {
      read: async () => out,
    });
    assert.equal(res.details.status, 'choose');
    assert.equal(res.venue, undefined, 'snippet candidate must never auto-apply');

    // Never writes Brave snippets into source_documents.
    assert.equal(docsWritten, 0);
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('transient searchQuery searches with override without mutating event.name or overrides', async () => {
  const seen: string[] = [];
  const finder: DetailFinder = {
    id: 'ticketmaster',
    enabled: () => true,
    async find(q) {
      seen.push(q.name);
      return [];
    },
  };
  const ev = newEvent('seven lions red rocks after party 2024', NOW);
  const res = await researchEvent(ev, [finder], fakeFetcher({}).fetcher, NOW, undefined, undefined, {
    searchQuery: 'Seven Lions Gothic Theatre',
  });
  assert.deepEqual(seen, ['Seven Lions Gothic Theatre']);
  assert.equal(res.name, 'seven lions red rocks after party');
  assert.equal(res.overrides, undefined);
});

test('parsePastedEventText extracts title, date, venue, and city into a chooseOnly pasted candidate', () => {
  const pasted = `
Your Tickets Confirmed
Seven Lions - Official Higher Love Afterparty
Friday, September 27, 2024
Venue: Gothic Theatre, Englewood, CO
Doors 10:00 PM
  `.trim();
  const c = parsePastedEventText(pasted, 2024);
  assert.ok(c);
  assert.equal(c.chooseOnly, true);
  assert.equal(c.origin, 'pasted');
  assert.equal(c.name, 'Seven Lions - Official Higher Love Afterparty');
  assert.equal(c.startDate, '2024-09-27');
  assert.equal(c.venue, 'Gothic Theatre');
  assert.equal(c.city, 'Englewood');
  assert.equal(c.region, 'CO');
  assert.equal(c.sources[0].sourceType, 'user');
  assert.ok(c.sources[0].quote?.includes('September 27, 2024'));

  // Empty or unparseable text returns null.
  assert.equal(parsePastedEventText('   ', 2024), null);
  assert.equal(parsePastedEventText('just some random words with no date or place', 2024), null);
});

test('POST /details emits exactly one details_lookup JSON log, caps/omits droppedSamples, and never logs snippet bodies', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  const origLog = console.log;
  const logs: string[] = [];
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  try {
    const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'diag-details-')));
    const ev = newEvent('seven lions red rocks after party 2024', NOW);
    await store.putEvent(ev);
    const SECRET_SNIPPET = 'SUPER_SECRET_BRAVE_SNIPPET_DESCRIPTION_BODY_999';
    const { fetcher } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: {
          web: {
            results: [
              { url: 'https://a.example/1', title: 'Unrelated Alpha Show Title That Is Quite Long Indeed', description: SECRET_SNIPPET },
              { url: 'https://b.example/2', title: 'Unrelated Beta Concert', description: SECRET_SNIPPET },
              { url: 'https://c.example/3', title: 'Unrelated Gamma Night', description: SECRET_SNIPPET },
            ],
          },
        },
      },
    });
    const app = express();
    app.use(express.json());
    app.use('/api', eventsRouter({ store, fetcher, now: () => NOW } as any, { kick: () => undefined }, [braveFinder]));

    const resZero = await dispatch(app, { method: 'POST', url: `/api/events/${ev.id}/details`, body: {} });
    assert.equal(resZero.status, 200);
    assert.equal(logs.length, 1);
    assert.ok(!logs[0].includes(SECRET_SNIPPET), 'snippet description must never appear in emitted log');
    const parsedZero = JSON.parse(logs[0]);
    assert.equal(parsedZero.event, 'details_lookup');
    assert.equal(parsedZero.mode, 'structured');
    assert.equal(parsedZero.finalCandidateCount, 0);
    assert.equal(parsedZero.relevance.droppedCount, 3);
    assert.equal(parsedZero.relevance.droppedSamples.length, 2);
    assert.ok(parsedZero.relevance.droppedSamples.every((s: string) => s.length <= 60));
    assert.deepEqual(resZero.json().diagnostics, parsedZero);

    // When finalCandidateCount > 0, droppedSamples must be omitted.
    logs.length = 0;
    const hitFinder: DetailFinder = {
      id: 'setlistfm',
      enabled: () => true,
      async find() {
        return [{
          id: 'cand-1',
          name: 'Seven Lions',
          startDate: '2024-09-27',
          venue: 'Gothic Theatre',
          city: 'Englewood, CO',
          sources: [{ sourceType: 'setlistfm', sourceUrl: 'https://www.setlist.fm/s/1', fields: ['startDate', 'venue', 'city'] }],
        }];
      },
    };
    const appHit = express();
    appHit.use(express.json());
    appHit.use('/api', eventsRouter({ store, fetcher, now: () => NOW } as any, { kick: () => undefined }, [hitFinder, braveFinder]));
    const resHit = await dispatch(appHit, { method: 'POST', url: `/api/events/${ev.id}/details`, body: {} });
    assert.equal(resHit.status, 200);
    assert.equal(logs.length, 1);
    const parsedHit = JSON.parse(logs[0]);
    assert.equal(parsedHit.event, 'details_lookup');
    assert.ok(parsedHit.finalCandidateCount > 0);
    assert.equal(parsedHit.relevance.droppedSamples, undefined);
    assert.deepEqual(resHit.json().diagnostics, parsedHit);
  } finally {
    console.log = origLog;
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('POST /details/paste emits one details_paste JSON log without raw pasted text, and POST /details/pick records resolutionOrigin in activity_log', async () => {
  const origLog = console.log;
  const logs: string[] = [];
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  try {
    const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'diag-paste-')));
    const ev = newEvent('seven lions red rocks after party 2024', NOW);
    await store.putEvent(ev);
    const app = express();
    app.use(express.json());
    app.use('/api', eventsRouter({ store, fetcher: fakeFetcher({}).fetcher, now: () => NOW } as any, { kick: () => undefined }, []));

    const rawTicket = 'Order #PRIVATE_ORDER_TOKEN_XYZ\nSeven Lions Afterparty\nSeptember 27, 2024\nVenue: Gothic Theatre, Englewood, CO';
    const pasteRes = await dispatch(app, { method: 'POST', url: `/api/events/${ev.id}/details/paste`, body: { text: rawTicket } });
    assert.equal(pasteRes.status, 200);
    assert.equal(logs.length, 1);
    assert.ok(!logs[0].includes('PRIVATE_ORDER_TOKEN_XYZ'), 'raw pasted text must never appear in log');
    assert.ok(!logs[0].includes('Gothic Theatre'), 'raw pasted venue must never appear in log');
    const pasteDiag = JSON.parse(logs[0]);
    assert.equal(pasteDiag.event, 'details_paste');
    assert.equal(pasteDiag.inputLength, rawTicket.length);
    assert.equal(pasteDiag.datesFoundCount, 1);
    assert.equal(pasteDiag.candidateProduced, true);
    assert.deepEqual(pasteDiag.extractedFields, { hasDate: true, hasVenue: true, hasCity: true, hasTitle: true });
    const pasteJson = pasteRes.json();
    assert.deepEqual(pasteJson.diagnostics, pasteDiag);

    const candId = pasteJson.event.details.candidates[0].id as string;
    const pickRes = await dispatch(app, {
      method: 'POST',
      url: `/api/events/${ev.id}/details/pick`,
      body: { candidateId: candId, resolutionOrigin: 'pasted' },
    });
    assert.equal(pickRes.status, 200);
    const activity = await store.listActivity(50);
    const tagRow = activity.find((a) => a.eventId === ev.id && a.field === 'resolutionOrigin');
    assert.ok(tagRow, 'expected resolutionOrigin activity_log entry');
    assert.deepEqual(tagRow!.after, {
      resolutionOrigin: 'pasted',
      acceptedFields: ['date', 'venue', 'region'],
      performersAddedCount: 0,
    });
  } finally {
    console.log = origLog;
  }
});

test('Phase 1.5: checkedCandidate extracts region from Gemini or deterministic US/CA quote fallback without coercing international cities', () => {
  const q = { name: 'Seven Lions red rocks after party', year: 2024 };
  const shazamPage = 'Seven Lions · Sep 27, 2024 · Gothic Theatre\n3263 S Broadway, 80113, Englewood, CO, United States';
  const fallback = checkedCandidate(q, 'https://www.shazam.com/e/1', shazamPage, {
    dateQuote: 'Sep 27, 2024',
    venue: 'Gothic Theatre',
    city: 'Englewood',
    region: null,
    country: 'United States',
    placeQuote: 'Gothic Theatre\n3263 S Broadway, 80113, Englewood, CO, United States',
  });
  assert.ok(fallback);
  assert.equal(fallback!.city, 'Englewood');
  assert.equal(fallback!.region, 'CO');
  assert.equal(fallback!.country, 'United States');
  assert.ok(fallback!.sources[0].fields.includes('region'));

  const explicit = checkedCandidate(q, 'https://www.shazam.com/e/1', shazamPage, {
    dateQuote: 'Sep 27, 2024',
    venue: 'Gothic Theatre',
    city: 'Englewood',
    region: 'CO',
    country: 'United States',
    placeQuote: 'Gothic Theatre\n3263 S Broadway, 80113, Englewood, CO, United States',
  });
  assert.equal(explicit?.region, 'CO');

  const intlPage = 'Seven Lions · Sep 27, 2024 · O2 Academy Brixton, London, United Kingdom';
  const intl = checkedCandidate(q, 'https://ra.co/e/1', intlPage, {
    dateQuote: 'Sep 27, 2024',
    venue: 'O2 Academy Brixton',
    city: 'London',
    region: null,
    country: 'United Kingdom',
    placeQuote: 'O2 Academy Brixton, London, United Kingdom',
  });
  assert.ok(intl);
  assert.equal(intl!.city, 'London');
  assert.equal(intl!.region, undefined);
  assert.equal(intl!.country, 'United Kingdom');
});

test('Phase 1.5: duplicate Red Rocks canonical_venues fan out all venue_ids into listEditionsByVenueIds without copying anchor venue', async () => {
  const checkedVenueIds: string[][] = [];
  const store: BlurbStore = {
    async resolveArtistKey(norm: string) {
      return norm === 'seven lions' ? 'seven lions' : null;
    },
    async getArtist(key: string) {
      return key === 'seven lions' ? { key, name: 'Seven Lions' } : null;
    },
    async listVenuesByAliases(aliases: string[]) {
      const m = new Map<string, Array<{ id: string; name: string; city?: string; region?: string }>>();
      if (aliases.includes('red rocks')) {
        m.set('red rocks', [
          { id: 'venue:red-rocks|morrison-co||', name: 'Red Rocks', city: 'Morrison', region: 'CO' },
          { id: 'venue:red-rocks-amphitheatre|||', name: 'Red Rocks Amphitheatre' },
          { id: 'venue:red-rocks-amphitheatre|morrison||us', name: 'Red Rocks Amphitheatre', city: 'Morrison', region: 'CO' },
        ]);
      }
      return m;
    },
    async listEventSummaries() {
      return [];
    },
    async listEditionsByVenueIds(venueIds: string[]) {
      checkedVenueIds.push(venueIds);
      return [
        {
          id: 'ed-rr-2024',
          name: 'Seven Lions at Red Rocks',
          year: 2024,
          startDate: '2024-09-27',
          venue: 'Red Rocks Amphitheatre',
          venueId: 'venue:red-rocks-amphitheatre|morrison||us',
        },
      ];
    },
  };

  const d = await decomposeBlurb({ name: 'Seven Lions red rocks after party', year: 2024 }, store);
  assert.equal(checkedVenueIds.length, 1);
  assert.equal(checkedVenueIds[0].length, 3);
  assert.deepEqual(d.venueIds, checkedVenueIds[0]);
  assert.equal(d.anchorSource, 'edition');
  assert.equal(d.anchorEditionId, 'ed-rr-2024');
  assert.equal(d.anchorDate, '2024-09-27');
  assert.equal(d.anchorCity, 'Morrison');
  assert.equal(d.anchorRegion, 'CO');

  // Verify researchEvent surfaces venueIdsChecked and never copies Red Rocks onto the query.
  let diag: any;
  const noopFinder: DetailFinder = { id: 'ticketmaster', enabled: () => true, async find() { return []; } };
  const ev = newEvent('Seven Lions red rocks after party 2024', NOW);
  await researchEvent(ev, [noopFinder], fakeFetcher({}).fetcher, NOW, undefined, undefined, {
    store,
    onDiagnostics: (x) => { diag = x; },
  });
  assert.equal(diag.blurb.venueIdsChecked, 3);
  assert.equal(ev.venue, undefined);
});

test('Phase 1.5: undated afterparty converges date, venue, city, and region in a single Deep search run', async () => {
  const braveDateFinder: DetailFinder = {
    id: 'discovered',
    enabled: () => true,
    withoutYear: true,
    async find() {
      return [
        {
          id: 'c-brave-date',
          startDate: '2024-09-27',
          sources: [{ sourceType: 'discovered', sourceUrl: 'https://www.redrocksonline.com/events/seven-lions-511941/', fields: ['startDate'], quote: 'September 27th, 2024' }],
        },
      ];
    },
  };
  const shazamReader = {
    async read() {
      return [
        {
          id: 'c-shazam',
          startDate: '2024-09-27',
          venue: 'Gothic Theatre',
          city: 'Englewood',
          region: 'CO',
          country: 'United States',
          sources: [
            {
              sourceType: 'discovered' as const,
              sourceUrl: 'https://www.shazam.com/en-us/event/6d5e6be8-9637-4a9e-9481-87cd45eba908',
              fields: ['startDate', 'venue', 'city', 'region', 'country'] as const,
              quote: 'Sep 27, 2024 … Gothic Theatre\n3263 S Broadway, 80113, Englewood, CO, United States',
              readBy: 'gemini' as const,
            },
            {
              sourceType: 'discovered' as const,
              sourceUrl: 'https://www.redrocksonline.com/events/seven-lions-511941/',
              fields: ['startDate'] as const,
              quote: 'September 27th, 2024',
            },
          ],
        },
      ];
    },
  };
  const ev = newEvent('Seven Lions red rocks after party 2024', NOW);
  assert.equal(ev.startDate, undefined);
  const res = await researchEvent(ev, [braveDateFinder], fakeFetcher({}).fetcher, NOW, shazamReader as any);
  assert.equal(res.details.status, 'matched');
  assert.equal(res.startDate, '2024-09-27');
  assert.equal(res.venue, 'Gothic Theatre');
  assert.equal(res.city, 'Englewood');
  assert.equal(res.region, 'CO');
  assert.equal(res.country, 'United States');
});

test('Slice 1: Fred again.. trailing punctuation resolves cleanly via normalizeName', async () => {
  const b = await decomposeBlurb(
    { name: 'Fred again..' },
    {
      async resolveArtistKey(norm) {
        return norm === 'fred again' ? 'fred again' : null;
      },
      async getArtist(key) {
        return key === 'fred again' ? { key: 'fred again', name: 'Fred again..' } : null;
      },
    },
  );
  assert.equal(b.artistKey, 'fred again');
  assert.equal(b.artistName, 'Fred again..');
});

test('Slice 1: series-based afterparty anchoring infers date/metro without copying parent venue or festival format', async () => {
  const b = await decomposeBlurb(
    { name: 'Dreamstate SoCal Afterparty', year: 2023 },
    {
      async resolveArtistKey() {
        return null;
      },
      async findSeriesByAliases() {
        return [{ slug: 'dreamstate-socal', name: 'Dreamstate SoCal', kind: 'festival', city: 'San Bernardino', region: 'CA' }];
      },
      async listEventSummaries() {
        return [];
      },
      async listEditionsBySeriesSlugs(slugs) {
        if (!slugs.includes('dreamstate-socal')) return [];
        return [
          {
            id: 'ed-ds-2023',
            name: 'Dreamstate SoCal 2023',
            year: 2023,
            startDate: '2023-11-17',
            venue: 'Queen Mary Waterfront',
            city: 'Long Beach',
            region: 'CA',
            status: 'verified',
          },
        ];
      },
    },
  );
  assert.equal(b.seriesSlug, 'dreamstate-socal');
  assert.equal(b.anchorSource, 'edition');
  assert.equal(b.anchorDate, '2023-11-17');
  assert.deepEqual(b.dateWindow, { from: '2023-11-16', to: '2023-11-18' });
  assert.equal(b.anchorCity, 'Long Beach');
  assert.equal(b.anchorRegion, 'CA');
  assert.equal(b.venueHint, undefined);
  assert.equal(b.inferredFormat?.format, 'afterparty');
});

test('Slice 1: guessFormat respects isAfterparty guard and unambiguous venueDefaultFormat', async () => {
  const { guessFormat } = await import('../src/server/events/formatGuess.ts');
  assert.equal(guessFormat({ name: 'Dreamstate Afterparty', festival: true, isAfterparty: true })?.format, 'afterparty');
  assert.equal(guessFormat({ name: 'Untitled Night', festival: true, isAfterparty: true }), null);
  assert.equal(guessFormat({ name: 'Zedd in the Park', festival: true, festivalReason: 'Matched series: Zedd in the Park' })?.format, 'festival');
  assert.equal(guessFormat({ name: 'Random Show', venueDefaultFormat: 'club_night' })?.format, 'club_night');
  assert.equal(guessFormat({ name: 'Random Show', venueDefaultFormat: 'not_a_real_format' }), null);
});

test('Slice 1: Tier 0 unique-edition short-circuits external finders; 2+ editions do not short-circuit', async () => {
  let externalCalls = 0;
  const spyFinder: DetailFinder = {
    id: 'setlistfm',
    enabled: () => true,
    withoutYear: true,
    async find() {
      externalCalls += 1;
      return [];
    },
  };
  const makeStore = (count: number) => ({
    async resolveArtistKey() {
      return null;
    },
    async findSeriesByAliases() {
      return [{ slug: 'coachella', name: 'Coachella', kind: 'festival', city: 'Indio', region: 'CA' }];
    },
    async listEditionsBySeriesSlugs() {
      return Array.from({ length: count }, (_, i) => ({
        id: `ed-c-${i + 1}`,
        name: `Coachella 2024 Weekend ${i + 1}`,
        year: 2024,
        startDate: i === 0 ? '2024-04-12' : '2024-04-19',
        venue: 'Empire Polo Club',
        city: 'Indio',
        region: 'CA',
        status: 'verified',
      }));
    },
  });

  let diag1: DetailsLookupDiagnostics | undefined;
  const res1 = await researchEvent(newEvent('Coachella 2024', NOW), [spyFinder], fakeFetcher({}).fetcher, NOW, undefined, undefined, {
    store: makeStore(1),
    onDiagnostics: (d) => { diag1 = d; },
  });
  assert.equal(externalCalls, 0);
  assert.equal(diag1?.blurb.tier0ShortCircuit, true);
  assert.equal(res1.details.status, 'choose');
  assert.equal(res1.details.candidates[0]?.origin, 'catalog_tier0');
  assert.equal(res1.details.candidates[0]?.chooseOnly, true);

  let diag2: DetailsLookupDiagnostics | undefined;
  const res2 = await researchEvent(newEvent('Coachella 2024', NOW), [spyFinder], fakeFetcher({}).fetcher, NOW, undefined, undefined, {
    store: makeStore(2),
    onDiagnostics: (d) => { diag2 = d; },
  });
  assert.equal(externalCalls, 1);
  assert.equal(diag2?.blurb.tier0ShortCircuit, false);
  assert.equal(res2.details.candidates.length, 2);
  assert.ok(res2.details.candidates.every((c) => c.chooseOnly === true && c.origin === 'catalog_tier0'));
});

test('Slice 2: checkedCandidate validates US/CA region fallback and leaves international region null', () => {
  const us = checkedCandidate(
    { name: 'Seven Lions after party', year: 2024 },
    'https://www.shazam.com/event/1',
    'Sep 27, 2024 Gothic Theatre 3263 S Broadway, 80113, Englewood, CO, United States',
    {
      dateQuote: 'Sep 27, 2024',
      venue: 'Gothic Theatre',
      city: 'Englewood',
      region: null,
      country: 'United States',
      placeQuote: 'Gothic Theatre 3263 S Broadway, 80113, Englewood, CO, United States',
    },
  );
  assert.equal(us?.region, 'CO');

  const intl = checkedCandidate(
    { name: 'Berlin Club Night', year: 2024 },
    'https://example.com/berlin',
    'Nov 2, 2024 Berghain, Berlin, Germany',
    {
      dateQuote: 'Nov 2, 2024',
      venue: 'Berghain',
      city: 'Berlin',
      region: null,
      country: 'Germany',
      placeQuote: 'Berghain, Berlin, Germany',
    },
  );
  assert.equal(intl?.region, undefined);
});

test('Slice 2: Rule 3 guessFormat handles multi-day, multi-stage, bill >= 8 and never infers solo concert', async () => {
  const { guessFormat } = await import('../src/server/events/formatGuess.ts');
  assert.equal(guessFormat({ name: 'Summer Event', startDate: '2026-06-12', endDate: '2026-06-14' })?.format, 'festival');
  assert.equal(guessFormat({ name: 'Weekend Gather', stageCount: 3 })?.format, 'festival');
  assert.equal(guessFormat({ name: 'Night Out', billSize: 10 })?.format, 'festival');
  assert.equal(guessFormat({ name: 'Night Out', billSize: 1 }), null);
  assert.equal(guessFormat({ name: 'Night Out Afterparty', billSize: 12, isAfterparty: true })?.format, 'afterparty');
});

test('Slice 2: batched performer staging filters noise and never auto-creates canonical artists', async () => {
  let resolveBatchCalls = 0;
  const noisyFinder: DetailFinder = {
    id: 'ticketmaster',
    enabled: () => true,
    async find() {
      return [
        {
          id: 'tm-1',
          name: 'Insomniac Night',
          startDate: '2026-08-15',
          venue: 'Exchange LA',
          city: 'Los Angeles, CA',
          region: 'CA',
          performers: [
            { name: 'Seven Lions', sourceType: 'ticketmaster', sourceUrl: 'https://www.ticketmaster.com/event/1' },
            { name: 'Doors 10PM', sourceType: 'ticketmaster', sourceUrl: 'https://www.ticketmaster.com/event/1' },
            { name: 'Local Support', sourceType: 'ticketmaster', sourceUrl: 'https://www.ticketmaster.com/event/1' },
            { name: 'Special Guests', sourceType: 'ticketmaster', sourceUrl: 'https://www.ticketmaster.com/event/1' },
            { name: 'Insomniac Presents', sourceType: 'ticketmaster', sourceUrl: 'https://www.ticketmaster.com/event/1' },
            { name: 'Unknown Opener', sourceType: 'ticketmaster', sourceUrl: 'https://www.ticketmaster.com/event/1' },
          ],
          sources: [{ sourceType: 'ticketmaster', sourceUrl: 'https://www.ticketmaster.com/event/1', fields: ['startDate', 'venue', 'city', 'region'] }],
        },
      ];
    },
  };
  const res = await researchEvent(newEvent('Insomniac Night 2026', NOW), [noisyFinder], fakeFetcher({}).fetcher, NOW, undefined, undefined, {
    store: {
      async resolveArtistKeys(names) {
        resolveBatchCalls += 1;
        assert.ok(names.includes('seven lions'));
        assert.ok(!names.includes('doors 10pm'));
        assert.ok(!names.includes('local support'));
        return new Map([['seven lions', 'seven lions']]);
      },
      async listVenuesByAliases() {
        return new Map([['exchange la', [{ id: 'v-exla', name: 'Exchange LA', city: 'Los Angeles', region: 'CA', defaultFormat: 'club_night' }]]]);
      },
    },
  });
  assert.equal(resolveBatchCalls, 1);
  const cand = res.details.candidates[0];
  assert.equal(cand?.inferredFormat?.format, 'club_night');
  assert.deepEqual(cand?.stagedPerformers, [
    { rawName: 'Seven Lions', artistKey: 'seven lions', role: 'unknown' },
    { rawName: 'Unknown Opener', artistKey: null, role: 'unknown' },
  ]);
});

test('Slice 2.5: mergeStructuredByProvider preserves existing entries when a provider returns empty', async () => {
  const { mergeStructuredByProvider } = await import('../scripts/record-golden-cassettes.ts');
  const existing = [
    { sourceType: 'clashfinder' as const, sourceUrl: 'https://clashfinder.com/s/abgt2022/', name: 'ABGT Weekender', startDate: '2022-07-22' },
    { sourceType: 'setlistfm' as const, sourceUrl: 'https://www.setlist.fm/old', name: 'Seven Lions', startDate: '2023-04-01' },
  ];
  const incoming = [
    { sourceType: 'setlistfm' as const, sourceUrl: 'https://www.setlist.fm/new', name: 'Seven Lions', tourName: 'Beyond the Veil', startDate: '2023-04-01' },
  ];
  const merged = mergeStructuredByProvider(existing, incoming);
  assert.equal(merged.length, 2);
  assert.equal(merged.find((r) => r.sourceType === 'clashfinder')?.sourceUrl, 'https://clashfinder.com/s/abgt2022/');
  assert.equal(merged.find((r) => r.sourceType === 'setlistfm')?.tourName, 'Beyond the Veil');
});

test('Slice 2.5: blurb resolves full-title afterparty series via unstripped seriesPhrases while keeping afterparty format', async () => {
  const b = await decomposeBlurb(
    { name: 'Seven Lions red rocks after party', year: 2024 },
    {
      async resolveArtistKey(norm) {
        return norm === 'seven lions' ? 'seven lions' : null;
      },
      async getArtist(key) {
        return key === 'seven lions' ? { key: 'seven lions', name: 'Seven Lions' } : null;
      },
      async findSeriesByAliases(phrases) {
        if (phrases.some((p) => normalizeName(p) === 'seven lions red rocks after party')) {
          return [{ slug: 'seven-lions-red-rocks-after-party', name: 'Seven Lions red rocks after party', kind: 'festival' }];
        }
        return [];
      },
    },
  );
  assert.equal(b.seriesSlug, 'seven-lions-red-rocks-after-party');
  assert.equal(b.isAfterparty, true);
  assert.equal(b.inferredFormat?.format, 'afterparty');
});

test('Slice 2.5: batched post-resolution findSeriesByAliases matches Setlist.fm tourName and Brave ticketing title in 1 call', async () => {
  let seriesCalls = 0;
  const finder: DetailFinder = {
    id: 'setlistfm',
    enabled: () => true,
    withoutYear: true,
    async find() {
      return [
        {
          id: 'sfm-1',
          name: 'Fred again..',
          tourName: "places we've never been tour",
          startDate: '2024-09-19',
          venue: 'Ball Arena',
          city: 'Denver, CO',
          region: 'CO',
          sources: [{ sourceType: 'setlistfm', sourceUrl: 'https://www.setlist.fm/1', fields: ['startDate', 'venue', 'city', 'region'] }],
        },
        {
          id: 'brv-1',
          name: 'Oliver Smith',
          startDate: '2025-05-03',
          sources: [
            {
              sourceType: 'discovered',
              sourceUrl: 'https://shotgun.live/1',
              fields: ['startDate'],
              quote: "Oliver Smith 'footprints' Album Tour, Seattle · Shotgun Tickets",
            },
          ],
        },
      ];
    },
  };
  const res = await researchEvent(newEvent('Fred again.. 2024', NOW), [finder], fakeFetcher({}).fetcher, NOW, undefined, undefined, {
    store: {
      async resolveArtistKey() {
        return null;
      },
      async findSeriesByAliases(phrases) {
        seriesCalls += 1;
        const out = [];
        if (phrases.some((p) => normalizeName(p).includes('places we ve never been'))) {
          out.push({ slug: 'places-we-ve-never-been-tour', name: "Fred Again..: places we've never been tour", kind: 'tour' });
        }
        if (phrases.some((p) => normalizeName(p).includes('footprints album tour'))) {
          out.push({ slug: 'oliver-smith-footprints-album-tour', name: 'Oliver Smith: Footprints Album Tour', kind: 'tour' });
        }
        return out;
      },
    },
  });
  // 1 call in decomposeBlurb + at most 1 batched call post-resolution.
  assert.ok(seriesCalls <= 2);
  assert.equal(res.details.candidates.find((c) => c.id === 'sfm-1')?.seriesSlug, 'places-we-ve-never-been-tour');
  assert.equal(res.details.candidates.find((c) => c.id === 'brv-1')?.seriesSlug, 'oliver-smith-footprints-album-tour');
});

test('Slice 2.5: hint-aware leavesGap allows Brave on unmatched city/date hint and suppresses on unhinted bare-artist stub', async () => {
  const { leavesGap } = await import('../src/server/events/details.ts');
  const stub = newEvent('Laszewo 2027', NOW);
  const stops = [
    {
      id: 'tm-1',
      name: 'Laszewo',
      startDate: '2027-01-07',
      venue: 'Club A',
      city: 'Austin, TX',
      sources: [{ sourceType: 'ticketmaster' as const, sourceUrl: 'https://www.ticketmaster.com/1', fields: ['startDate', 'venue', 'city'] as const }],
    },
  ];
  assert.equal(leavesGap(stub, stops as any), false);
  assert.equal(leavesGap(stub, stops as any, { city: 'Seattle' }), true);
  assert.equal(leavesGap(stub, stops as any, { dateWindow: { from: '2027-01-29', to: '2027-01-31' } }), true);
  assert.equal(leavesGap(stub, stops as any, { city: 'Austin' }), false);
});

test('Slice 3: 4-state inferredFormat selection, club vs festival performer defaults, provenance, and cache key', async () => {
  const {
    candidateCacheKey,
    candidateProvenanceLabel,
    initialFormatSelection,
    initialPerformerSelection,
  } = await import('../src/components/CheckDetails.tsx');

  // 4-state format UI
  assert.equal(initialFormatSelection(null, null).mode, 'hidden');
  assert.equal(initialFormatSelection(null, { format: 'club_night', reason: 'Venue default' }).mode, 'default_on');
  assert.equal(initialFormatSelection('club_night', { format: 'club_night', reason: 'Venue default' }).mode, 'confirmed');
  const conflict = initialFormatSelection('concert', { format: 'festival', reason: 'Multi-day' });
  assert.equal(conflict.mode, 'conflict');
  if (conflict.mode === 'conflict') {
    assert.equal(conflict.replaceFormat, true);
    assert.equal(conflict.currentLabel, 'Concert');
    assert.equal(conflict.label, 'Festival');
  }

  // Performer defaults: club <= 6 checked, festival > 6 or format === 'festival' unchecked, unlinked excluded, existing Added excluded.
  const clubPerfs = [
    { rawName: 'Seven Lions', artistKey: 'seven lions', role: 'unknown' as const },
    { rawName: 'Already Added', artistKey: 'already added', role: 'unknown' as const },
    { rawName: 'Unlinked Act', artistKey: null, role: 'unknown' as const },
  ];
  const clubSel = initialPerformerSelection(clubPerfs, ['already added'], 'club_night');
  assert.deepEqual(clubSel.checked, ['seven lions']);
  assert.equal(clubSel.isFestivalBill, false);

  const festSel = initialPerformerSelection(clubPerfs, ['already added'], 'festival');
  assert.deepEqual(festSel.checked, []);
  assert.equal(festSel.isFestivalBill, true);

  // Provenance labels
  assert.equal(candidateProvenanceLabel({ id: '1', origin: 'catalog_tier0', sources: [] }), 'From catalog');
  assert.equal(candidateProvenanceLabel({ id: '2', origin: 'snippet', sources: [] }), 'From search preview');
  assert.equal(candidateProvenanceLabel({ id: '3', origin: 'pasted', sources: [] }), 'From pasted text');
  assert.equal(
    candidateProvenanceLabel({ id: '4', sources: [{ sourceType: 'ticketmaster', sourceUrl: 'https://tm.example', fields: [] }] }),
    'From Ticketmaster',
  );
  assert.equal(
    candidateProvenanceLabel({ id: '5', sources: [{ sourceType: 'discovered', sourceUrl: 'https://web.example', fields: [], readBy: 'gemini' }] }),
    'From web page',
  );

  // Keyed (eventId, effectiveSearchQuery) retention invalidates on query or event change
  assert.equal(candidateCacheKey('ev-1', 'Seven Lions  Afterparty'), candidateCacheKey('ev-1', 'seven lions afterparty'));
  assert.notEqual(candidateCacheKey('ev-1', 'Seven Lions'), candidateCacheKey('ev-1', 'Seven Lions Gothic'));
  assert.notEqual(candidateCacheKey('ev-1', 'Seven Lions'), candidateCacheKey('ev-2', 'Seven Lions'));
});

test('Slice 3: pasteEventText deprioritizes Order Date when show date exists and preserves solitary/same-clause show dates', () => {
  const receipt = 'Order Date: Aug 1, 2024\nShow Date: Sep 27, 2024\nVenue: Gothic Theatre\nEnglewood, CO';
  const parsed = parsePastedEventText(receipt);
  assert.equal(parsed?.startDate, '2024-09-27');
  assert.equal(parsed?.chooseOnly, true);

  const sameLine = 'Order #8421 — Show Date: Oct 12, 2024\nVenue: Exchange LA\nLos Angeles, CA';
  const parsedSameLine = parsePastedEventText(sameLine);
  assert.equal(parsedSameLine?.startDate, '2024-10-12');
  assert.equal(parsedSameLine?.chooseOnly, true);

  const solitary = 'Purchased on: Nov 2, 2024\nVenue: Shrine Expo Hall\nLos Angeles, CA';
  const parsedSolitary = parsePastedEventText(solitary);
  assert.equal(parsedSolitary?.startDate, '2024-11-02');
  assert.equal(parsedSolitary?.chooseOnly, true);
});

test('Slice 3: POST /details/pick enforces replaceFormat guard, skips null artistKey, keeps title immutable, and logs allowlisted telemetry', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'slice3-pick-'));
  const store = new FileLineupStore(dir);

  const base = {
    ...newEvent('Seven Lions red rocks after party', NOW),
    format: 'concert',
    details: {
      status: 'choose' as const,
      checkedAt: NOW.toISOString(),
      notes: [],
      candidates: [
        {
          id: 'c-after',
          editionId: 'ed-parent-festival', // must NOT bind on afterparty
          name: 'Seven Lions at Gothic Theatre',
          startDate: '2024-09-27',
          venue: 'Gothic Theatre',
          city: 'Englewood',
          region: 'CO',
          seriesName: 'Red Rocks',
          origin: 'snippet' as const,
          inferredFormat: { format: 'afterparty', by: 'name' as const, reason: 'Name says after party' },
          sources: [
            {
              sourceType: 'discovered' as const,
              sourceUrl: 'https://secret.example/ticket?id=999',
              fields: ['startDate', 'venue', 'city', 'region'] as Array<'startDate' | 'venue' | 'city' | 'region'>,
            },
          ],
        },
      ],
    },
  };
  await store.putEvent(base);

  const app = express();
  app.use(express.json());
  app.use('/api', eventsRouter({ store, fetcher: fakeFetcher({}).fetcher, now: () => NOW } as any, { kick: () => undefined }, []));

  // 1. Without replaceFormat: format stays 'concert', editionId is NOT bound on afterparty, null artistKey ignored, title immutable.
  const r1 = await dispatch(app, {
    method: 'POST',
    url: `/api/events/${base.id}/details/pick`,
    body: {
      candidateId: 'c-after',
      resolutionOrigin: 'snippet',
      format: 'afterparty',
      performers: [
        { rawName: 'Seven Lions', artistKey: 'seven lions' },
        { rawName: 'Secret Unlinked Opener', artistKey: null },
      ],
    },
  });
  assert.equal(r1.status, 200);
  const ev1 = r1.json().event;
  assert.equal(ev1.name, 'Seven Lions red rocks after party');
  assert.notEqual(ev1.editionId, 'ed-parent-festival');
  assert.ok(ev1.editionId, 'expected non-edition pick with startDate to link a provisional draft edition');
  const draftEd = await store.getEdition(ev1.editionId);
  assert.equal(draftEd?.status, 'provisional');
  assert.equal(draftEd?.name, 'Seven Lions red rocks after party');
  assert.equal(draftEd?.venue, 'Gothic Theatre');
  assert.equal(draftEd?.city, 'Englewood');
  assert.equal(draftEd?.region, 'CO');
  assert.equal(ev1.format, 'concert');
  assert.equal(ev1.seen?.length, 1);
  assert.equal(ev1.seen?.[0]?.key, 'seven lions');

  const logs = await store.listActivity(20);
  const telRow = logs.find((l: any) => l.field === 'resolutionOrigin');
  assert.ok(telRow);
  const serialized = JSON.stringify(telRow);
  assert.ok(!serialized.includes('Secret Unlinked Opener'));
  assert.ok(!serialized.includes('Seven Lions'));
  assert.ok(!serialized.includes('secret.example'));
  assert.equal((telRow.after as any).performersAddedCount, 1);
  assert.ok((telRow.after as any).acceptedFields.includes('performers'));
  assert.ok(!(telRow.after as any).acceptedFields.includes('format'));

  // 2. With replaceFormat: true -> format updates cleanly.
  const ev2Seed = { ...ev1, details: base.details };
  await store.putEvent(ev2Seed);
  const r2 = await dispatch(app, {
    method: 'POST',
    url: `/api/events/${base.id}/details/pick`,
    body: {
      candidateId: 'c-after',
      resolutionOrigin: 'snippet',
      format: 'afterparty',
      replaceFormat: true,
    },
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.json().event.format, 'afterparty');
});

test('geminiReader records fetch-outcome counters in details_lookup diagnostics without leaking URLs or HTML', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  const prevReader = globalThis.fetch;
  try {
    const blocked403 = 'https://blocked403.example/event/1';
    const blocked429 = 'https://blocked429.example/event/2';
    const error500 = 'https://error500.example/event/3';
    const thrownUrl = 'https://timeout.example/event/4';
    const offTopicUrl = 'https://offtopic.example/event/5';
    const SECRET_HTML = 'SUPER_SECRET_OFFTOPIC_HTML_BODY_XYZ789';

    const fetcher = {
      async get(url: string) {
        if (url.startsWith('https://api.search.brave.com/')) {
          return {
            url,
            status: 200,
            headers: {},
            body: JSON.stringify({
              web: {
                results: [
                  { url: blocked403, title: 'Seven Lions Red Rocks 2024', description: 'Show info' },
                  { url: blocked429, title: 'Seven Lions Red Rocks 2024', description: 'Show info' },
                  { url: error500, title: 'Seven Lions Red Rocks 2024', description: 'Show info' },
                  { url: thrownUrl, title: 'Seven Lions Red Rocks 2024', description: 'Show info' },
                  { url: offTopicUrl, title: 'Seven Lions Red Rocks 2024', description: 'Show info' },
                ],
              },
            }),
          };
        }
        if (url === blocked403) return { url, status: 403, headers: {}, body: 'Forbidden' };
        if (url === blocked429) return { url, status: 429, headers: {}, body: 'Rate limited' };
        if (url === error500) return { url, status: 500, headers: {}, body: 'Internal Error' };
        if (url === thrownUrl) throw new Error('network timeout');
        if (url === offTopicUrl) return { url, status: 200, headers: {}, body: `<html><body>Unrelated festival page header padding text before body ${SECRET_HTML}</body></html>` };
        return { url, status: 404, headers: {}, body: '' };
      },
    };

    const dummyReader = {
      async extractEventDetails() {
        throw new Error('should not call reader when no page passes namesEvent');
      },
    };

    const ev = newEvent('seven lions red rocks 2024', NOW);
    let diag: DetailsLookupDiagnostics | undefined;
    await researchEvent(ev, [braveFinder], fetcher as any, NOW, geminiReader(dummyReader as any, ev.id, () => NOW), undefined, {
      onDiagnostics: (d) => { diag = d; },
    });

    assert.ok(diag?.deep);
    assert.equal(diag.deep.braveResultCount, 5);
    assert.equal(diag.deep.pagesAttempted, 4);
    assert.equal(diag.deep.fetchBlockedCount, 2);
    assert.equal(diag.deep.fetchErrorCount, 2);
    assert.equal(diag.deep.pagesFailedNamesEvent, 0);
    assert.equal(diag.deep.fetchedCandidateCount, 0);

    const serialized = JSON.stringify(diag);
    for (const secret of [blocked403, blocked429, error500, thrownUrl, offTopicUrl, SECRET_HTML]) {
      assert.ok(!serialized.includes(secret), `diagnostics must not leak ${secret}`);
    }
  } finally {
    globalThis.fetch = prevReader;
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('hotfix: afterparty braveResults with anchor dateWindow keeps Gothic Theatre / party-guru result lacking Morrison', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const { fetcher } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: {
          web: {
            results: [
              {
                url: 'https://party-guru.com/seven-lions-afterparty',
                title: 'Seven Lions Official Red Rocks After Party',
                description: 'Friday September 27, 2024 at Gothic Theatre, Englewood, CO.',
              },
            ],
          },
        },
      },
    });
    const hits = await braveResults(
      {
        name: 'Seven Lions red rocks after party',
        artistName: 'Seven Lions',
        city: 'Morrison, CO',
        dateWindow: { from: '2024-09-26', to: '2024-09-28' },
      },
      fetcher,
    );
    assert.equal(hits.length, 1);
    assert.equal(hits[0].url, 'https://party-guru.com/seven-lions-afterparty');
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('hotfix: POST /events/:id/details hydrates Tier 0 editionId & editionFormat without completeEditionLink, and survives BudgetExhausted via runReserved', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'ct-hotfix-')));
  const ev = newEvent('ABGT Weekender 2022-07-22', NOW);
  await store.putEvent(ev);
  const ed = {
    id: 'ed-abgt-2022',
    name: 'Above & Beyond Group Therapy Weekender',
    seriesSlug: 'abgt-weekender',
    seriesName: 'ABGT Weekender',
    seriesKind: 'festival' as const,
    year: 2022,
    startDate: '2022-07-22',
    endDate: '2022-07-24',
    venue: 'The Gorge Amphitheatre',
    city: 'George',
    region: 'WA',
    country: 'United States',
    status: 'verified' as const,
    format: 'festival',
    performances: [],
    sources: [],
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
  (store as any).getEdition = async (id: string) => (id === ed.id ? ed : null);
  (store as any).getEditionHeader = async (id: string) => (id === ed.id ? ed : null);
  (store as any).findSeriesByAliases = async () => [{ slug: 'abgt-weekender', name: 'ABGT Weekender', kind: 'festival', aliases: ['abgt weekender'] }];
  (store as any).listEditionsBySeriesSlugs = async () => [ed];

  const noopFinder: DetailFinder = { id: 'ticketmaster', enabled: () => true, async find() { return []; } };
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    eventsRouter(
      { store, fetcher: fakeFetcher({}).fetcher, now: () => NOW } as any,
      { kick: () => undefined },
      [noopFinder],
    ),
  );

  // 1. Tier 0 unique verified edition auto-match hydrates editionId + editionFormat.
  const res = await dispatch(app, { method: 'POST', url: `/api/events/${ev.id}/details`, body: {} });
  assert.equal(res.status, 200);
  const body = res.json() as { event: { editionId?: string; editionFormat?: string; details: { status: string } } };
  assert.equal(body.event.details.status, 'matched');
  assert.equal(body.event.editionId, 'ed-abgt-2022');
  assert.equal(body.event.editionFormat, 'festival');

  // 2. Under tight BudgetExhausted at ordinary ceiling, saveEvent still succeeds via runReserved -> HTTP 200.
  const ev2 = newEvent('Budget Test Show 2024', NOW);
  await store.putEvent(ev2);
  const tight = makeBudget();
  tight.limit = 8;
  tight.reserve = 4; // ordinary ceiling = 4
  const bRes = await runWithBudget(tight, async () => {
    tight.used = 4; // ordinary exhausted; reserve (4) still available
    return dispatch(app, { method: 'POST', url: `/api/events/${ev2.id}/details`, body: {} });
  });
  assert.equal(bRes.status, 200);
});

test('hotfix: candidateRowParts dedupes Denver, CO + CO, and CheckDetails shows Anchored to pill and paste toggle after dismiss', () => {
  const parts = candidateRowParts({
    id: 'c1',
    name: 'Seven Lions',
    startDate: '2024-12-30',
    venue: 'Colorado Convention Center',
    city: 'Denver, CO',
    region: 'CO',
    sources: [{ sourceType: 'setlistfm', sourceUrl: 'https://setlist.fm/1', fields: ['startDate', 'venue', 'city', 'region'] }],
  });
  assert.equal(parts.place, 'Denver, CO');

  const html = renderToStaticMarkup(
    createElement(CheckDetails, {
      busy: false,
      geminiBusy: false,
      checkedAt: NOW.toISOString(),
      status: 'resolved',
      candidates: [],
      notes: ['anchor: using 2024-09-27 (±1 day) in Morrison, CO from matching event.'],
      lineupStatus: null,
      suggestions: [],
      onCheck: () => undefined,
      onGemini: () => undefined,
      onPick: () => undefined,
      onNone: () => undefined,
      onPasteText: () => undefined,
      onSearchAs: () => undefined,
    }),
  );
  assert.ok(html.includes('Anchored to: 2024-09-27 (±1 day) in Morrison, CO from matching event'));
  assert.ok(html.includes('Paste event / ticket text…'));
});

test('mergeSlimEvents preserves richer in-memory details across slim GET /api/events polls and applies real status transitions', () => {
  const rich = {
    ...newEvent('Seven Lions red rocks after party', NOW),
    id: 'ev-1',
    updatedAt: '2026-12-26T01:00:00.000Z',
    details: {
      status: 'needs_date' as const,
      checkedAt: '2026-12-26T01:00:00.000Z',
      notes: ['anchor: using 2024-09-27 (±1 day) in Morrison, CO from matching event.'],
      candidates: [],
    },
  };
  const slimSame = {
    ...rich,
    details: { status: 'needs_date' as const, notes: [], candidates: [] },
  };
  const merged = mergeSlimEvents([rich], [slimSame]);
  assert.equal(merged[0].details.checkedAt, '2026-12-26T01:00:00.000Z');
  assert.deepEqual(merged[0].details.notes, rich.details.notes);

  const transitioned = {
    ...rich,
    updatedAt: '2026-12-26T01:01:00.000Z',
    details: { status: 'choose' as const, notes: ['found 1'], candidates: [] },
  };
  const mergedTransition = mergeSlimEvents([rich], [transitioned]);
  assert.equal(mergedTransition[0].details.status, 'choose');
  assert.deepEqual(mergedTransition[0].details.notes, ['found 1']);

  // Guard: EventDetail (via useEventDrafts) resets openRow only when event.id changes, never on whole event reference.
  const src = readFileSync(path.join(process.cwd(), 'src/components/event-detail/useEventDrafts.ts'), 'utf8');
  assert.match(src, /setOpenRow\(null\);\s*\},\s*\[event\.id\]\);/);
});

test('webQuery deduplicates city/venue with space-padded token boundaries', () => {
  // Duplicate "Denver" in 4+ word name is dropped.
  assert.equal(
    webQuery({ name: 'seven lions after party denver', year: 2024, city: 'Denver, CO' }),
    'seven lions after party denver 2024',
  );
  // Token boundary: "LA" must NOT collide with "Black".
  assert.equal(
    webQuery({ name: 'Black Tiger Sex Machine', year: 2024, city: 'LA, CA' }),
    'Black Tiger Sex Machine 2024 LA',
  );
});

test('tourSuffixVariants matches Setlist.fm tourName without trailing "tour" to canonical -tour slug and blocks generic single words', async () => {
  assert.deepEqual(tourSuffixVariants("places we've never been"), ["places we've never been tour"]);
  assert.deepEqual(tourSuffixVariants('The Last Goodbye Tour'), ['The Last Goodbye']);
  // Negative guardrails: short or generic words never produce synthetic "-tour" variants.
  assert.deepEqual(tourSuffixVariants('live'), []);
  assert.deepEqual(tourSuffixVariants('tour'), []);
  assert.deepEqual(tourSuffixVariants('show'), []);
  assert.deepEqual(tourSuffixVariants('night live'), []);

  // Integration with researchEvent batched post-resolution series matching.
  const seenPhrases: string[] = [];
  const store: BlurbStore = {
    async findSeriesByAliases(phrases: string[]) {
      seenPhrases.push(...phrases);
      if (phrases.some((p) => p.toLowerCase() === "places we've never been tour")) {
        return [{ slug: 'places-we-ve-never-been-tour', name: "Fred Again..: places we've never been tour", kind: 'tour' }];
      }
      return [];
    },
  };
  const setlistFinder: DetailFinder = {
    id: 'setlistfm',
    enabled: () => true,
    withoutYear: true,
    async find() {
      return [
        {
          id: 's1',
          name: 'Fred again..',
          tourName: "places we've never been",
          startDate: '2024-09-20',
          venue: 'Ball Arena',
          city: 'Denver, CO',
          sources: [{ sourceType: 'setlistfm', sourceUrl: 'https://setlist.fm/1', fields: ['startDate', 'venue', 'city'] }],
        },
      ];
    },
  };
  const ev = newEvent('Fred again.. 2024', NOW);
  const res = await researchEvent(ev, [setlistFinder], fakeFetcher({}).fetcher, NOW, undefined, undefined, { store });
  assert.ok(seenPhrases.some((p) => p.toLowerCase() === "places we've never been tour"));
  assert.equal(res.details.candidates[0]?.seriesSlug, 'places-we-ve-never-been-tour');
});

test('Slice 85.25: structured miss emits isColdLookup=true & missReason=needs_deep, and first deep run sets deepRetryAttempt=1', async () => {
  const emptyFinder: DetailFinder = { id: 'ticketmaster', enabled: () => true, find: async () => [] };
  const ev = newEvent('Underground Warehouse Night 2025', NOW);
  let diag1: DetailsLookupDiagnostics | undefined;
  await researchEvent(ev, [emptyFinder], fakeFetcher({}).fetcher, NOW, undefined, undefined, {
    onDiagnostics: (d) => { diag1 = d; },
  });
  assert.ok(diag1);
  assert.equal(diag1.isColdLookup, true);
  assert.equal(diag1.missReason, 'needs_deep');
  assert.equal(diag1.deepRetryAttempt, undefined);

  let diag2: DetailsLookupDiagnostics | undefined;
  const noopReader = { read: async () => [] };
  await researchEvent(ev, [emptyFinder], fakeFetcher({}).fetcher, NOW, noopReader, undefined, {
    onDiagnostics: (d) => { diag2 = d; },
  });
  assert.ok(diag2);
  assert.equal(diag2.isColdLookup, true);
  assert.equal(diag2.missReason, 'discovery_empty');
  assert.equal(diag2.deepRetryAttempt, 1);
});

test('CheckDetails disables Apply while pickBusy and renders inline role=alert error', () => {
  const html = renderToStaticMarkup(
    createElement(CheckDetails, {
      inline: true,
      busy: false,
      geminiBusy: false,
      pickBusy: true,
      error: 'That suggestion is no longer available. Refreshed with the latest results — try Apply again.',
      checkedAt: NOW.toISOString(),
      status: 'choose',
      candidates: [
        {
          id: 'cand-1',
          startDate: '2019-06-28',
          sources: [{ sourceType: 'discovered', sourceUrl: 'https://example.test/1', fields: ['startDate'] }],
        },
      ],
      notes: [],
      lineupStatus: null,
      suggestions: [],
      onCheck: () => {},
      onGemini: () => {},
      onPick: () => {},
      onNone: () => {},
    }),
  );
  assert.match(html, /role="alert"[^>]*>That suggestion is no longer available\./);
  assert.match(html, /disabled=""[^>]*>.*Apply/s);
});

test('Slice 86.2: matchesTypedEvent handles artist+venue, one-way city abbreviations, afterparties, and rejects venue-only traps', () => {
  // Artist + venue fused without "at" matches JSON-LD split across name + location.name.
  assert.equal(
    matchesTypedEvent('carly rae jepsen bill graham', {
      names: ['Carly Rae Jepsen'],
      venue: 'Bill Graham Civic Auditorium',
      city: 'San Francisco, CA',
    }),
    true,
  );
  // Rule B: venue-only match for a different artist on the same night is rejected.
  assert.equal(
    matchesTypedEvent('carly rae jepsen bill graham', {
      names: ['Zedd'],
      venue: 'Bill Graham Civic Auditorium',
      city: 'San Francisco, CA',
    }),
    false,
  );
  // One-way city abbreviation applies strictly against candidate.city.
  assert.equal(
    matchesTypedEvent('carly rae jepsen sf', {
      names: ['Carly Rae Jepsen'],
      venue: 'Bill Graham Civic Auditorium',
      city: 'San Francisco, CA',
    }),
    true,
  );
  // "dc" matches Washington, DC but NOT Washington state (Seattle, WA / Washington).
  assert.equal(
    matchesTypedEvent('carly rae jepsen dc', {
      names: ['Carly Rae Jepsen'],
      venue: '9:30 Club',
      city: 'Washington, DC',
    }),
    true,
  );
  assert.equal(
    matchesTypedEvent('carly rae jepsen dc', {
      names: ['Carly Rae Jepsen'],
      venue: 'Paramount Theatre',
      city: 'Seattle, Washington',
    }),
    false,
  );
  // Afterparty parity: "Seven Lions red rocks after party" matches Gothic Theatre JSON-LD.
  assert.equal(
    matchesTypedEvent(
      { name: 'Seven Lions red rocks after party', artistName: 'Seven Lions', isAfterparty: true },
      { names: ['Seven Lions'], venue: 'Gothic Theatre', city: 'Englewood, CO' },
    ),
    true,
  );
  // placeFromPage resolves venue + city from JSON-LD when user fused artist + venue.
  const html = `<script type="application/ld+json">${JSON.stringify({
    '@type': 'MusicEvent',
    name: 'Carly Rae Jepsen',
    startDate: '2019-06-28',
    location: {
      name: 'Bill Graham Civic Auditorium',
      address: { addressLocality: 'San Francisco', addressRegion: 'CA', addressCountry: 'United States' },
    },
  })}</script>`;
  const place = placeFromPage(html, 'carly rae jepsen bill graham', '2019-06-28');
  assert.equal(place?.venue, 'Bill Graham Civic Auditorium');
  assert.equal(place?.city, 'San Francisco, CA');
});

test('Slice 86.2: rankDiscoveredUrls ranks before root-domain dedupe, preserves 2-level ccTLDs, and honors maxPerRootDomain', () => {
  assert.equal(registrableRootDomain('https://www.ticketmaster.co.uk/event/1'), 'ticketmaster.co.uk');
  assert.equal(registrableRootDomain('https://www.eventbrite.co.uk/e/2'), 'eventbrite.co.uk');
  assert.equal(registrableRootDomain('https://sf.example.com/e/1'), 'example.com');

  const ranked1 = rankDiscoveredUrls(
    [
      { url: 'https://blog.example.org/review', title: 'Review' },
      { url: 'https://www.axs.com/events/123', title: 'AXS' },
      { url: 'https://sub1.example.com/low', title: 'No date' },
      { url: 'https://sub2.example.com/high', title: 'Show on June 28, 2019' },
      { url: 'https://www.ticketmaster.co.uk/event/1', title: 'Tickets' },
      { url: 'https://www.eventbrite.co.uk/e/2', title: 'Tickets' },
      { url: 'https://www.stubhub.com/tickets/99', title: 'StubHub' },
    ],
    { eventName: 'Carly Rae Jepsen', maxPerRootDomain: 1 },
  );
  // AXS excluded; sub2.example.com (scored higher due to date) wins over sub1.example.com;
  // ticketmaster.co.uk and eventbrite.co.uk stay distinct; stubhub demoted to end.
  assert.ok(!ranked1.urls.some((u) => u.includes('axs.com')));
  assert.ok(ranked1.urls.includes('https://sub2.example.com/high'));
  assert.ok(!ranked1.urls.includes('https://sub1.example.com/low'));
  assert.ok(ranked1.urls.includes('https://www.ticketmaster.co.uk/event/1'));
  assert.ok(ranked1.urls.includes('https://www.eventbrite.co.uk/e/2'));
  assert.equal(ranked1.urls[ranked1.urls.length - 1], 'https://www.stubhub.com/tickets/99');

  // maxPerRootDomain: 2 allows two distinct event pages on the same global platform (geminiReader).
  const ranked2 = rankDiscoveredUrls(
    [
      { url: 'https://dice.fm/event/1', title: 'Night 1' },
      { url: 'https://dice.fm/event/2', title: 'Night 2' },
      { url: 'https://dice.fm/event/3', title: 'Night 3' },
    ],
    { eventName: 'Carly Rae Jepsen', maxPerRootDomain: 2 },
  );
  assert.deepEqual(ranked2.urls, ['https://dice.fm/event/1', 'https://dice.fm/event/2']);
  assert.equal(ranked2.dedupedHosts, 1);
});

test('Slice 86.3: setlist.fm URL hydrator enforces FalseAuto=0 (!q.startDate -> chooseOnly), maxRetries=0, remaining>=8, and strips sets', async () => {
  assert.equal(
    extractSetlistFmId('https://www.setlist.fm/setlist/carly-rae-jepsen/2019/bill-graham-civic-auditorium-san-francisco-ca-1b917940.html'),
    '1b917940',
  );
  assert.equal(
    extractSetlistFmId('https://m.setlist.fm/setlist/carly-rae-jepsen/2019/bill-graham-civic-auditorium-san-francisco-ca-1b917940.html?ref=brave'),
    '1b917940',
  );
  assert.equal(extractSetlistFmId('https://example.com/not-setlist'), null);

  const prevKey = process.env.SETLISTFM_API_KEY;
  process.env.SETLISTFM_API_KEY = 'test-key';
  try {
    let seenMaxRetries: number | undefined;
    const fetcher = {
      async get(url: string, opts?: { maxRetries?: number }) {
        seenMaxRetries = opts?.maxRetries;
        assert.ok(url.includes('/rest/1.0/setlist/1b917940'));
        return {
          status: 200,
          url,
          headers: {},
          body: JSON.stringify({
            id: '1b917940',
            eventDate: '28-06-2019',
            artist: { name: 'Carly Rae Jepsen' },
            venue: {
              name: 'Bill Graham Civic Auditorium',
              city: { name: 'San Francisco', stateCode: 'CA', country: { name: 'United States' } },
            },
            tour: { name: 'The Dedicated Tour' },
            url: 'https://www.setlist.fm/setlist/carly-rae-jepsen/2019/bill-graham-civic-auditorium-san-francisco-ca-1b917940.html',
            sets: { set: [{ song: [{ name: 'Run Away With Me' }] }] },
          }),
        };
      },
    };
    const cand: import('../src/server/events/types.ts').DetailCandidate = {
      id: 'cand:test',
      startDate: '2019-06-28',
      sources: [
        {
          sourceType: 'discovered' as const,
          sourceUrl: 'https://www.setlist.fm/setlist/carly-rae-jepsen/2019/bill-graham-civic-auditorium-san-francisco-ca-1b917940.html',
          fields: ['startDate' as const],
          quote: 'June 28, 2019',
        },
      ],
    };
    // Year-only / undated query (!q.startDate) must keep chooseOnly: true (FalseAuto === 0).
    const stats = await hydrateDiscoveredCandidates([cand], { name: 'carly rae jepsen bill graham' }, fetcher as never);
    assert.equal(seenMaxRetries, 0);
    assert.equal(stats.attempted, 1);
    assert.equal(stats.hydrated, 1);
    assert.equal(cand.venue, 'Bill Graham Civic Auditorium');
    assert.equal(cand.city, 'San Francisco, CA');
    assert.equal(cand.country, 'United States');
    assert.equal((cand as any).tourName, 'The Dedicated Tour');
    assert.equal((cand as any).chooseOnly, true);
    assert.equal(cand.sources[0].sourceType, 'setlistfm');
    assert.equal((cand as any).performers?.[0]?.name, 'Carly Rae Jepsen');
    assert.equal((cand as any).sets, undefined, 'setlist.fm song lists must never be attached');

    // Budget guard: remaining < 8 skips hydration cleanly.
    const lowBudget = makeBudget();
    lowBudget.used = lowBudget.limit - 7;
    const cand2 = { ...cand, venue: undefined, city: undefined, sources: [cand.sources[1]] };
    const lowStats = await runWithBudget(lowBudget, () =>
      hydrateDiscoveredCandidates([cand2], { name: 'carly rae jepsen bill graham' }, fetcher as never),
    );
    assert.equal(lowStats.attempted, 0);
    assert.equal(lowStats.skippedBudget, 1);
  } finally {
    if (prevKey === undefined) delete process.env.SETLISTFM_API_KEY;
    else process.env.SETLISTFM_API_KEY = prevKey;
  }
});

test('Slice 86.3: candidateProvenance closes schema_ld auto-apply loophole and unifies labels + origins', () => {
  // Snippet startDate + schema_ld venue from addPlaces must stay tier: 'snippet' (NOT 'schema_ld').
  const snippetPlusPlace = candidateProvenance({
    id: 'c1',
    startDate: '2019-06-28',
    venue: 'Bill Graham Civic Auditorium',
    sources: [
      { sourceType: 'discovered', sourceUrl: 'https://example.test/1', fields: ['startDate'], quote: 'June 28, 2019' },
      { sourceType: 'discovered', sourceUrl: 'https://example.test/1', fields: ['venue'], quote: 'Bill Graham', readBy: 'schema_ld' },
    ],
  });
  assert.equal(snippetPlusPlace.tier, 'snippet');
  assert.equal(snippetPlusPlace.label, 'From web');

  // Verified schema_ld startDate qualifies for tier: 'schema_ld'.
  const verifiedLd = candidateProvenance({
    id: 'c2',
    startDate: '2019-06-28',
    venue: 'Bill Graham Civic Auditorium',
    sources: [
      { sourceType: 'discovered', sourceUrl: 'https://example.test/1', fields: ['startDate', 'venue'], quote: 'Bill Graham', readBy: 'schema_ld' },
    ],
  });
  assert.equal(verifiedLd.tier, 'schema_ld');
  assert.equal(verifiedLd.label, 'From web page');

  // Hydrated setlist.fm candidate gets tier: 'structured_api' and 'From Setlist.fm'.
  const hydrated = candidateProvenance({
    id: 'c3',
    startDate: '2019-06-28',
    chooseOnly: true,
    sources: [
      { sourceType: 'setlistfm', sourceUrl: 'https://www.setlist.fm/setlist/x-1b917940.html', fields: ['startDate', 'venue'] },
    ],
  });
  assert.equal(hydrated.tier, 'structured_api');
  assert.equal(hydrated.label, 'From Setlist.fm');
  assert.equal(hydrated.resolutionOrigin, 'fallback');
});

test('Slice 86.5: buildCandidatePickBundle builds full Enrichment Bundle and flags format conflicts and festival bills for review', () => {
  const clubCand: import('../src/server/events/types.ts').DetailCandidate = {
    id: 'cand:club',
    startDate: '2023-03-31',
    endDate: '2023-04-01',
    venue: 'The Warfield',
    city: 'San Francisco, CA',
    region: 'CA',
    seriesSlug: 'the-big-tour',
    seriesName: 'The Big! Tour',
    inferredFormat: { format: 'club_night', by: 'venue', reason: 'venue default' },
    stagedPerformers: [
      { rawName: 'Betty Who', artistKey: 'betty-who', role: 'headliner' },
      { rawName: 'Unlinked Opener', artistKey: null, role: 'support' },
    ],
    sources: [{ sourceType: 'setlistfm', sourceUrl: 'https://www.setlist.fm/setlist/x-43bb238b.html', fields: ['startDate', 'venue'] }],
  };
  const { bundle, needsReview } = buildCandidatePickBundle(clubCand, { eventFormat: null, existingSeenKeys: [] });
  assert.equal(needsReview, false);
  assert.equal(bundle.endDate, '2023-04-01');
  assert.equal(bundle.region, 'CA');
  assert.equal(bundle.seriesSlug, 'the-big-tour');
  assert.equal(bundle.seriesName, 'The Big! Tour');
  assert.equal(bundle.format, 'club_night');
  assert.deepEqual(bundle.performers, [{ rawName: 'Betty Who', artistKey: 'betty-who' }]);

  // Format conflict requires explicit Review & apply instead of silent bypass.
  const conflict = buildCandidatePickBundle(clubCand, { eventFormat: 'festival', existingSeenKeys: [] });
  assert.equal(conflict.needsReview, true);

  // Festival / > 6 act bill requires explicit Review & apply for performer chips.
  const festCand: import('../src/server/events/types.ts').DetailCandidate = {
    ...clubCand,
    inferredFormat: { format: 'festival', by: 'scale', reason: 'multi-day' },
    stagedPerformers: Array.from({ length: 7 }, (_, i) => ({ rawName: `Act ${i}`, artistKey: `act-${i}`, role: 'unknown' as const })),
  };
  const fest = buildCandidatePickBundle(festCand, { eventFormat: null, existingSeenKeys: [] });
  assert.equal(fest.needsReview, true);
});

test('Slice 86.5: EditionCheckStrip renders busy, single Apply/Link, Review & apply, multi-match, none, and inline error states', () => {
  const baseCand: import('../src/server/events/types.ts').DetailCandidate = {
    id: 'cand:1',
    startDate: '2023-03-31',
    venue: 'The Warfield',
    city: 'San Francisco, CA',
    sources: [{ sourceType: 'setlistfm', sourceUrl: 'https://www.setlist.fm/setlist/x-43bb238b.html', fields: ['startDate', 'venue'] }],
  };

  // Checking state with aria-live="polite"
  const busyHtml = renderToStaticMarkup(
    createElement(EditionCheckStrip, {
      busy: true,
      pickBusy: false,
      status: 'pending',
      candidates: [],
      error: null,
      onPick: () => {},
      onJumpToSources: () => {},
    }),
  );
  assert.match(busyHtml, /aria-live="polite"[^>]*>.*Checking sources…/s);

  // Single choose match -> 1-tap Apply + From Setlist.fm + View details
  const singleHtml = renderToStaticMarkup(
    createElement(EditionCheckStrip, {
      busy: false,
      pickBusy: false,
      status: 'choose',
      candidates: [baseCand],
      error: null,
      onPick: () => {},
      onJumpToSources: () => {},
    }),
  );
  assert.match(singleHtml, /From Setlist\.fm/);
  assert.match(singleHtml, />.*Apply<\/button>/s);
  assert.match(singleHtml, /View details ↓/);

  // Single canonical edition candidate -> Link + From catalog
  const canonHtml = renderToStaticMarkup(
    createElement(EditionCheckStrip, {
      busy: false,
      pickBusy: false,
      status: 'candidates',
      candidates: [{ ...baseCand, editionId: 'ed-1', origin: 'catalog_tier0' }],
      error: null,
      onPick: () => {},
      onJumpToSources: () => {},
    }),
  );
  assert.match(canonHtml, /From catalog/);
  assert.match(canonHtml, />Link<\/button>/);

  // Single match with format conflict -> Review & apply ↓ (never silent 1-tap Apply)
  const conflictHtml = renderToStaticMarkup(
    createElement(EditionCheckStrip, {
      busy: false,
      pickBusy: false,
      status: 'choose',
      candidates: [{ ...baseCand, inferredFormat: { format: 'club_night', by: 'venue', reason: 'club' } }],
      eventFormat: 'festival',
      error: null,
      onPick: () => {},
      onJumpToSources: () => {},
    }),
  );
  assert.match(conflictHtml, /Review &amp; apply ↓/);
  assert.doesNotMatch(conflictHtml, />.*Apply<\/button>/s);

  // Multiple matches + inline error + pickBusy disabled
  const multiHtml = renderToStaticMarkup(
    createElement(EditionCheckStrip, {
      busy: false,
      pickBusy: true,
      status: 'choose',
      candidates: [baseCand, { ...baseCand, id: 'cand:2', startDate: '2023-04-01' }],
      error: 'That suggestion is no longer available.',
      onPick: () => {},
      onJumpToSources: () => {},
    }),
  );
  assert.match(multiHtml, /Found 2 matches/);
  assert.match(multiHtml, /disabled=""[^>]*>View details ↓/);
  assert.match(multiHtml, /role="alert"[^>]*>That suggestion is no longer available\./);

  // justChecked + none -> Try Deep search ↓
  const noneHtml = renderToStaticMarkup(
    createElement(EditionCheckStrip, {
      busy: false,
      pickBusy: false,
      status: 'none',
      candidates: [],
      error: null,
      justChecked: true,
      canDeepSearch: true,
      onPick: () => {},
      onJumpToSources: () => {},
    }),
  );
  assert.match(noneHtml, /No matching listing found\./);
  assert.match(noneHtml, /Try Deep search ↓/);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { braveFinder, pickCandidate, researchEvent, runQueuedResearch, type DetailsLookupDiagnostics } from '../src/server/events/details.ts';
import { newEvent } from '../src/server/events/service.ts';
import { withEntityLinks } from '../src/server/entities/linkingStore.ts';
import { currentBudget } from '../src/server/lineup/budget.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { candidateProvenance } from '../src/shared/candidateProvenance.ts';
import { stage1HardeningReadout } from '../src/server/telemetry/finderReadout.ts';
import { startTrace } from '../src/server/telemetry/trace.ts';
import { fakeFetcher } from './fakes.ts';
import { fakeSupabase, inWorkerBudget } from './helpers/fakeSupabase.ts';

const NOW = new Date('2026-12-29T12:00:00Z');

test('Golden Corpus #1: "carly rae jepsen bill graham" hydrates discovered setlist.fm URL, skips HTML scraping, and stays chooseOnly', async () => {
  const prevBrave = process.env.BRAVE_SEARCH_API_KEY;
  const prevSetlist = process.env.SETLISTFM_API_KEY;
  process.env.BRAVE_SEARCH_API_KEY = 'brave-key';
  process.env.SETLISTFM_API_KEY = 'setlist-key';
  try {
    const setlistUrl = 'https://www.setlist.fm/setlist/carly-rae-jepsen/2019/bill-graham-civic-auditorium-san-francisco-ca-1b917940.html';
    const { fetcher, calls } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: {
          web: {
            results: [
              { url: 'https://riffmagazine.com/reviews/carly-rae-jepsen-20190628/', title: 'Carly Rae Jepsen Bill Graham review', description: 'June 28, 2019' },
              { url: 'https://example.org/events/2019/6/28/carly-rae-jepsen-bill-graham', title: 'Carly Rae Jepsen Bill Graham', description: 'June 28, 2019' },
              { url: 'https://sf.example.org/events/2019/6/28/carly-rae-jepsen-bill-graham', title: 'Carly Rae Jepsen Bill Graham', description: 'June 28, 2019' },
              { url: setlistUrl, title: 'Carly Rae Jepsen at Bill Graham Civic Auditorium', description: 'June 28, 2019' },
            ],
          },
        },
      },
      'https://api.setlist.fm/rest/1.0/setlist/1b917940': {
        body: {
          id: '1b917940',
          eventDate: '28-06-2019',
          artist: { name: 'Carly Rae Jepsen' },
          venue: {
            name: 'Bill Graham Civic Auditorium',
            city: { name: 'San Francisco', stateCode: 'CA', country: { name: 'United States' } },
          },
          tour: { name: 'The Dedicated Tour' },
          url: setlistUrl,
          sets: { set: [{ song: [{ name: 'Run Away With Me' }] }] },
        },
      },
    });

    const ev = newEvent('carly rae jepsen bill graham', NOW);
    const trace = startTrace('research', { eventId: ev.id });
    let diag: DetailsLookupDiagnostics | undefined;
    const out = await researchEvent(ev, [braveFinder], fetcher, NOW, undefined, undefined, {
      trace,
      onDiagnostics: (d) => { diag = d; },
    });

    assert.equal(out.details.status, 'choose', 'undated query must never auto-apply');
    assert.equal(out.details.candidates.length, 1);
    const c = out.details.candidates[0];
    assert.equal(c.startDate, '2019-06-28');
    assert.equal(c.venue, 'Bill Graham Civic Auditorium');
    assert.equal(c.city, 'San Francisco, CA');
    assert.equal(c.country, 'United States');
    assert.equal(c.tourName, 'The Dedicated Tour');
    assert.equal(c.chooseOnly, true);
    assert.equal(candidateProvenance(c).tier, 'structured_api');
    assert.equal(candidateProvenance(c).label, 'From Setlist.fm');
    assert.equal(diag?.hydratedCount, 1);
    assert.equal(diag?.placePagesFetched, undefined, 'hydrated candidate skips HTML scraping in addPlaces');
    assert.ok(!calls.some((u) => u.includes('riffmagazine.com')), 'must not waste HTML fetch on review page after hydration');

    // Picking the hydrated candidate applies date, venue, city, state, country cleanly.
    const picked = pickCandidate(out, c.id, NOW);
    assert.equal(picked.startDate, '2019-06-28');
    assert.equal(picked.venue, 'Bill Graham Civic Auditorium');
    assert.equal(picked.city, 'San Francisco');
    assert.equal(picked.region, 'CA');
    assert.equal(picked.country, 'United States');
  } finally {
    if (prevBrave === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = prevBrave;
    if (prevSetlist === undefined) delete process.env.SETLISTFM_API_KEY;
    else process.env.SETLISTFM_API_KEY = prevSetlist;
  }
});

test('Golden Corpus #2: "carly rae jepsen sf" resolves venue + city from JSON-LD via one-way city abbreviation and rejects wrong-artist trap', async () => {
  const prevBrave = process.env.BRAVE_SEARCH_API_KEY;
  const prevSetlist = process.env.SETLISTFM_API_KEY;
  process.env.BRAVE_SEARCH_API_KEY = 'brave-key';
  delete process.env.SETLISTFM_API_KEY;
  try {
    const validHtml = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'MusicEvent',
      name: 'Carly Rae Jepsen',
      startDate: '2019-06-28',
      location: {
        name: 'Bill Graham Civic Auditorium',
        address: { addressLocality: 'San Francisco', addressRegion: 'CA', addressCountry: 'United States' },
      },
    })}</script>`;
    const trapHtml = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'MusicEvent',
      name: 'Zedd',
      startDate: '2019-06-28',
      location: {
        name: 'Bill Graham Civic Auditorium',
        address: { addressLocality: 'San Francisco', addressRegion: 'CA', addressCountry: 'United States' },
      },
    })}</script>`;

    const { fetcher } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: {
          web: {
            results: [
              { url: 'https://www.axs.com/events/999', title: 'Carly Rae Jepsen SF', description: 'June 28, 2019' },
              { url: 'https://trap.example.org/e/1', title: 'Carly Rae Jepsen SF', description: 'June 28, 2019' },
              { url: 'https://dice.fm/event/carly-sf', title: 'Carly Rae Jepsen SF', description: 'June 28, 2019' },
            ],
          },
        },
      },
      'https://trap.example.org/e/1': { body: trapHtml },
      'https://dice.fm/event/carly-sf': { body: validHtml },
    });

    const ev = newEvent('carly rae jepsen sf', NOW);
    const out = await researchEvent(ev, [braveFinder], fetcher, NOW);
    assert.equal(out.details.status, 'choose');
    const c = out.details.candidates[0];
    assert.equal(c.venue, 'Bill Graham Civic Auditorium');
    assert.equal(c.city, 'San Francisco, CA');
    assert.equal(c.sources.find((s) => s.fields.includes('venue'))?.readBy, 'schema_ld');
    assert.equal(candidateProvenance(c).tier, 'snippet', 'snippet startDate + schema_ld venue stays snippet tier');
  } finally {
    if (prevBrave === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = prevBrave;
    if (prevSetlist === undefined) delete process.env.SETLISTFM_API_KEY;
    else process.env.SETLISTFM_API_KEY = prevSetlist;
  }
});

test('Golden Corpus #3: "Illenium Red Rocks 2023" (year-only) keeps hydrated setlist.fm candidate chooseOnly (FalseAuto === 0)', async () => {
  const prevBrave = process.env.BRAVE_SEARCH_API_KEY;
  const prevSetlist = process.env.SETLISTFM_API_KEY;
  process.env.BRAVE_SEARCH_API_KEY = 'brave-key';
  process.env.SETLISTFM_API_KEY = 'setlist-key';
  try {
    const url = 'https://www.setlist.fm/setlist/illenium/2023/red-rocks-amphitheatre-morrison-co-3ba2c123.html';
    const { fetcher } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: {
          web: {
            results: [{ url, title: 'Illenium Red Rocks 2023', description: 'June 16, 2023' }],
          },
        },
      },
      'https://api.setlist.fm/rest/1.0/setlist/3ba2c123': {
        body: {
          id: '3ba2c123',
          eventDate: '16-06-2023',
          artist: { name: 'ILLENIUM' },
          venue: {
            name: 'Red Rocks Amphitheatre',
            city: { name: 'Morrison', stateCode: 'CO', country: { name: 'United States' } },
          },
          url,
        },
      },
    });
    const ev = newEvent('Illenium Red Rocks 2023', NOW);
    const out = await researchEvent(ev, [braveFinder], fetcher, NOW);
    assert.equal(out.details.status, 'choose', 'year-only multi-night query must never auto-apply');
    assert.equal(out.details.candidates[0]?.chooseOnly, true);
    assert.equal(out.details.candidates[0]?.venue, 'Red Rocks Amphitheatre');
    assert.equal(out.details.candidates[0]?.city, 'Morrison, CO');
  } finally {
    if (prevBrave === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = prevBrave;
    if (prevSetlist === undefined) delete process.env.SETLISTFM_API_KEY;
    else process.env.SETLISTFM_API_KEY = prevSetlist;
  }
});

test('Static ratchet: addPlaces uses rankDiscoveredUrls instead of raw c.sources iteration', () => {
  const src = readFileSync(path.join(process.cwd(), 'src/server/events/details/candidates.ts'), 'utf8');
  const match = /export async function addPlaces\b/.exec(src);
  assert.ok(match);
  const body = src.slice(match.index, match.index + 1600);
  assert.match(body, /\brankDiscoveredUrls\s*\(/);
});

test('Real-store budget ratchet: runQueuedResearch on SupabaseLineupStore + withEntityLinks stays well under 45 subrequests and makes 0 entity reads on choose', async () => {
  const prevBrave = process.env.BRAVE_SEARCH_API_KEY;
  const prevSetlist = process.env.SETLISTFM_API_KEY;
  process.env.BRAVE_SEARCH_API_KEY = 'brave-key';
  process.env.SETLISTFM_API_KEY = 'setlist-key';
  try {
    const ev = newEvent('carly rae jepsen bill graham', NOW);
    const sb = fakeSupabase();
    const rawStore = new SupabaseLineupStore(sb.db as never);
    await rawStore.putEvent(ev);
    sb.calls.length = 0; // reset counts after seed
    const store = withEntityLinks(rawStore);
    const setlistUrl = 'https://www.setlist.fm/setlist/carly-rae-jepsen/2019/bill-graham-civic-auditorium-san-francisco-ca-1b917940.html';
    const { fetcher: rawFetcher } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: { web: { results: [{ url: setlistUrl, title: 'Carly Rae Jepsen Bill Graham', description: 'June 28, 2019' }] } },
      },
      'https://api.setlist.fm/rest/1.0/setlist/1b917940': {
        body: {
          id: '1b917940',
          eventDate: '28-06-2019',
          artist: { name: 'Carly Rae Jepsen' },
          venue: { name: 'Bill Graham Civic Auditorium', city: { name: 'San Francisco', stateCode: 'CA', country: { name: 'United States' } } },
          url: setlistUrl,
        },
      },
    });
    const fetcher = {
      get: async (u: string, init?: any) => {
        currentBudget()?.take();
        return rawFetcher.get(u, init);
      },
    };

    const run = await inWorkerBudget(() => runQueuedResearch(store, ev.id, [braveFinder], fetcher, NOW));
    assert.equal(run.error, undefined);
    assert.equal(run.value?.details.status, 'choose');
    assert.ok(run.used <= 15, `expected <= 15 subrequests for choose + hydration, got ${run.used}`);
    const entityTables = ['user_entities', 'user_entity_aliases', 'user_entity_links', 'artist_aliases', 'organizations'];
    const entityQueries = sb.calls.filter((q) => entityTables.some((t) => q.includes(t)));
    assert.equal(entityQueries.length, 0, `choose outcome must make 0 entity-table reads, saw: ${entityQueries.join(', ')}`);
  } finally {
    if (prevBrave === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = prevBrave;
    if (prevSetlist === undefined) delete process.env.SETLISTFM_API_KEY;
    else process.env.SETLISTFM_API_KEY = prevSetlist;
  }
});

test('stage1HardeningReadout aggregates url_hydrate, place_from_page, bg_commit, and median subrequests', () => {
  const readout = stage1HardeningReadout(
    [
      {
        id: 't1',
        trigger: 'research',
        eventId: 'e1',
        editionId: null,
        jobId: null,
        steps: [
          { at: 100, name: 'url_hydrate', detail: { provider: 'setlistfm', attempted: 2, hydrated: 1, skippedBudget: 0, ms: 90 } },
          { at: 200, name: 'place_from_page', detail: { pagesFetched: 2, resolvedFields: 2, dedupedHosts: 1, skippedHydrated: 1 } },
          { at: 250, name: 'bg_commit', detail: { consumer: 'queued_research', outcome: 'written', unlinked: true } },
        ],
        subrequests: 12,
        aiCostMicros: null,
        createdAt: '2026-12-28T12:00:00Z',
      },
      {
        id: 't2',
        trigger: 'research_reader',
        eventId: 'e2',
        editionId: null,
        jobId: null,
        steps: [
          { at: 100, name: 'bg_commit', detail: { consumer: 'reader_page', outcome: 'aborted_stale', unlinked: false } },
        ],
        subrequests: 8,
        aiCostMicros: null,
        createdAt: '2026-12-28T13:00:00Z',
      },
    ],
    NOW,
  );
  assert.equal(readout.hydrationAttempted, 2);
  assert.equal(readout.hydrationSucceeded, 1);
  assert.equal(readout.hydrationHitRate, 0.5);
  assert.equal(readout.placePagesFetched, 2);
  assert.equal(readout.placeFieldsResolved, 2);
  assert.equal(readout.placeDedupedHosts, 1);
  assert.equal(readout.bgCommitsWritten, 1);
  assert.equal(readout.bgCommitsUnlinked, 1);
  assert.equal(readout.bgCommitsAbortedStale, 1);
  assert.equal(readout.medianSubrequests, 10);
});

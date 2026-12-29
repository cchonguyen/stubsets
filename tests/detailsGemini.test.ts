import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { braveFinder, researchEditionFacts, researchEvent } from '../src/server/events/details.ts';
import { checkedCandidate, checkedInferences, geminiReader, isShellOrEmptyPage, MAX_GEMINI_FETCHES, namesEvent, rung4Urls, rung4Wanted, runReaderPage, scoreBraveResult } from '../src/server/events/detailsGemini.ts';
import { storeReaderInferences, type ReaderInferenceInput } from '../src/server/canon/inferences.ts';
import { writeEdition } from '../src/server/canon/editions.ts';
import type { Edition } from '../src/server/lineup/types.ts';
import { newEvent } from '../src/server/events/service.ts';
import { readReaderConfig } from '../src/server/reader/config.ts';
import { guardedFromGemini } from '../src/server/reader/guardedReader.ts';
import { QuotaExhaustedError, QuotaLedger } from '../src/server/lineup/quota.ts';
import { HttpError } from '../src/server/lineup/http.ts';
import { BudgetExhausted, makeBudget, runWithBudget } from '../src/server/lineup/budget.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { fakeFetcher } from './fakes.ts';

const NOW = new Date('2026-10-20T12:00:00Z');
const PAGE = '<html><body><h1>Porter Robinson: Smile! :D World Tour</h1><p>Saturday, Oct 5, 2024 · Greek Theatre, Los Angeles, CA</p></body></html>';

type Answer = Record<string, unknown>;
type Generator = { model: string; generate: (a: unknown) => Promise<{ text: string; promptTokens: number; candidatesTokens: number; thoughtsTokens: number }> };

function fakeGemini(answer: () => Answer, calls: { n: number }): Generator {
  return {
    model: 'fake-lite',
    async generate() {
      calls.n += 1;
      return { text: JSON.stringify(answer()), promptTokens: 10, candidatesTokens: 10, thoughtsTokens: 0 };
    },
  };
}

async function setup(limit = 50) {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'details-gemini-')));
  const quota = new QuotaLedger(store, { provider: 'gemini', model: 'fake-lite', dailyLimit: limit, perMinute: 100 });
  return { store, quota };
}

async function readerFor(gen: Generator, limit = 50, config = readReaderConfig({})) {
  const { store, quota } = await setup(limit);
  return { store, reader: guardedFromGemini(gen as never, store, quota, () => NOW, config) };
}

const brave = {
  'https://api.search.brave.com/': {
    body: { web: { results: [{ url: 'https://greek.example/porter', title: 'Porter Robinson | Greek Theatre', description: 'Tickets on sale now.' }] } },
  },
  'https://greek.example/porter': { body: PAGE },
};

test('checkedCandidate keeps only values written on the page, and reads the date in code', () => {
  const q = { name: 'Porter Robinson', year: 2024 };
  const text = 'Porter Robinson Saturday, Oct 5, 2024 · Greek Theatre, Los Angeles, CA';
  const c = checkedCandidate(q, 'https://greek.example/porter', text, {
    dateQuote: 'Oct 5, 2024',
    venue: 'Greek Theatre',
    city: 'Los Angeles, CA',
    country: 'United States', // not on the page: dropped
    placeQuote: 'Greek Theatre, Los Angeles, CA',
  });
  assert.equal(c?.startDate, '2024-10-05');
  assert.equal(c?.venue, 'Greek Theatre');
  assert.equal(c?.city, 'Los Angeles, CA');
  assert.equal(c?.region, 'CA');
  assert.equal(c?.country, undefined);
  assert.deepEqual(c?.sources[0].fields, ['startDate', 'venue', 'city', 'region']);
  assert.equal(c?.sources[0].readBy, 'gemini');

  // A quote that is not on the page, or a date outside the year, gives nothing.
  assert.equal(checkedCandidate(q, 'u', text, { dateQuote: 'Oct 6, 2024', venue: 'Greek Theatre', placeQuote: 'Greek Theatre' }), null);
  assert.equal(checkedCandidate({ ...q, year: 2025 }, 'u', `${text} 2025`, { dateQuote: 'Oct 5, 2024' }), null);
  // A place whose quote is invented is left out; the date still counts.
  const noPlace = checkedCandidate(q, 'u', text, { dateQuote: 'Oct 5, 2024', venue: 'Hollywood Bowl', placeQuote: 'Hollywood Bowl' });
  assert.deepEqual(noPlace?.sources[0].fields, ['startDate']);
});

test('Deep search with AI reads the page a search found and fills the place your date matches', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const calls = { n: 0 };
    const gemini = fakeGemini(
      () => ({ dateQuote: 'Oct 5, 2024', venue: 'Greek Theatre', city: 'Los Angeles, CA', placeQuote: 'Greek Theatre, Los Angeles, CA' }),
      calls,
    );
    const { fetcher } = fakeFetcher(brave);
    const event = newEvent('Porter Robinson Oct 5 2024', NOW);

    // Without Gemini the search result gives no date and no place.
    const plain = await researchEvent(event, [braveFinder], fetcher, NOW);
    assert.equal(plain.details.status, 'none');
    assert.equal(calls.n, 0);

    const read = await researchEvent(event, [braveFinder], fetcher, NOW, geminiReader((await readerFor(gemini)).reader, event.id, () => NOW));
    assert.equal(calls.n, 1);
    assert.equal(read.details.status, 'matched');
    assert.equal(read.venue, 'Greek Theatre');
    assert.equal(read.city, 'Los Angeles');
    assert.equal(read.region, 'CA');
    assert.equal(read.sources.venue?.sourceUrl, 'https://greek.example/porter');
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('a page that does not name the event is never sent to Gemini', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const calls = { n: 0 };
    const gemini = fakeGemini(() => ({ dateQuote: 'Oct 5, 2024' }), calls);
    const { fetcher } = fakeFetcher({ ...brave, 'https://greek.example/porter': { body: '<p>Madeon, Oct 5, 2024</p>' } });
    const ev = newEvent('Porter Robinson Oct 5 2024', NOW);
    const out = await researchEvent(ev, [braveFinder], fetcher, NOW, geminiReader((await readerFor(gemini)).reader, ev.id, () => NOW));
    assert.equal(calls.n, 0);
    assert.ok(out.details.notes.some((n) => n.includes('nothing was sent to the AI')));
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('out of Gemini quota, it stops and says so; no other reader steps in', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const calls = { n: 0 };
    const spent = fakeGemini(() => ({}), calls);
    const { fetcher } = fakeFetcher(brave);
    const event = newEvent('Porter Robinson Oct 5 2024', NOW);
    const out = await researchEvent(event, [braveFinder], fetcher, NOW, geminiReader((await readerFor(spent, 0)).reader, event.id, () => NOW));
    assert.equal(calls.n, 0);
    assert.equal(out.venue, undefined);
    assert.ok(out.details.notes.some((n) => n.startsWith('gemini: stopped')));

    const refusing: Generator = {
      ...spent,
      async generate() {
        throw new QuotaExhaustedError(new Date('2026-10-21T07:00:00Z'), 'Gemini daily limit reached');
      },
    };
    const parked = await researchEvent(event, [braveFinder], fetcher, NOW, geminiReader((await readerFor(refusing)).reader, event.id, () => NOW));
    assert.ok(parked.details.notes.some((n) => n === 'gemini: stopped, Gemini daily limit reached'));
    assert.equal(parked.venue, undefined);
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('the details press makes at most 3 calls, one per page, under the details_extract feature', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const calls = { n: 0 };
    const gen = fakeGemini(() => ({}), calls);
    const urls = [1, 2, 3, 4, 5].map((i) => `https://greek.example/p${i}`);
    const pages: Record<string, { body: unknown }> = {
      'https://api.search.brave.com/': { body: { web: { results: urls.map((url) => ({ url, title: 'Porter Robinson', description: 'x' })) } } },
    };
    for (const u of urls) pages[u] = { body: PAGE };
    const { fetcher } = fakeFetcher(pages);
    const ev = newEvent('Porter Robinson Oct 5 2024', NOW);
    const { store, reader } = await readerFor(gen);
    await researchEvent(ev, [braveFinder], fetcher, NOW, geminiReader(reader, ev.id, () => NOW));
    assert.equal(calls.n, 3);
    const rows = (await store.listAiCalls?.({} as never)) as { feature: string; eventId: string }[] | undefined;
    if (rows) assert.ok(rows.every((r) => r.feature === 'details_extract' && r.eventId === ev.id));
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('a guard block (job cap) stops the press with a note and no other reader steps in', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const calls = { n: 0 };
    const gen = fakeGemini(() => ({}), calls);
    const two = {
      'https://api.search.brave.com/': { body: { web: { results: ['a', 'b'].map((k) => ({ url: `https://greek.example/${k}`, title: 'Porter Robinson', description: 'x' })) } } },
      'https://greek.example/a': { body: PAGE },
      'https://greek.example/b': { body: PAGE },
    };
    const { fetcher } = fakeFetcher(two);
    const ev = newEvent('Porter Robinson Oct 5 2024', NOW);
    const { reader } = await readerFor(gen, 50, readReaderConfig({ READER_MAX_CALLS_PER_JOB: '1' }));
    const out = await researchEvent(ev, [braveFinder], fetcher, NOW, geminiReader(reader, ev.id, () => NOW));
    assert.equal(calls.n, 1);
    assert.ok(out.details.notes.some((n) => n.startsWith('gemini: stopped')));
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

// Slice 11.17: rung 4, the reader in its own queue message per page.
const URL_A = 'https://greek.example/porter';
function dated(event: ReturnType<typeof newEvent>, urls: string[], date = '2024-10-05') {
  return {
    ...event,
    details: {
      ...event.details,
      status: 'matched' as const,
      candidates: urls.map((u) => ({ id: u, startDate: date, sources: [{ sourceType: 'discovered' as const, sourceUrl: u, fields: ['startDate' as const], quote: 'Oct 5, 2024' }] })),
    },
  };
}
function memory(ev: ReturnType<typeof newEvent>) {
  let cur = ev;
  return { get: () => cur, getEvent: async () => cur, putEvent: async (e: typeof ev) => { cur = e; } };
}
const place = { dateQuote: 'Oct 5, 2024', venue: 'Greek Theatre', city: 'Los Angeles, CA', placeQuote: 'Greek Theatre, Los Angeles, CA' };

test('rung 4 is wanted only with a full date and a gap; one page per message, at most 2, never AXS', () => {
  const base = newEvent('Porter Robinson Oct 5 2024', NOW);
  assert.equal(base.startDate, '2024-10-05');
  assert.equal(rung4Wanted(base), true);
  assert.equal(rung4Wanted({ ...base, venue: 'V', city: 'C' }), false);
  assert.equal(rung4Wanted({ ...base, venue: 'V' }), true);
  assert.equal(rung4Wanted({ ...base, startDate: undefined }), false);
  const three = dated(base, [URL_A, 'https://www.axs.com/e/1', 'https://b.example/x', 'https://c.example/y']);
  assert.deepEqual(rung4Urls(three), [URL_A, 'https://b.example/x']);
  assert.deepEqual(rung4Urls(dated(base, [URL_A], '2024-10-06')), []); // pages for another date are not read
  assert.deepEqual(rung4Urls({ ...three, startDate: undefined }), []);
});

test('rung 4 reads one page, fills only empty fields and keeps what you typed', async () => {
  const calls = { n: 0 };
  const { reader } = await readerFor(fakeGemini(() => place, calls));
  const { fetcher } = fakeFetcher({ [URL_A]: { body: PAGE } });
  const typed = { ...dated(newEvent('Porter Robinson Oct 5 2024', NOW), [URL_A]), venue: 'My Venue' };
  const mem = memory(typed);
  assert.equal(await runReaderPage(mem, reader, typed.id, URL_A, fetcher, NOW), 'applied');
  assert.equal(calls.n, 1);
  assert.equal(mem.get().venue, 'My Venue'); // typed, never overwritten
  assert.equal(mem.get().city, 'Los Angeles');
  assert.equal(mem.get().startDate, '2024-10-05');
  assert.ok(mem.get().details.notes.some((n) => n.startsWith('gemini (auto): read')));
  // Nothing left to fill: a second message makes no call.
  assert.equal(await runReaderPage(mem, reader, typed.id, URL_A, fetcher, NOW), 'skipped');
});

test('rung 4 fills nothing when the page date is not the date you gave', async () => {
  const calls = { n: 0 };
  const other = PAGE.replace('Oct 5, 2024', 'Oct 6, 2024');
  const { reader } = await readerFor(fakeGemini(() => ({ ...place, dateQuote: 'Oct 6, 2024' }), calls));
  const { fetcher } = fakeFetcher({ [URL_A]: { body: other } });
  const ev = dated(newEvent('Porter Robinson Oct 5 2024', NOW), [URL_A]);
  const mem = memory(ev);
  await runReaderPage(mem, reader, ev.id, URL_A, fetcher, NOW);
  assert.equal(calls.n, 1);
  assert.equal(mem.get().venue, undefined);
  assert.equal(mem.get().city, undefined);
});

test('rung 4 skips a page of 30,000 characters or more without a call or cutting it', async () => {
  const calls = { n: 0 };
  const { reader } = await readerFor(fakeGemini(() => place, calls));
  const big = `<p>Porter Robinson Oct 5, 2024 Greek Theatre, Los Angeles, CA ${'x'.repeat(30000)}</p>`;
  const { fetcher } = fakeFetcher({ [URL_A]: { body: big } });
  const ev = dated(newEvent('Porter Robinson Oct 5 2024', NOW), [URL_A]);
  const mem = memory(ev);
  assert.equal(await runReaderPage(mem, reader, ev.id, URL_A, fetcher, NOW), 'nothing');
  assert.equal(calls.n, 0);
  assert.equal(mem.get().venue, undefined);
  assert.ok(mem.get().details.notes.some((n) => n.includes('30,000')));
});

test('rung 4 parks on a quota error or a guard block: a note, no fallback, no retry', async () => {
  const refusing: Generator = {
    model: 'fake-lite',
    async generate() {
      throw new QuotaExhaustedError(new Date('2026-10-21T07:00:00Z'), 'Gemini daily limit reached');
    },
  };
  const { fetcher } = fakeFetcher({ [URL_A]: { body: PAGE } });
  const ev = dated(newEvent('Porter Robinson Oct 5 2024', NOW), [URL_A]);
  const mem = memory(ev);
  assert.equal(await runReaderPage(mem, (await readerFor(refusing)).reader, ev.id, URL_A, fetcher, NOW), 'parked');
  assert.equal(mem.get().venue, undefined);
  assert.ok(mem.get().details.notes.includes('gemini (auto): stopped, Gemini daily limit reached'));

  const calls = { n: 0 };
  const blocked = (await readerFor(fakeGemini(() => place, calls), 0)).reader; // daily limit 0: guard stops it
  const mem2 = memory(ev);
  assert.equal(await runReaderPage(mem2, blocked, ev.id, URL_A, fetcher, NOW), 'parked');
  assert.equal(calls.n, 0);
  assert.equal(mem2.get().city, undefined);
});

test('rung 4 skips committing if the user filled venue and city while the fetch was in flight', async () => {
  const calls = { n: 0 };
  const { reader } = await readerFor(fakeGemini(() => place, calls));
  const ev = dated(newEvent('Porter Robinson Oct 5 2024', NOW), [URL_A]);
  const mem = memory(ev);
  const racingFetcher = {
    async get(url: string) {
      // User fills venue & city while rung 4 is fetching the page.
      await mem.putEvent({ ...mem.get(), venue: 'My Custom Venue', city: 'San Francisco', updatedAt: new Date(NOW.getTime() + 1000).toISOString() });
      return { status: 200, body: PAGE, url };
    },
  };
  assert.equal(await runReaderPage(mem, reader, ev.id, URL_A, racingFetcher as never, NOW), 'skipped');
  assert.equal(mem.get().venue, 'My Custom Venue');
  assert.equal(mem.get().city, 'San Francisco');
});

test('checkedCandidate verifies weekendQuotes verbatim, reads dates in code, and rejects hallucinated quotes', () => {
  const q = { name: 'Coachella', year: 2025 };
  const text = 'Coachella 2025 · Weekend 1: April 11-13, 2025 and Weekend 2: April 18-20, 2025 at Empire Polo Club, Indio, CA';

  const multi = checkedCandidate(q, 'https://coachella.example/2025', text, {
    weekendQuotes: ['Weekend 1: April 11-13, 2025', 'Weekend 2: April 18-20, 2025'],
    venue: 'Empire Polo Club',
    city: 'Indio, CA',
    placeQuote: 'Empire Polo Club, Indio, CA',
  });
  assert.equal(multi?.startDate, '2025-04-11');
  assert.equal(multi?.endDate, '2025-04-20');
  assert.deepEqual(multi?.weekends, [
    { weekend: 1, startDate: '2025-04-11', endDate: '2025-04-13' },
    { weekend: 2, startDate: '2025-04-18', endDate: '2025-04-20' },
  ]);
  assert.equal(multi?.venue, 'Empire Polo Club');
  assert.equal(multi?.city, 'Indio, CA');
  assert.ok(multi?.sources[0].quote?.includes('Weekend 1: April 11-13, 2025'));
  assert.ok(multi?.sources[0].quote?.includes('Weekend 2: April 18-20, 2025'));

  // Implicit numbering when quotes omit "Weekend N", sorted chronologically and deduplicated.
  const noLabelText = 'Festival dates: April 18-20, 2025 and April 11-13, 2025.';
  const implicit = checkedCandidate(q, 'https://fest.example', noLabelText, {
    weekendQuotes: ['April 18-20, 2025', 'April 11-13, 2025', 'April 11-13, 2025'],
  });
  assert.deepEqual(implicit?.weekends, [
    { weekend: 1, startDate: '2025-04-11', endDate: '2025-04-13' },
    { weekend: 2, startDate: '2025-04-18', endDate: '2025-04-20' },
  ]);

  // Hallucinated weekend quote is dropped; with valid dateQuote it falls back to single range without weekends.
  const partialHallucinated = checkedCandidate(q, 'https://coachella.example/2025', text, {
    dateQuote: 'April 11-13, 2025',
    weekendQuotes: ['Weekend 1: April 11-13, 2025', 'Weekend 2: April 25-27, 2025'],
  });
  assert.equal(partialHallucinated?.startDate, '2025-04-11');
  assert.equal(partialHallucinated?.endDate, '2025-04-13');
  assert.equal(partialHallucinated?.weekends, undefined);

  // Fully hallucinated weekendQuotes with no valid dateQuote is rejected.
  assert.equal(
    checkedCandidate(q, 'https://coachella.example/2025', text, {
      weekendQuotes: ['Weekend 1: May 1-3, 2025', 'Weekend 2: May 8-10, 2025'],
    }),
    null,
  );
});

test('researchEditionFacts with Gemini extracts verified multi-weekend dates and place', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const calls = { n: 0 };
    const gemini = fakeGemini(
      () => ({
        dateQuote: 'April 11-13, 2025',
        weekendQuotes: ['Weekend 1: April 11-13, 2025', 'Weekend 2: April 18-20, 2025'],
        venue: 'Empire Polo Club',
        city: 'Indio, CA',
        placeQuote: 'Empire Polo Club, Indio, CA',
      }),
      calls,
    );
    const { fetcher } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: { web: { results: [{ url: 'https://fest.example/coachella', title: 'Coachella 2025', description: 'Dates announced.' }] } },
      },
      'https://fest.example/coachella': {
        body: '<p>Coachella 2025 · Weekend 1: April 11-13, 2025 · Weekend 2: April 18-20, 2025 · Empire Polo Club, Indio, CA</p>',
      },
    });
    const { reader } = await readerFor(gemini);
    const res = await researchEditionFacts({ id: 'ed-coachella', name: 'Coachella', year: 2025 }, [braveFinder], {
      fetcher,
      now: NOW,
      reader,
      useGemini: true,
    });
    assert.equal(calls.n, 1);
    assert.equal(res.status, 'choose');
    assert.equal(res.candidates.length, 1);
    assert.equal(res.candidates[0].startDate, '2025-04-11');
    assert.equal(res.candidates[0].endDate, '2025-04-20');
    assert.deepEqual(res.candidates[0].weekends, [
      { weekend: 1, startDate: '2025-04-11', endDate: '2025-04-13' },
      { weekend: 2, startDate: '2025-04-18', endDate: '2025-04-20' },
    ]);
    assert.equal(res.candidates[0].venue, 'Empire Polo Club');
    assert.equal(res.candidates[0].city, 'Indio, CA');
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

const INF_URL = 'https://greek.example/porter';
const INF_TEXT = 'Porter Robinson Saturday, Oct 5, 2024 · Greek Theatre, 2700 N Vermont Ave, Los Angeles, CA';
const INF_Q = { name: 'Porter Robinson', year: 2024 };
const infCandidate = () => checkedCandidate(INF_Q, INF_URL, INF_TEXT, { dateQuote: 'Oct 5, 2024', venue: 'Greek Theatre', placeQuote: 'Greek Theatre' });

test('checkedInferences keeps a supported city and region, and drops dates, stated fields and quotes not on the page', () => {
  const got = {
    inferred: [
      { field: 'city', value: 'Los Angeles', quote: '2700 N Vermont Ave, Los Angeles, CA', reason: 'the street address names Los Angeles' },
      { field: 'venue', value: 'Greek Theatre', quote: 'Greek Theatre', reason: 'the venue line' }, // the candidate already states the venue
      { field: 'startDate', value: '2025-01-01', quote: 'Oct 5, 2024', reason: 'a date' }, // dates are never inferred
      { field: 'endDate', value: '2024-10-06', quote: 'Oct 5, 2024', reason: 'a date' },
      { field: 'region', value: 'CA', quote: 'Los Angeles, CA', reason: 'the line ends with CA' },
      { field: 'country', value: 'USA', quote: 'Oslo, Norway', reason: 'not on this page' }, // quote not on the page
    ],
  };
  const out = checkedInferences(INF_URL, INF_TEXT, got, infCandidate());
  assert.deepEqual(
    out.map((i) => [i.field, i.value]),
    [
      ['city', 'Los Angeles'],
      ['region', 'CA'],
    ],
  );
  assert.equal(out[0].url, INF_URL);
  assert.equal(out[0].quote, '2700 N Vermont Ave, Los Angeles, CA');
});

test('checkedInferences means none without a checked candidate, and collapses duplicates and long reasons', () => {
  const inferred = [{ field: 'city', value: 'Los Angeles', quote: 'Los Angeles, CA', reason: 'the line names the city' }];
  assert.deepEqual(checkedInferences(INF_URL, INF_TEXT, { inferred }, null), []);
  const dup = checkedInferences(INF_URL, INF_TEXT, {
    inferred: [
      ...inferred,
      { field: 'city', value: 'Anaheim', quote: 'Los Angeles, CA', reason: 'a second city, dropped' },
      { field: 'region', value: 'CA', quote: 'Los Angeles, CA', reason: 'x'.repeat(201) }, // reason too long
    ],
  }, infCandidate());
  assert.deepEqual(dup.map((i) => [i.field, i.value]), [['city', 'Los Angeles']]);
  assert.deepEqual(checkedInferences(INF_URL, INF_TEXT, {}, infCandidate()), []);
});

test('Deep search with AI passes the checked inferences to onInferences and never a date', async () => {
  const calls = { n: 0 };
  const gemini = fakeGemini(
    () => ({
      dateQuote: 'Oct 5, 2024',
      inferred: [
        { field: 'city', value: 'Los Angeles', quote: 'Greek Theatre, 2700 N Vermont Ave, Los Angeles', reason: 'the street address names the city' },
        { field: 'startDate', value: '2025-01-01', quote: 'Oct 5, 2024', reason: 'a date' },
      ],
    }),
    calls,
  );
  const { fetcher } = fakeFetcher({ [INF_URL]: { body: `<p>${INF_TEXT}</p>` } });
  const seen: ReaderInferenceInput[][] = [];
  const notes: string[] = [];
  const { reader } = await readerFor(gemini);
  const out = await geminiReader(reader, 'evt-1', () => NOW, { onInferences: (list) => seen.push(list) }).read(INF_Q, [INF_URL], fetcher, notes);
  assert.equal(calls.n, 1);
  assert.equal(out.length, 1);
  assert.deepEqual(seen.map((l) => l.map((i) => i.field)), [['city']]);
  assert.ok(notes.some((n) => n === `gemini: inferred city from ${INF_URL}.`));
});

test('storeReaderInferences stores an empty field as a reader inference with its source, and skips a field the edition has', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'reader-infer-')));
  const edition: Edition = {
    id: 'e1', key: 'porter/2024', seriesSlug: 'porter', year: 2024, name: 'Porter Robinson', status: 'provisional',
    updatedAt: '2024-01-01T00:00:00.000Z', performances: [], venue: 'Greek Theatre',
  };
  await writeEdition(store, { edition, actor: 'system:test', reason: 'created' });
  const current = (await store.getEdition('e1'))!;
  const list: ReaderInferenceInput[] = [
    { field: 'city', value: 'Los Angeles', quote: 'Greek Theatre, 2700 N Vermont Ave, Los Angeles', reason: 'the street address names the city', url: INF_URL },
    { field: 'venue', value: 'Hollywood Bowl', quote: 'Greek Theatre', reason: 'the venue line', url: INF_URL }, // the edition has a venue
  ];
  const stored = await storeReaderInferences(store, current, list);
  assert.equal(stored.length, 1);
  const [inf] = await store.listEditionInferences('e1');
  assert.equal(inf.field, 'city');
  assert.equal(inf.value, 'Los Angeles');
  assert.equal(inf.rule, 'reader');
  assert.equal(inf.actor, 'system:reader-infer');
  assert.match(inf.reason, /read from greek\.example\)$/);
  assert.deepEqual(inf.inputs, [{ kind: 'source', url: INF_URL, quote: 'Greek Theatre, 2700 N Vermont Ave, Los Angeles' }]);
  assert.equal((await store.getEdition('e1'))!.city, undefined);
});

test('namesEvent matches adjacent compound words like after party / afterparty', () => {
  assert.equal(
    namesEvent('Seven Lions - Official Higher Love Red Rocks Afterparty · September 27, 2024', {
      name: 'seven lions red rocks after party',
      year: 2024,
    }),
    true,
  );
  assert.equal(
    namesEvent('Madeon Red Rocks Main Show 2024', {
      name: 'seven lions red rocks after party',
      year: 2024,
    }),
    false,
  );
});

test('geminiReader fetches Brave results whose snippet omits words, checks full page text, and caps fetches at MAX_GEMINI_FETCHES', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const calls = { n: 0 };
    const gen = fakeGemini(
      () => ({ dateQuote: 'September 27, 2024', venue: 'Gothic Theatre', city: 'Englewood, CO', placeQuote: 'Gothic Theatre, Englewood, CO' }),
      calls,
    );
    const urls = Array.from({ length: 8 }, (_, i) => `https://page.example/p${i + 1}`);
    const results = urls.map((url, i) => ({
      url,
      title: i === 6 ? 'Seven Lions Tickets' : 'Concert listing',
      description: 'Buy tickets now.',
    }));
    const pages: Record<string, { body: unknown }> = {
      'https://api.search.brave.com/': { body: { web: { results } } },
    };
    for (const u of urls) pages[u] = { body: '<p>Unrelated show</p>' };
    // Put the matching page at index 3 (the 4th fetch — right at MAX_GEMINI_FETCHES).
    pages[urls[3]] = {
      body: '<p>Seven Lions - Official Higher Love Red Rocks Afterparty · September 27, 2024 at Gothic Theatre, Englewood, CO</p>',
    };
    const { fetcher, calls: fetched } = fakeFetcher(pages);
    const notes: string[] = [];
    const { reader } = await readerFor(gen);
    const out = await geminiReader(reader, 'evt-7l', () => NOW).read(
      { name: 'seven lions red rocks after party', year: 2024 },
      [],
      fetcher,
      notes,
    );
    assert.equal(fetched.filter((u) => u.startsWith('https://page.example/')).length, MAX_GEMINI_FETCHES);
    assert.equal(calls.n, 1);
    assert.equal(out.length, 1);
    assert.equal(out[0].startDate, '2024-09-27');
    assert.equal(out[0].venue, 'Gothic Theatre');
    assert.equal(out[0].city, 'Englewood, CO');

    // Accurate note when Brave is enabled but returns 0 results.
    const emptyFetcher = fakeFetcher({ 'https://api.search.brave.com/': { body: { web: { results: [] } } } }).fetcher;
    const emptyNotes: string[] = [];
    const emptyOut = await geminiReader(reader, 'evt-empty', () => NOW).read(
      { name: 'seven lions red rocks after party', year: 2024 },
      [],
      emptyFetcher,
      emptyNotes,
    );
    assert.deepEqual(emptyOut, []);
    assert.deepEqual(emptyNotes, ['gemini: no web page to read (web search returned no pages for this event).']);
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
  // Accurate note when Brave is not configured.
  const noKeyNotes: string[] = [];
  const { reader } = await readerFor(fakeGemini(() => ({}), { n: 0 }));
  const noKeyOut = await geminiReader(reader, 'evt-nokey', () => NOW).read(
    { name: 'Porter Robinson', year: 2024 },
    [],
    fakeFetcher({}).fetcher,
    noKeyNotes,
  );
  assert.deepEqual(noKeyOut, []);
  assert.deepEqual(noKeyNotes, ['gemini: no web page to read (web search is not configured; set BRAVE_SEARCH_API_KEY).']);
});

test('geminiReader stops gracefully on BudgetExhausted in full-page loop and snippet fallback without throwing', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    // 1. Full-page loop budget exhaustion: stops early, returns note, never throws BudgetExhausted.
    const pageCalls = { n: 0 };
    const { reader } = await readerFor(
      fakeGemini(
        () => ({ dateQuote: 'September 27, 2024', venue: 'Gothic Theatre', city: 'Englewood, CO', placeQuote: 'Gothic Theatre, Englewood, CO' }),
        pageCalls,
      ),
    );
    const tightBudget = makeBudget();
    tightBudget.limit = 10;
    tightBudget.reserve = 4; // ordinary ceiling = 6
    const braveOnlyFetcher = {
      async get(url: string) {
        if (url.startsWith('https://api.search.brave.com/')) {
          return {
            url,
            status: 200,
            headers: {},
            body: JSON.stringify({
              web: {
                results: [
                  { url: 'https://p1.example/a', title: 'Seven Lions Afterparty September 27, 2024', description: 'Show' },
                ],
              },
            }),
          };
        }
        throw new BudgetExhausted(tightBudget.used, tightBudget.limit);
      },
    };
    const notes1: string[] = [];
    const out1 = await runWithBudget(tightBudget, () =>
      geminiReader(reader, 'evt-b1', () => NOW).read({ name: 'seven lions afterparty', year: 2024 }, [], braveOnlyFetcher, notes1),
    );
    assert.equal(out1.length, 0);
    assert.ok(notes1.some((n) => n.includes('stopped early to stay within request budget')));
    assert.equal(pageCalls.n, 0);

    // 2. Snippet fallback budget guard: skips Gemini call when remaining ordinary budget < 7.
    const snippetBudget = makeBudget();
    snippetBudget.limit = 12;
    snippetBudget.reserve = 4; // ordinary ceiling = 8
    snippetBudget.used = 2; // remaining = 6 (< 7)
    const snippetNotes: string[] = [];
    const out2 = await runWithBudget(snippetBudget, () =>
      geminiReader(reader, 'evt-b2', () => NOW).read(
        { name: 'seven lions afterparty', year: 2024 },
        [],
        {
          async get(url: string) {
            if (url.startsWith('https://api.search.brave.com/')) {
              return {
                url,
                status: 200,
                headers: {},
                body: JSON.stringify({
                  web: {
                    results: [
                      { url: 'https://www.axs.com/e/1', title: 'Seven Lions Afterparty September 27, 2024', description: 'Gothic Theatre' },
                    ],
                  },
                }),
              };
            }
            return { url, status: 404, headers: {}, body: '' };
          },
        },
        snippetNotes,
      ),
    );
    assert.equal(out2.length, 0);
    assert.ok(snippetNotes.some((n) => n.includes('stopped early to stay within request budget')));
    assert.equal(pageCalls.n, 0);
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('researchEvent with reader defers braveFinder so only 1 Brave search runs during Deep search', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const { reader } = await readerFor(fakeGemini(() => ({}), { n: 0 }));
    const { fetcher, calls } = fakeFetcher({
      'https://api.search.brave.com/': { body: { web: { results: [] } } },
    });
    const ev = newEvent('Seven Lions red rocks after party', NOW);
    const out = await researchEvent(ev, [braveFinder], fetcher, NOW, geminiReader(reader, ev.id, () => NOW));
    assert.equal(calls.filter((u) => u.startsWith('https://api.search.brave.com/')).length, 1);
    assert.ok(out.details.notes.some((n) => n.includes('deferred to deep search')));
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('geminiReader catches upstream Gemini HttpError / 400 FAILED_PRECONDITION / 503 cleanly on full-page and snippet fallback', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    // 1. Full-page loop: SDK-style 400 FAILED_PRECONDITION stops further Gemini calls and returns safe note.
    let genCalls = 0;
    const geoBlocked: Generator = {
      model: 'fake-lite',
      async generate() {
        genCalls += 1;
        throw new Error('{"error":{"code":400,"message":"User location is not supported for the API use.","status":"FAILED_PRECONDITION"}}');
      },
    };
    const { reader: geoReader } = await readerFor(geoBlocked);
    const { fetcher: f1 } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: {
          web: {
            results: [
              { url: 'https://p1.example/1', title: 'Seven Lions Afterparty September 27, 2024', description: 'Show' },
              { url: 'https://p2.example/2', title: 'Seven Lions Afterparty September 27, 2024', description: 'Show' },
            ],
          },
        },
      },
      'https://p1.example/1': { body: '<p>Seven Lions Afterparty September 27, 2024 at Gothic Theatre</p>' },
      'https://p2.example/2': { body: '<p>Seven Lions Afterparty September 27, 2024 at Gothic Theatre</p>' },
    });
    const notes1: string[] = [];
    const out1 = await geminiReader(geoReader, 'evt-geo', () => NOW).read(
      { name: 'seven lions afterparty', year: 2024 },
      [],
      f1,
      notes1,
    );
    assert.equal(out1.length, 0);
    assert.equal(genCalls, 1);
    assert.ok(notes1.includes('gemini: reader unavailable (HTTP 400)'));
    assert.ok(!notes1.some((n) => n.includes('FAILED_PRECONDITION')));

    // 2. Snippet fallback: HttpError(503) stops cleanly without throwing.
    const unavailable: Generator = {
      model: 'fake-lite',
      async generate() {
        throw new HttpError(503, 'https://generativelanguage.googleapis.com/', 'Service unavailable');
      },
    };
    const { reader: errReader } = await readerFor(unavailable);
    const { fetcher: f2 } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: {
          web: {
            results: [
              { url: 'https://www.axs.com/e/1', title: 'Seven Lions Afterparty September 27, 2024', description: 'Gothic Theatre' },
            ],
          },
        },
      },
    });
    const notes2: string[] = [];
    const out2 = await geminiReader(errReader, 'evt-503', () => NOW).read(
      { name: 'seven lions afterparty', year: 2024 },
      [],
      f2,
      notes2,
    );
    assert.equal(out2.length, 0);
    assert.ok(notes2.includes('gemini: reader unavailable (HTTP 503)'));
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('three consecutive Deep search presses advance across Brave ranks 1-4 -> 5-8 -> 9-10 without ping-pong, and Search as resets skipped URLs', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const urls = Array.from({ length: 10 }, (_, i) => `https://site${i + 1}.example/show-${i + 1}`);
    const results = urls.map((url, i) => ({
      url,
      title: `Seven Lions Red Rocks Afterparty 2024 #${i + 1}`,
      description: 'Event listing details.',
    }));
    const pages: Record<string, { body: unknown }> = {
      'https://api.search.brave.com/': { body: { web: { results } } },
    };
    for (const u of urls) {
      pages[u] = { body: `<p>Seven Lions Red Rocks Afterparty 2024 — event details page with enough content to pass shell check. ${'info '.repeat(35)}</p>` };
    }
    const gen = fakeGemini(() => ({}), { n: 0 });
    const { reader } = await readerFor(gen, 50, readReaderConfig({ READER_MAX_CALLS_PER_JOB: '20' }));
    let ev = newEvent('Seven Lions red rocks after party 2024', NOW);

    const f1 = fakeFetcher(pages);
    ev = await researchEvent(ev, [braveFinder], f1.fetcher, NOW, geminiReader(reader, ev.id, () => NOW));
    assert.deepEqual(f1.calls.filter((u) => u.includes('.example/')), urls.slice(0, 3));

    const f2 = fakeFetcher(pages);
    ev = await researchEvent(ev, [braveFinder], f2.fetcher, NOW, geminiReader(reader, ev.id, () => NOW));
    assert.deepEqual(f2.calls.filter((u) => u.includes('.example/')), urls.slice(3, 6));

    const f3 = fakeFetcher(pages);
    ev = await researchEvent(ev, [braveFinder], f3.fetcher, NOW, geminiReader(reader, ev.id, () => NOW));
    assert.deepEqual(f3.calls.filter((u) => u.includes('.example/')), urls.slice(6, 9));

    // Changing Search as... resets skipped URLs and starts fresh from rank 1 (fetching up to MAX_GEMINI_FETCHES = 4).
    const f4 = fakeFetcher(pages);
    await researchEvent(ev, [braveFinder], f4.fetcher, NOW, geminiReader(reader, ev.id, () => NOW), undefined, {
      searchQuery: 'Seven Lions Gothic Theatre 2024',
    });
    assert.deepEqual(f4.calls.filter((u) => u.includes('.example/')), urls.slice(0, 4));
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('scoreBraveResult demotes resellers below afterparty, date-bearing, and directory pages within MAX_GEMINI_FETCHES', () => {
  const q = { name: 'Seven Lions red rocks after party', year: 2024, isAfterparty: true };
  const reseller = scoreBraveResult({ url: 'https://www.eventticketscenter.com/seven-lions', title: 'Seven Lions Red Rocks', description: 'Buy tickets' }, q);
  const vivid = scoreBraveResult({ url: 'https://www.vividseats.com/seven-lions', title: 'Seven Lions Red Rocks', description: 'Tickets' }, q);
  const shazam = scoreBraveResult({ url: 'https://www.shazam.com/event/abc', title: 'Seven Lions Afterparty', description: 'Sep 27, 2024 Gothic Theatre' }, q);
  const dice = scoreBraveResult({ url: 'https://dice.fm/event/xyz', title: 'Seven Lions After Party', description: 'Tickets' }, q);
  assert.ok(shazam > dice);
  assert.ok(dice > reseller);
  assert.ok(dice > vivid);
});

test('isShellOrEmptyPage skips 450-char JS/bot-wall shell without calling Gemini, while preserving 450-char sparse dated flyer', async () => {
  const shell = `Enable JavaScript. Checking your browser before accessing this site. ${'Please wait. '.repeat(30)}`;
  assert.ok(shell.length > 400 && shell.length < 1500);
  assert.equal(isShellOrEmptyPage(shell), true);

  const flyer = `Seven Lions Official Red Rocks Afterparty at Gothic Theatre, Englewood, CO — September 27, 2024. Doors 11pm, 18+. ${'Lineup info. '.repeat(28)}`;
  assert.ok(flyer.length > 400 && flyer.length < 1500);
  assert.equal(isShellOrEmptyPage(flyer), false);

  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const calls = { n: 0 };
    const gen = fakeGemini(
      () => ({ dateQuote: 'September 27, 2024', venue: 'Gothic Theatre', city: 'Englewood, CO', placeQuote: 'Gothic Theatre, Englewood, CO' }),
      calls,
    );
    const { reader } = await readerFor(gen);
    const { fetcher } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: {
          web: {
            results: [
              { url: 'https://shell.example/a', title: 'Seven Lions Afterparty', description: 'Shell' },
              { url: 'https://flyer.example/b', title: 'Seven Lions Afterparty', description: 'Flyer' },
            ],
          },
        },
      },
      'https://shell.example/a': { body: `<p>${shell}</p>` },
      'https://flyer.example/b': { body: `<p>${flyer}</p>` },
    });
    const notes: string[] = [];
    const out = await geminiReader(reader, 'evt-shell', () => NOW).read(
      { name: 'Seven Lions red rocks after party', year: 2024, isAfterparty: true },
      [],
      fetcher,
      notes,
    );
    assert.equal(calls.n, 1);
    assert.equal(out.length, 1);
    assert.ok(notes.some((n) => n.startsWith('gemini: skipped https://shell.example/a,')));
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

test('classifyMissReason covers every LookupMissReason enum branch deterministically', async () => {
  const { classifyMissReason, createEmptyDeepStats } = await import('../src/server/events/details.ts');
  const base = createEmptyDeepStats();

  assert.equal(classifyMissReason({ mode: 'structured', finalCandidateCount: 1 }), 'hit');
  assert.equal(classifyMissReason({ mode: 'deep', finalCandidateCount: 2, deep: base }), 'hit');
  assert.equal(classifyMissReason({ mode: 'structured', finalCandidateCount: 0 }), 'needs_deep');
  assert.equal(classifyMissReason({ mode: 'deep', finalCandidateCount: 0, deep: { ...base, quotaOrBudgetStopped: true } }), 'quota_or_budget');
  assert.equal(classifyMissReason({ mode: 'deep', finalCandidateCount: 0, deep: { ...base, braveResultCount: 0, urlsMatched: 0 } }), 'discovery_empty');
  assert.equal(classifyMissReason({ mode: 'deep', finalCandidateCount: 0, deep: { ...base, braveResultCount: 3, urlsMatched: 0 } }), 'discovery_empty');
  assert.equal(
    classifyMissReason({ mode: 'deep', finalCandidateCount: 0, deep: { ...base, braveResultCount: 3, urlsMatched: 2, readerCallsAttempted: 1, verbatimRejectedCount: 1 } }),
    'verbatim_rejected',
  );
  assert.equal(
    classifyMissReason({ mode: 'deep', finalCandidateCount: 0, deep: { ...base, braveResultCount: 3, urlsMatched: 2, pagesTooLargeCount: 1, readerCallsAttempted: 0 } }),
    'too_large',
  );
  assert.equal(
    classifyMissReason({ mode: 'deep', finalCandidateCount: 0, deep: { ...base, braveResultCount: 3, urlsMatched: 2, fetchBlockedCount: 1, readerCallsAttempted: 0 } }),
    'fetch_blocked',
  );
  assert.equal(
    classifyMissReason({ mode: 'deep', finalCandidateCount: 0, deep: { ...base, braveResultCount: 3, urlsMatched: 2, pagesShellOrEmptyCount: 1, readerCallsAttempted: 0 } }),
    'shell_filtered',
  );
  assert.equal(
    classifyMissReason({ mode: 'deep', finalCandidateCount: 0, deep: { ...base, braveResultCount: 3, urlsMatched: 2, readerCallsAttempted: 1 } }),
    'reader_empty',
  );
  assert.equal(
    classifyMissReason({ mode: 'deep', finalCandidateCount: 0, deep: { ...base, braveResultCount: 3, urlsMatched: 2, pagesFailedNamesEvent: 2 } }),
    'discovery_empty',
  );
});

test('Deep search populates funnel counters, missReason, deepRetryAttempt, and subrequestsUsed without leaking URLs', async () => {
  process.env.BRAVE_SEARCH_API_KEY = 'k';
  try {
    const triedUrl = 'https://tried.example/secret-slug';
    const shellUrl = 'https://shell.example/secret-shell';
    const bigUrl = 'https://big.example/secret-huge';
    const rejectUrl = 'https://reject.example/secret-verbatim';
    const { fetcher } = fakeFetcher({
      'https://api.search.brave.com/': {
        body: {
          web: {
            results: [
              { url: triedUrl, title: 'Seven Lions Afterparty 2024', description: 'Already tried' },
              { url: shellUrl, title: 'Seven Lions Afterparty 2024', description: 'Shell' },
              { url: bigUrl, title: 'Seven Lions Afterparty 2024', description: 'Huge' },
              { url: rejectUrl, title: 'Seven Lions Afterparty 2024', description: 'Verbatim reject' },
            ],
          },
        },
      },
      [shellUrl]: { body: '<p>Please enable JavaScript to continue.</p>' },
      [bigUrl]: { body: `<p>Seven Lions Afterparty 2024 ${'x'.repeat(35000)}</p>` },
      [rejectUrl]: { body: `<p>Seven Lions Afterparty 2024 at Gothic Theatre in Englewood, CO. ${'a'.repeat(200)}</p>` },
    });

    let callIdx = 0;
    const reader = {
      provider: 'gemini',
      model: 'fake',
      async extractEventDetails({ text }: { text: string }) {
        callIdx += 1;
        if (text.length > 30000) return { ok: false as const, reason: 'input_too_large' as const, usage: null };
        // Return a date quote not on the page so checkedCandidate rejects it via isVerbatim.
        return { ok: true as const, value: { dateQuote: 'December 31, 2024', venue: 'Ghost Room', placeQuote: 'Ghost Room' }, usage: null };
      },
      async extractPerformers() { return { ok: true as const, value: [], usage: null }; },
      async discoverLineupUrls() { return []; },
    };

    const ev = {
      ...newEvent('Seven Lions Afterparty 2024', NOW),
      details: {
        status: 'none' as const,
        candidates: [],
        notes: [`gemini: skipped ${triedUrl}, page is empty or requires JavaScript/verification.`],
        checkedAt: NOW.toISOString(),
      },
    };
    const budget = makeBudget();
    let diag: import('../src/server/events/details.ts').DetailsLookupDiagnostics | undefined;
    await runWithBudget(budget, () =>
      researchEvent(ev, [braveFinder], fetcher, NOW, geminiReader(reader as any, ev.id, () => NOW), undefined, {
        onDiagnostics: (d) => { diag = d; },
      }),
    );

    assert.ok(diag);
    assert.equal(diag.isColdLookup, true);
    assert.equal(diag.missReason, 'verbatim_rejected');
    assert.equal(diag.deepRetryAttempt, 2);
    assert.equal(typeof diag.subrequestsUsed, 'number');
    assert.ok(diag.deep);
    assert.equal(diag.deep.urlsSkippedTriedCount, 1);
    assert.equal(diag.deep.urlsMatched, 3);
    assert.equal(diag.deep.pagesShellOrEmptyCount, 1);
    assert.equal(diag.deep.pagesTooLargeCount, 1);
    assert.equal(diag.deep.readerCallsAttempted, 1);
    assert.equal(diag.deep.verbatimRejectedCount, 1);
    assert.equal(diag.deep.quotaOrBudgetStopped, false);
    assert.equal(callIdx, 2);

    const serialized = JSON.stringify(diag);
    for (const secret of [triedUrl, shellUrl, bigUrl, rejectUrl]) {
      assert.ok(!serialized.includes(secret), `diagnostics must not leak ${secret}`);
    }
  } finally {
    delete process.env.BRAVE_SEARCH_API_KEY;
  }
});

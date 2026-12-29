import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  DEEP_BRAVE_SOURCE,
  DEEP_MONTHLY_ALLOWANCE,
  deepAllowanceLeft,
  deepQueries,
  deepSearchWanted,
  runDeepSearch,
} from '../src/server/events/deepSearch.ts';
import { braveCapFetcher, BRAVE_SETTING } from '../src/server/events/braveBudget.ts';
import { newEvent } from '../src/server/events/service.ts';
import { readReaderConfig } from '../src/server/reader/config.ts';
import { guardedFromGemini } from '../src/server/reader/guardedReader.ts';
import { QuotaExhaustedError, QuotaLedger } from '../src/server/lineup/quota.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { LoggedEvent } from '../src/server/events/types.ts';
import { fakeFetcher } from './fakes.ts';

const NOW = new Date('2026-10-20T12:00:00Z');
const PAGE = '<html><body><h1>Porter Robinson: Smile! :D World Tour</h1><p>Saturday, Oct 5, 2024 · Greek Theatre, Los Angeles, CA</p></body></html>';
const URL_A = 'https://greek.example/porter';
const answer = { dateQuote: 'Oct 5, 2024', venue: 'Greek Theatre', city: 'Los Angeles, CA', placeQuote: 'Greek Theatre, Los Angeles, CA' };

type Generator = { model: string; generate: (a: unknown) => Promise<{ text: string; promptTokens: number; candidatesTokens: number; thoughtsTokens: number }> };
const fakeModel = (calls: { n: number }, got: () => Record<string, unknown> = () => answer): Generator => ({
  model: 'fake-lite',
  async generate() {
    calls.n += 1;
    return { text: JSON.stringify(got()), promptTokens: 10, candidatesTokens: 10, thoughtsTokens: 0 };
  },
});

async function setup(gen: Generator) {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'deep-search-')));
  const quota = new QuotaLedger(store, { provider: 'gemini', model: 'fake-lite', dailyLimit: 50, perMinute: 100 });
  return { store, reader: guardedFromGemini(gen as never, store, quota, () => NOW, readReaderConfig({})) };
}

function memory(ev: LoggedEvent) {
  let cur = ev;
  return { get: () => cur, set: (e: LoggedEvent) => { cur = e; }, getEvent: async () => cur, putEvent: async (e: LoggedEvent) => { cur = e; } };
}

// A saved event whose queued research found nothing.
function researched(input: string, extra: Partial<LoggedEvent> = {}, status: 'none' | 'choose' | 'matched' = 'none'): LoggedEvent {
  const ev = { ...newEvent(input, NOW), ...extra };
  return { ...ev, details: { ...ev.details, status, candidates: [], notes: [] } };
}

const braveReply = (urls: string[]) => ({ body: { web: { results: urls.map((url) => ({ url, title: 't', description: 'd' })) } } });

test('deep search is wanted only when research found nothing usable, the event has a year, and it never ran before', () => {
  const yearOnly = researched('Porter Robinson 2024');
  assert.equal(deepSearchWanted(yearOnly), true); // year-only events included (4b.2)
  assert.equal(deepSearchWanted(researched('Porter Robinson')), false); // no year: nothing to search with
  assert.equal(deepSearchWanted({ ...yearOnly, details: { ...yearOnly.details, deepSearchedAt: NOW.toISOString() } }), false);
  assert.equal(deepSearchWanted(researched('Porter Robinson 2024', {}, 'matched')), false);
  assert.equal(deepSearchWanted({ ...yearOnly, details: { ...yearOnly.details, status: 'pending' } }), false);
  // A choose list that already gives a date leaves no gap for a year-only event.
  const dated = { ...yearOnly, details: { ...yearOnly.details, status: 'choose' as const, candidates: [{ id: 'c', startDate: '2024-10-05', sources: [] }] } };
  assert.equal(deepSearchWanted(dated), false);
  // A full date with venue and city typed has no gap.
  assert.equal(deepSearchWanted(researched('Porter Robinson Oct 5 2024', { venue: 'Greek Theatre', city: 'Los Angeles' })), false);
  assert.equal(deepSearchWanted(researched('Porter Robinson Oct 5 2024')), true);
});

test('deep queries: the event with its venue and when, then the venue with its city; at most 2, none equal to rung 3', () => {
  const ev = researched('Porter Robinson Oct 5 2024', { venue: 'Greek Theatre', city: 'Los Angeles, CA' });
  assert.deepEqual(deepQueries(ev), ['"Porter Robinson" Greek Theatre October 2024', '"Greek Theatre" Los Angeles October 2024']);
  assert.deepEqual(deepQueries(researched('Porter Robinson 2024', { city: 'Los Angeles' })), []); // same as rung 3: not sent again
  assert.deepEqual(deepQueries(researched('Porter Robinson 2024')), []);
  assert.deepEqual(deepQueries(researched('Porter Robinson Oct 5 2024')), ['"Porter Robinson" October 2024']);
  assert.deepEqual(deepQueries(researched('Porter Robinson')), []);
});

test('deep allowance: 60 a month of its own, never past the 200 cap', async () => {
  const { store } = await setup(fakeModel({ n: 0 }));
  assert.equal(await deepAllowanceLeft(store, NOW), DEEP_MONTHLY_ALLOWANCE);
  await store.putSetting(BRAVE_SETTING, { month: '2026-10', used: 100, bySource: { [DEEP_BRAVE_SOURCE]: 58 } });
  assert.equal(await deepAllowanceLeft(store, NOW), 2);
  await store.putSetting(BRAVE_SETTING, { month: '2026-10', used: 199, bySource: { [DEEP_BRAVE_SOURCE]: 10 } });
  assert.equal(await deepAllowanceLeft(store, NOW), 1);
  await store.putSetting(BRAVE_SETTING, { month: '2026-09', used: 200, bySource: { [DEEP_BRAVE_SOURCE]: 60 } });
  assert.equal(await deepAllowanceLeft(store, NOW), DEEP_MONTHLY_ALLOWANCE); // last month does not count
});

test('deep search reads pages that name the event and offers candidates without applying them', async () => {
  const calls = { n: 0 };
  const { store, reader } = await setup(fakeModel(calls));
  const { fetcher: raw, calls: fetched } = fakeFetcher({
    'https://api.search.brave.com/': braveReply(['https://www.axs.com/e/1', 'https://other.example/x', URL_A, 'https://c.example/y']),
    'https://other.example/x': { body: '<p>Another show entirely, 2024</p>' },
    [URL_A]: { body: PAGE },
    'https://c.example/y': { body: PAGE },
  });
  const fetcher = braveCapFetcher(raw, store, () => NOW);
  const ev = researched('Porter Robinson Oct 5 2024', { venue: 'Greek Theatre' });
  const mem = memory(ev);
  const out = await runDeepSearch({ store: mem, settings: store, reader, fetcher, braveKey: 'k', now: NOW }, ev.id);
  assert.equal(out, 'found');
  assert.equal(calls.n, 2); // at most 2 pages read
  assert.ok(!fetched.some((u) => u.includes('axs.com'))); // never AXS
  const saved = mem.get();
  assert.equal(saved.details.status, 'choose');
  assert.equal(saved.city, undefined); // never applied, even with a full date
  assert.equal(saved.venue, 'Greek Theatre'); // typed, untouched
  assert.equal(saved.details.candidates[0].startDate, '2024-10-05');
  assert.equal(saved.details.candidates[0].sources.length, 2);
  assert.ok(saved.details.deepSearchedAt);
  assert.ok(saved.details.notes.every((n) => n.startsWith('Deep search with AI:')));
  // Its searches count in the monthly counter under its own source.
  const counter = await store.getSetting<{ used: number; bySource: Record<string, number> }>(BRAVE_SETTING);
  assert.equal(counter?.bySource[DEEP_BRAVE_SOURCE], 2);
  // It runs once per event.
  assert.equal(await runDeepSearch({ store: mem, settings: store, reader, fetcher, braveKey: 'k', now: NOW }, ev.id), 'skipped');
});

test('deep search sends nothing to the reader when no page names the event, and skips large pages without cutting them', async () => {
  const calls = { n: 0 };
  const { store, reader } = await setup(fakeModel(calls));
  const big = `<p>Porter Robinson Oct 5, 2024 Greek Theatre ${'x'.repeat(30000)}</p>`;
  const { fetcher } = fakeFetcher({
    'https://api.search.brave.com/': braveReply(['https://a.example/1', 'https://b.example/2']),
    'https://a.example/1': { body: '<p>Nothing about it</p>' },
    'https://b.example/2': { body: big },
  });
  const ev = researched('Porter Robinson 2024', { venue: 'Greek Theatre' });
  const mem = memory(ev);
  assert.equal(await runDeepSearch({ store: mem, settings: store, reader, fetcher, braveKey: 'k', now: NOW }, ev.id), 'nothing');
  assert.equal(calls.n, 0);
  assert.equal(mem.get().details.status, 'none');
  assert.ok(mem.get().details.deepSearchedAt);
  assert.ok(mem.get().details.notes.some((n) => n.includes('nothing was sent to the AI')));
});

test('deep search stops on a quota error: a note, no retry, no other model', async () => {
  const refusing: Generator = {
    model: 'fake-lite',
    async generate() {
      throw new QuotaExhaustedError(new Date('2026-10-21T07:00:00Z'), 'daily limit reached');
    },
  };
  const { store, reader } = await setup(refusing);
  const { fetcher } = fakeFetcher({ 'https://api.search.brave.com/': braveReply([URL_A, 'https://c.example/y']), [URL_A]: { body: PAGE }, 'https://c.example/y': { body: PAGE } });
  const ev = researched('Porter Robinson 2024', { venue: 'Greek Theatre' });
  const mem = memory(ev);
  assert.equal(await runDeepSearch({ store: mem, settings: store, reader, fetcher, braveKey: 'k', now: NOW }, ev.id), 'stopped');
  assert.ok(mem.get().details.notes.some((n) => n.startsWith('Deep search with AI: stopped')));
  assert.equal(mem.get().details.status, 'none');
});

test('deep search does not search once its monthly allowance is used up', async () => {
  const calls = { n: 0 };
  const { store, reader } = await setup(fakeModel(calls));
  await store.putSetting(BRAVE_SETTING, { month: '2026-10', used: 60, bySource: { [DEEP_BRAVE_SOURCE]: 60 } });
  const { fetcher, calls: fetched } = fakeFetcher({ 'https://api.search.brave.com/': braveReply([URL_A]), [URL_A]: { body: PAGE } });
  const ev = researched('Porter Robinson 2024', { venue: 'Greek Theatre' });
  const mem = memory(ev);
  assert.equal(await runDeepSearch({ store: mem, settings: store, reader, fetcher, braveKey: 'k', now: NOW }, ev.id), 'nothing');
  assert.equal(fetched.length, 0);
  assert.equal(calls.n, 0);
  assert.ok(mem.get().details.notes.some((n) => n.includes('used up')));
});

test('deep search keeps a pick made while it ran', async () => {
  const calls = { n: 0 };
  const { store, reader } = await setup(fakeModel(calls));
  const { fetcher } = fakeFetcher({ 'https://api.search.brave.com/': braveReply([URL_A]), [URL_A]: { body: PAGE } });
  const ev = researched('Porter Robinson 2024', { venue: 'Greek Theatre' });
  const mem = memory(ev);
  const picked = { ...ev, startDate: '2024-10-05', city: 'Los Angeles', details: { ...ev.details, status: 'matched' as const } };
  let reads = 0;
  const racing = {
    ...mem,
    getEvent: async () => {
      if (++reads === 1) return ev;
      await mem.putEvent(picked);
      return picked;
    },
  };
  assert.equal(await runDeepSearch({ store: racing, settings: store, reader, fetcher, braveKey: 'k', now: NOW }, ev.id), 'skipped');
  assert.equal(mem.get().details.status, 'matched');
  assert.equal(mem.get().city, 'Los Angeles');
  assert.equal(mem.get().details.candidates.length, 0);
});

// Production-sized check: settings, spend guards and the ai_calls log on the Supabase store, every fetch and model
// call charged, the event store charged one call per read or write. One message must stay inside 45.
test('one deep search message stays inside the Worker subrequest budget', async () => {
  const { fakeSupabase, inWorkerBudget } = await import('./helpers/fakeSupabase.ts');
  const { SupabaseLineupStore } = await import('../src/server/lineup/store/supabaseStore.ts');
  const { currentBudget } = await import('../src/server/lineup/budget.ts');
  // The live guard is one reader_preflight and one reader_settle call per model call (migration 0040).
  const fake = fakeSupabase({ rpc: { reader_preflight: () => ({ ok: true }), reader_settle: () => null } });
  const store = new SupabaseLineupStore(fake.db as any);
  const charged: Generator = {
    model: 'fake-lite',
    async generate() {
      currentBudget()?.take();
      return { text: JSON.stringify(answer), promptTokens: 10, candidatesTokens: 10, thoughtsTokens: 0 };
    },
  };
  const quota = new QuotaLedger(store, { provider: 'gemini', model: 'fake-lite', dailyLimit: 50, perMinute: 100 });
  const reader = guardedFromGemini(charged as never, store, quota, () => NOW, readReaderConfig({}));
  const pages = ['https://a.example/1', 'https://b.example/2', 'https://c.example/3', URL_A, 'https://e.example/5'];
  const { fetcher: raw } = fakeFetcher({
    'https://api.search.brave.com/': braveReply(pages),
    'https://a.example/1': { body: '<p>Not it</p>' },
    'https://b.example/2': { body: '<p>Not it either</p>' },
    'https://c.example/3': { body: PAGE },
    [URL_A]: { body: PAGE },
    'https://e.example/5': { body: PAGE },
  });
  const fetcher = braveCapFetcher({ get: async (u, i) => { currentBudget()?.take(); return raw.get(u, i); } }, store, () => NOW);
  const ev = researched('Porter Robinson Oct 5 2024', { venue: 'Greek Theatre' });
  let cur = ev;
  const events = {
    getEvent: async () => { currentBudget()?.take(); return cur; },
    putEvent: async (e: LoggedEvent) => { currentBudget()?.take(); cur = e; },
  };
  const run = await inWorkerBudget(() => runDeepSearch({ store: events, settings: store, reader, fetcher, braveKey: 'k', now: NOW }, ev.id));
  assert.equal(run.error, undefined);
  assert.equal(run.value, 'found');
  // The worker adds refusals load and save and one trace row: 3 more.
  assert.ok(run.used + 3 <= 45, `used ${run.used} of 45`);
});

test('deep search matches pages using compound spellings like afterparty', async () => {
  const calls = { n: 0 };
  const afterpartyAnswer = {
    dateQuote: 'September 27, 2024',
    venue: 'Gothic Theatre',
    city: 'Englewood, CO',
    placeQuote: 'Gothic Theatre, Englewood, CO',
  };
  const { store, reader } = await setup(fakeModel(calls, () => afterpartyAnswer));
  const pageUrl = 'https://gothic.example/seven-lions-afterparty';
  const { fetcher } = fakeFetcher({
    'https://api.search.brave.com/': braveReply([pageUrl]),
    [pageUrl]: {
      body: '<html><body><h1>Seven Lions - Official Higher Love Red Rocks Afterparty</h1><p>September 27, 2024 · Gothic Theatre, Englewood, CO</p></body></html>',
    },
  });
  const ev = researched('seven lions red rocks after party 2024', { venue: 'Gothic Theatre' });
  const mem = memory(ev);
  const out = await runDeepSearch({ store: mem, settings: store, reader, fetcher, braveKey: 'k', now: NOW }, ev.id);
  assert.equal(out, 'found');
  assert.equal(calls.n, 1);
  assert.equal(mem.get().details.status, 'choose');
  assert.equal(mem.get().details.candidates[0].startDate, '2024-09-27');
});

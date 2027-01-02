import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { dispatch } from './helpers/testApp.ts';
import { eventsRouter, type EventsRunner } from '../src/server/events/routes.ts';
import { runQueuedResearch, type DetailFinder } from '../src/server/events/details.ts';
import {
  candidateId,
  canonicalizeCandidateUrl,
  commitBackgroundEventUpdate,
  dedupeCandidateIds,
} from '../src/server/events/backgroundCommit.ts';
import { withEntityLinks } from '../src/server/entities/linkingStore.ts';
import { makeBudget, runWithBudget } from '../src/server/lineup/budget.ts';
import { newEvent } from '../src/server/events/service.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { PipelineDeps } from '../src/server/lineup/pipeline.ts';
import { fakeFetcher } from './fakes.ts';

const NOW = new Date('2026-11-13T12:00:00Z');

const found: DetailFinder = {
  id: 'setlistfm',
  enabled: () => true,
  find: async () => [
    {
      id: 'c1',
      startDate: '2024-10-05',
      venue: 'Greek Theatre',
      city: 'Los Angeles',
      sources: [{ sourceType: 'setlistfm', sourceUrl: 'https://setlistfm.example/x', fields: ['startDate', 'venue', 'city'] }],
    },
  ],
};

async function withStore(fn: (store: FileLineupStore, deps: PipelineDeps) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'queued-research-'));
  try {
    const store = new FileLineupStore(dir);
    const deps: PipelineDeps = { store, fetcher: fakeFetcher({}).fetcher, adapters: [], lateAdapters: [], gemini: null, quota: null, search: null, now: () => NOW };
    await fn(store, deps);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const appFor = (deps: PipelineDeps, runner: EventsRunner) => {
  const app = express();
  app.use(express.json());
  app.use('/api', eventsRouter(deps, runner, []));
  return app;
};

test('queued research fills empty fields, keeps what was typed, and saves the result', async () => {
  await withStore(async (store) => {
    const ev = newEvent('Porter Robinson at the Greek Oct 5 2024', NOW);
    await store.putEvent(ev);
    const out = await runQueuedResearch(store, ev.id, [found], fakeFetcher({}).fetcher, NOW);
    assert.equal(out?.details.status, 'matched');
    assert.equal(out?.venue, 'the Greek', 'typed venue is kept');
    assert.equal(out?.city, 'Los Angeles');
    assert.equal((await store.getEvent(ev.id))?.details.status, 'matched');
  });
});

test('queued research leaves an event alone that is no longer pending, or is gone', async () => {
  await withStore(async (store) => {
    const ev = { ...newEvent('Porter Robinson Oct 5 2024', NOW), details: { status: 'none' as const, candidates: [], notes: [] } };
    await store.putEvent(ev);
    assert.equal(await runQueuedResearch(store, ev.id, [found], fakeFetcher({}).fetcher, NOW), null);
    assert.equal((await store.getEvent(ev.id))?.details.status, 'none');
    assert.equal(await runQueuedResearch(store, 'missing', [found], fakeFetcher({}).fetcher, NOW), null);
  });
});

test('queued research does not overwrite an event resolved or checked manually while finders were in flight', async () => {
  await withStore(async (store) => {
    const ev = newEvent('carly rae jepsen bill graham', NOW);
    await store.putEvent(ev);
    const racingFinder: DetailFinder = {
      id: 'discovered',
      enabled: () => true,
      withoutYear: true,
      find: async () => {
        // Simulate a manual Check details finishing first with its own candidate UUID.
        const manual = {
          ...ev,
          details: {
            status: 'choose' as const,
            checkedAt: new Date(NOW.getTime() + 1000).toISOString(),
            candidates: [
              {
                id: 'manual-cand-id',
                startDate: '2019-06-28',
                sources: [{ sourceType: 'discovered' as const, sourceUrl: 'https://example.test/manual', fields: ['startDate' as const] }],
              },
            ],
            notes: ['manual check'],
          },
          updatedAt: new Date(NOW.getTime() + 1000).toISOString(),
        };
        await store.putEvent(manual);
        return [
          {
            id: 'queued-cand-id',
            startDate: '2019-06-28',
            sources: [{ sourceType: 'discovered', sourceUrl: 'https://example.test/queued', fields: ['startDate'] }],
          },
        ];
      },
    };
    const out = await runQueuedResearch(store, ev.id, [racingFinder], fakeFetcher({}).fetcher, NOW);
    assert.equal(out, null, 'superseded queued research must not commit');
    const stored = await store.getEvent(ev.id);
    assert.equal(stored?.details.status, 'choose');
    assert.equal(stored?.details.candidates[0]?.id, 'manual-cand-id', 'manual candidate UUID must stay intact');
  });
});

test('queued research preserves concurrent personal edits made while still pending', async () => {
  await withStore(async (store) => {
    const ev = newEvent('Porter Robinson at the Greek Oct 5 2024', NOW);
    await store.putEvent(ev);
    const racingFinder: DetailFinder = {
      id: 'setlistfm',
      enabled: () => true,
      find: async () => {
        await store.putEvent({ ...ev, notes: 'Front row!', updatedAt: new Date(NOW.getTime() + 500).toISOString() });
        return found.find({ name: ev.name, year: 2024 }, fakeFetcher({}).fetcher);
      },
    };
    const out = await runQueuedResearch(store, ev.id, [racingFinder], fakeFetcher({}).fetcher, NOW);
    assert.equal(out?.details.status, 'matched');
    assert.equal(out?.notes, 'Front row!', 'personal notes added while pending must survive');
    assert.equal((await store.getEvent(ev.id))?.notes, 'Front row!');
  });
});

test('POST /events with research: true saves, enqueues research and returns at once', async () => {
  await withStore(async (store, deps) => {
    const sent: string[] = [];
    const res = await dispatch(appFor(deps, { kick() {}, kickResearch: (id) => void sent.push(id) }), {
      method: 'POST',
      url: '/api/events',
      body: { text: 'Kaskade 2024', research: true },
    });
    assert.equal(res.status, 201);
    const body = res.json();
    assert.equal(body.research, 'queued');
    assert.equal(body.event.details.status, 'pending');
    assert.deepEqual(sent, [body.event.id]);
    assert.ok(await store.getEvent(body.event.id));
  });
});

test('a failed queue send never loses the save: the event stays pending', async () => {
  await withStore(async (store, deps) => {
    const runner: EventsRunner = { kick() {}, kickResearch: async () => { throw new Error('queue down'); } };
    const res = await dispatch(appFor(deps, runner), { method: 'POST', url: '/api/events', body: { text: 'Kaskade 2024', research: true } });
    assert.equal(res.status, 201);
    assert.equal(res.json().research, 'pending');
    assert.equal((await store.getEvent(res.json().event.id))?.details.status, 'pending');
  });
});

test('without research: true (imports) or without a queue, nothing is enqueued and no flag is returned', async () => {
  await withStore(async (_store, deps) => {
    const sent: string[] = [];
    const queued: EventsRunner = { kick() {}, kickResearch: (id) => void sent.push(id) };
    const plain = await dispatch(appFor(deps, queued), { method: 'POST', url: '/api/events', body: { text: 'Kaskade 2024' } });
    assert.equal(plain.json().research, undefined);
    const noQueue = await dispatch(appFor(deps, { kick() {} }), { method: 'POST', url: '/api/events', body: { text: 'Kaskade 2024', research: true } });
    assert.equal(noQueue.status, 201);
    assert.equal(noQueue.json().research, undefined);
    assert.deepEqual(sent, []);
  });
});

test('commitBackgroundEventUpdate skips entity reads on a real withEntityLinks store and commits inside runReserved()', async () => {
  await withStore(async (rawStore) => {
    let entityReads = 0;
    const origListEntities = rawStore.listEntities.bind(rawStore);
    rawStore.listEntities = async () => {
      entityReads += 1;
      return origListEntities();
    };
    const linkedStore = withEntityLinks(rawStore);
    const ev = newEvent('carly rae jepsen bill graham', NOW);
    await rawStore.putEvent(ev);

    // Spend ordinary budget down to the ordinary ceiling (only reserved calls left) to prove runReserved() works.
    const budget = makeBudget();
    budget.used = budget.limit - budget.reserve;
    const res = await runWithBudget(budget, () =>
      commitBackgroundEventUpdate(linkedStore, ev.id, {
        stillWanted: (latest) => latest.details.status === 'pending',
        buildNext: (latest) => ({
          ...latest,
          details: { ...latest.details, status: 'choose', notes: ['done'] },
          updatedAt: NOW.toISOString(),
        }),
      }),
    );
    assert.equal(res.outcome, 'written');
    assert.equal(res.unlinked, true);
    assert.equal(entityReads, 0, 'unlinked commit must skip entity-table scans on a real linkingStore');
    assert.equal((await rawStore.getEvent(ev.id))?.details.status, 'choose');
  });
});

test('candidateId is deterministic, strips only tracking params, prefers structured URLs, and dedupes collisions', () => {
  assert.equal(
    canonicalizeCandidateUrl('https://www.setlist.fm/setlist/x-1b917940.html?utm_source=brave&id=42&fbclid=abc#top'),
    'setlist.fm/setlist/x-1b917940.html?id=42',
  );
  assert.equal(
    canonicalizeCandidateUrl('https://m.setlist.fm/setlist/x-1b917940.html?id=42'),
    'setlist.fm/setlist/x-1b917940.html?id=42',
  );
  const id1 = candidateId({
    startDate: '2019-06-28',
    sources: [{ sourceType: 'setlistfm', sourceUrl: 'https://www.setlist.fm/setlist/x-1b917940.html' }],
  });
  const id2 = candidateId({
    startDate: '2019-06-28',
    venue: 'Bill Graham Civic Auditorium',
    sources: [
      { sourceType: 'discovered', sourceUrl: 'https://a.example.com/early' },
      { sourceType: 'setlistfm', sourceUrl: 'https://m.setlist.fm/setlist/x-1b917940.html?utm_medium=web' },
    ],
  });
  assert.equal(id1, id2, 'structured API URL priority keeps candidate ID stable across merged sources and added venue');
  assert.match(id1, /^cand:[0-9a-f]{16}$/);

  const deduped = dedupeCandidateIds([
    { id: id1, startDate: '2019-06-28', sources: [] },
    { id: id1, startDate: '2019-06-28', sources: [] },
    { id: id1, startDate: '2019-06-28', sources: [] },
  ]);
  assert.deepEqual(
    deduped.map((c) => c.id),
    [id1, `${id1}-2`, `${id1}-3`],
  );
});

test('static ratchet: Stage 1 background consumers must commit only through commitBackgroundEventUpdate', () => {
  const root = process.cwd();
  const checks: Array<{ file: string; fnStart: RegExp }> = [
    { file: 'src/server/events/details/runner.ts', fnStart: /export async function runQueuedResearch\b/ },
    { file: 'src/server/events/detailsGemini.ts', fnStart: /export async function runReaderPage\b/ },
    { file: 'src/server/events/deepSearch.ts', fnStart: /export async function runDeepSearch\b/ },
    { file: 'src/server/events/backfillResearch.ts', fnStart: /export async function runResearchBackfill\b/ },
  ];
  for (const { file, fnStart } of checks) {
    const src = readFileSync(path.join(root, file), 'utf8');
    const match = fnStart.exec(src);
    assert.ok(match, `expected function in ${file}`);
    const body = src.slice(match.index, match.index + 3500);
    assert.doesNotMatch(body, /\bstore\.putEvent\s*\(/, `${file} must not call store.putEvent() directly in background consumer`);
    assert.doesNotMatch(body, /\bputEventUnlinked\s*\(/, `${file} must not call putEventUnlinked() directly in background consumer`);
  }
});

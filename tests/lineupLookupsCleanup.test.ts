import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLookup, dismissDoneCanonicalJobs, dismissJob, type PipelineDeps } from '../src/server/lineup/pipeline.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import type { LookupJob } from '../src/server/lineup/types.ts';
import { fakeFetcher } from './fakes.ts';

async function deps(): Promise<PipelineDeps> {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'lookups-cleanup-')));
  const { fetcher } = fakeFetcher({});
  return {
    store,
    fetcher,
    adapters: [],
    lateAdapters: [],
    gemini: null,
    quota: null,
    reader: null,
    search: null,
    now: () => new Date('2026-12-22T03:00:00Z'),
  };
}

function makeJob(overrides: Partial<LookupJob>): LookupJob {
  const now = '2026-12-22T03:00:00Z';
  return {
    id: overrides.id ?? `job-${Math.random().toString(36).slice(2)}`,
    kind: 'lineup',
    editionKey: 'test-2026',
    input: { eventName: 'Test Fest', year: 2026 },
    status: 'confirmed',
    stage: 'done',
    attempts: 1,
    pendingExtraction: [],
    discoveryDone: true,
    facts: {},
    log: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test('listCanonicalJobs returns only non-dismissed canonical lineup jobs', async () => {
  const d = await deps();
  await d.store.createJob(makeJob({ id: 'keep-review', status: 'needs_review' }));
  await d.store.createJob(makeJob({ id: 'keep-failed', status: 'failed' }));
  await d.store.createJob(makeJob({ id: 'drop-dismissed', status: 'dismissed' }));
  await d.store.createJob(makeJob({ id: 'drop-personal', status: 'confirmed', eventId: 'evt-1' }));
  await d.store.createJob(makeJob({ id: 'drop-artists', kind: 'resolve_artists', status: 'queued' }));
  await d.store.createJob(makeJob({ id: 'drop-portraits', kind: 'resolve_portraits', status: 'queued' }));

  const ids = (await d.store.listCanonicalJobs(50)).map((j) => j.id).sort();
  assert.deepEqual(ids, ['keep-failed', 'keep-review']);
});

test('dismissJob hides finished canonical lookups, preserves candidate and log, and rejects active/personal ones', async () => {
  const d = await deps();
  const cand = { editionKey: 'test-2026', cached: false, facts: { sources: {} }, performers: [], droppedCount: 0 };

  const confirmed = await createLookup(d, { eventName: 'Confirmed Fest', year: 2026 });
  await d.store.updateJob({ ...confirmed, status: 'confirmed', stage: 'done', candidate: cand });
  const dismissed = await dismissJob(d, confirmed.id);
  assert.equal(dismissed?.status, 'dismissed');
  assert.deepEqual(dismissed?.candidate, cand);
  assert.ok(dismissed?.log.at(-1)?.message.includes('(was: confirmed)'));
  assert.equal((await dismissJob(d, confirmed.id))?.status, 'dismissed'); // idempotent

  for (const status of ['queued', 'running', 'waiting_quota', 'needs_review'] as const) {
    const j = makeJob({ id: `active-${status}`, status });
    await d.store.createJob(j);
    await assert.rejects(() => dismissJob(d, j.id), /Only a finished lookup/);
  }

  const personal = makeJob({ id: 'personal-done', status: 'failed', eventId: 'evt-99' });
  await d.store.createJob(personal);
  await assert.rejects(() => dismissJob(d, personal.id), /Only canonical lineup lookups/);

  const resolveArtists = makeJob({ id: 'resolve-done', kind: 'resolve_artists', status: 'failed' });
  await d.store.createJob(resolveArtists);
  await assert.rejects(() => dismissJob(d, resolveArtists.id), /Only canonical lineup lookups/);

  assert.equal(await dismissJob(d, 'missing-id'), null);
});

test('dismissDoneCanonicalJobs bulk-dismisses only matching finished jobs and keeps full candidate data', async () => {
  const d = await deps();
  const cand = { editionKey: 'bulk-2026', cached: false, facts: { sources: {} }, performers: [], droppedCount: 2 };
  await d.store.createJob(makeJob({ id: 'j-confirmed', status: 'confirmed', candidate: cand }));
  await d.store.createJob(makeJob({ id: 'j-failed', status: 'failed' }));
  await d.store.createJob(makeJob({ id: 'j-nodata', status: 'no_data' }));
  await d.store.createJob(makeJob({ id: 'j-review', status: 'needs_review' }));

  const res = await dismissDoneCanonicalJobs(d, ['j-confirmed', 'j-failed', 'j-review']);
  assert.equal(res.dismissed, 2);
  assert.deepEqual(res.ids.sort(), ['j-confirmed', 'j-failed']);

  const stored = await d.store.getJob('j-confirmed');
  assert.equal(stored?.status, 'dismissed');
  assert.deepEqual(stored?.candidate, cand);

  const remaining = (await d.store.listCanonicalJobs(50)).map((j) => j.id).sort();
  assert.deepEqual(remaining, ['j-nodata', 'j-review']);
});

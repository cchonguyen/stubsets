import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HttpError, redactSecrets } from '../src/server/lineup/http.ts';
import { InputError, type PipelineDeps } from '../src/server/lineup/pipeline.ts';
import { QuotaExhaustedError } from '../src/server/lineup/quota.ts';
import { BudgetExhausted, DatabaseQuotaExceeded } from '../src/server/lineup/budget.ts';
import { MusicBrainzUnavailableError } from '../src/server/lineup/musicbrainz.ts';
import { CanonicalInputError, EditionNotFoundError } from '../src/server/lineup/canonicalIngest.ts';
import { ReaderBusyError } from '../src/server/reader/types.ts';
import type { IngestTraceRow } from '../src/server/lineup/store/types.ts';
import type { LookupJob } from '../src/server/lineup/types.ts';
import {
  handleQueueMessage,
  isTransientQueueError,
  type LookupMessage,
  type QueueMessageHandle,
} from '../src/server/worker/queueHandler.ts';

test('worker queue: retry threshold and secret redaction', () => {
  const prev = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'super-secret-key-12345';
  try {
    const secretError = new Error('Database connection failed with key: super-secret-key-12345');
    const messageText = redactSecrets(secretError.message);
    assert.ok(!messageText.includes('super-secret-key-12345'));
    assert.ok(messageText.includes('REDACTED'));
  } finally {
    if (prev === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prev;
  }

  // attempts = 1..3 should remain queued with retry, attempt 4 marks failed
  const isFinalAttempt = (attempts: number, maxRetries = 3) => attempts >= maxRetries + 1;
  assert.equal(isFinalAttempt(1), false);
  assert.equal(isFinalAttempt(2), false);
  assert.equal(isFinalAttempt(3), false);
  assert.equal(isFinalAttempt(4), true);
  assert.equal(isFinalAttempt(5), true);
});

test('isTransientQueueError classifies transient network/HTTP/DB errors vs permanent domain errors', () => {
  // Transient errors
  assert.equal(isTransientQueueError(new TypeError('fetch failed')), true);
  assert.equal(isTransientQueueError(Object.assign(new Error('reset'), { code: 'ECONNRESET' })), true);
  assert.equal(isTransientQueueError(Object.assign(new Error('timed out'), { cause: { code: 'ETIMEDOUT' } })), true);
  const abortErr = new Error('aborted');
  abortErr.name = 'AbortError';
  assert.equal(isTransientQueueError(abortErr), true);
  for (const status of [408, 429, 500, 502, 503, 504]) {
    assert.equal(isTransientQueueError(new HttpError(status, 'https://example.com')), true, `HttpError ${status}`);
  }
  assert.equal(isTransientQueueError(new MusicBrainzUnavailableError('mb 503')), true);
  assert.equal(isTransientQueueError(new ReaderBusyError('busy')), true);
  assert.equal(isTransientQueueError(Object.assign(new Error('connection terminated'), { code: '57P01' })), true);
  assert.equal(isTransientQueueError(new Error('Supabase upstream 503 service unavailable')), true);

  // Permanent errors
  assert.equal(isTransientQueueError(new InputError('bad input')), false);
  assert.equal(isTransientQueueError(new QuotaExhaustedError(new Date(), 'daily_limit')), false);
  assert.equal(isTransientQueueError(new BudgetExhausted(48, 50)), false);
  assert.equal(isTransientQueueError(new DatabaseQuotaExceeded()), false);
  assert.equal(isTransientQueueError(new CanonicalInputError('bad canon')), false);
  assert.equal(isTransientQueueError(new EditionNotFoundError('missing edition')), false);
  for (const status of [400, 401, 403, 404]) {
    assert.equal(isTransientQueueError(new HttpError(status, 'https://example.com')), false, `HttpError ${status}`);
  }
  assert.equal(isTransientQueueError(new Error('Event not found')), false);
});

function makeMessage<T extends LookupMessage>(body: T, attempts = 1) {
  let acked = 0;
  const retries: Array<{ delaySeconds?: number } | undefined> = [];
  const handle: QueueMessageHandle<T> = {
    body,
    attempts,
    ack() {
      acked += 1;
    },
    retry(opts) {
      retries.push(opts);
    },
  };
  return { handle, getAcked: () => acked, retries };
}

function makeDeps(overrides: {
  jobs?: Record<string, LookupJob>;
  traces?: IngestTraceRow[];
  withReader?: boolean;
} = {}) {
  const jobs = new Map<string, LookupJob>(Object.entries(overrides.jobs ?? {}));
  const updatedJobs: LookupJob[] = [];
  const traces = overrides.traces ?? [];
  const now = new Date('2027-01-02T00:00:00.000Z');
  const store = {
    async getJob(id: string) {
      return jobs.get(id) ?? null;
    },
    async updateJob(job: LookupJob) {
      jobs.set(job.id, job);
      updatedJobs.push(job);
      return job;
    },
    async addIngestTrace(trace: IngestTraceRow) {
      traces.push(trace);
    },
    async getSetting() {
      return null;
    },
    async setSetting() {},
  };
  const pipelineDeps = {
    store,
    fetcher: { async get() { return { status: 200, url: 'https://example.com', headers: {}, body: '' }; } },
    now: () => now,
    ...(overrides.withReader ? { reader: { async read() { return { performers: [] }; } } } : {}),
  } as unknown as PipelineDeps;
  return { pipelineDeps, updatedJobs, traces, jobs };
}

test('queue research: success enqueues rung4 reader pages (or deep search) and acks', async () => {
  const sent: LookupMessage[] = [];
  const { pipelineDeps, traces } = makeDeps({ withReader: true });
  const msg = makeMessage({ type: 'research', eventId: 'ev-1' });
  await handleQueueMessage(msg.handle, {
    pipelineDeps,
    send: async (m) => { sent.push(m); },
    braveSearchApiKey: 'brave-key',
    loadRefusals: async () => ({}),
    saveRefusals: async () => {},
    runQueuedResearch: async () => ({ id: 'ev-1' } as any),
    rung4Urls: () => ['https://example.com/a', 'https://example.com/b'],
  });
  assert.equal(msg.getAcked(), 1);
  assert.equal(msg.retries.length, 0);
  assert.deepEqual(sent, [
    { type: 'research_reader', eventId: 'ev-1', url: 'https://example.com/a', userId: undefined, role: undefined },
    { type: 'research_reader', eventId: 'ev-1', url: 'https://example.com/b', userId: undefined, role: undefined },
  ]);
  assert.ok(traces.at(-1)?.steps.some((s) => s.name === 'rung4_queued'));

  sent.length = 0;
  const deepMsg = makeMessage({ type: 'research', eventId: 'ev-2' });
  await handleQueueMessage(deepMsg.handle, {
    pipelineDeps,
    send: async (m) => { sent.push(m); },
    braveSearchApiKey: 'brave-key',
    loadRefusals: async () => ({}),
    saveRefusals: async () => {},
    runQueuedResearch: async () => ({ id: 'ev-2' } as any),
    rung4Urls: () => [],
    deepSearchWanted: () => true,
  });
  assert.equal(deepMsg.getAcked(), 1);
  assert.deepEqual(sent, [{ type: 'research_deep', eventId: 'ev-2', userId: undefined, role: undefined }]);
});

test('queue research / reader / deep: transient error retries with 60s delay; permanent error acks', async () => {
  for (const [body, retryStep, failStep] of [
    [{ type: 'research', eventId: 'ev-r' } as LookupMessage, 'research_retry', 'research_failed'],
    [{ type: 'research_reader', eventId: 'ev-rr', url: 'https://example.com' } as LookupMessage, 'reader_retry', 'reader_failed'],
    [{ type: 'research_deep', eventId: 'ev-rd' } as LookupMessage, 'deep_retry', 'deep_failed'],
  ] as const) {
    // Transient failure -> retry({ delaySeconds: 60 })
    const tState = makeDeps({ withReader: true });
    const tMsg = makeMessage(body);
    await handleQueueMessage(tMsg.handle, {
      pipelineDeps: tState.pipelineDeps,
      braveSearchApiKey: 'brave-key',
      loadRefusals: async () => ({}),
      saveRefusals: async () => {},
      runQueuedResearch: async () => { throw new HttpError(503, 'https://example.com'); },
      runReaderPage: async () => { throw new TypeError('fetch failed'); },
      runDeepSearch: async () => { throw new HttpError(429, 'https://example.com'); },
    });
    assert.equal(tMsg.getAcked(), 0, `${body.type} transient must not ack`);
    assert.deepEqual(tMsg.retries, [{ delaySeconds: 60 }], `${body.type} transient must retry in 60s`);
    assert.ok(tState.traces.at(-1)?.steps.some((s) => s.name === retryStep), `${body.type} trace should record ${retryStep}`);

    // Permanent failure -> ack()
    const pState = makeDeps({ withReader: true });
    const pMsg = makeMessage(body);
    await handleQueueMessage(pMsg.handle, {
      pipelineDeps: pState.pipelineDeps,
      braveSearchApiKey: 'brave-key',
      loadRefusals: async () => ({}),
      saveRefusals: async () => {},
      runQueuedResearch: async () => { throw new InputError('invalid event'); },
      runReaderPage: async () => { throw new QuotaExhaustedError(new Date(), 'daily limit'); },
      runDeepSearch: async () => { throw new HttpError(404, 'https://example.com'); },
    });
    assert.equal(pMsg.getAcked(), 1, `${body.type} permanent must ack`);
    assert.equal(pMsg.retries.length, 0, `${body.type} permanent must not retry`);
    assert.ok(pState.traces.at(-1)?.steps.some((s) => s.name === failStep), `${body.type} trace should record ${failStep}`);
  }
});

test('queue lookup: re-enqueues queued next step and handles attempt < 4 vs >= 4 failures', async () => {
  const sent: LookupMessage[] = [];
  const okState = makeDeps();
  const okMsg = makeMessage<LookupMessage>({ jobId: 'job-1', force: true });
  await handleQueueMessage(okMsg.handle, {
    pipelineDeps: okState.pipelineDeps,
    send: async (m) => { sent.push(m); },
    runJob: async () => ({ id: 'job-1', kind: 'lineup', status: 'queued', eventId: 'ev-1' } as LookupJob),
  });
  assert.equal(okMsg.getAcked(), 1);
  assert.deepEqual(sent, [{ jobId: 'job-1', force: true }]);

  // resolve_portraits re-enqueue preserves type: 'lookup'
  const sentPortraits: LookupMessage[] = [];
  const pMsg = makeMessage<LookupMessage>({ type: 'lookup', jobId: 'job-p' });
  await handleQueueMessage(pMsg.handle, {
    pipelineDeps: okState.pipelineDeps,
    send: async (m) => { sentPortraits.push(m); },
    runJob: async () => ({ id: 'job-p', kind: 'resolve_portraits', status: 'queued' } as LookupJob),
  });
  assert.deepEqual(sentPortraits, [{ type: 'lookup', jobId: 'job-p' }]);

  // Attempt 2 (< 4) -> back to queued with nextAttemptAt + retry({ delaySeconds: 60 })
  const baseJob = {
    id: 'job-err',
    kind: 'lineup',
    status: 'running',
    editionKey: 'test/2027',
    stage: 'collect',
    attempts: 1,
    input: { eventName: 'Test', year: 2027 },
    createdAt: '2027-01-02T00:00:00.000Z',
    updatedAt: '2027-01-02T00:00:00.000Z',
  } as LookupJob;
  const retryState = makeDeps({ jobs: { 'job-err': { ...baseJob } } });
  const rMsg = makeMessage({ jobId: 'job-err' }, 2);
  await handleQueueMessage(rMsg.handle, {
    pipelineDeps: retryState.pipelineDeps,
    runJob: async () => { throw new Error('boom'); },
  });
  assert.equal(rMsg.getAcked(), 0);
  assert.deepEqual(rMsg.retries, [{ delaySeconds: 60 }]);
  assert.equal(retryState.updatedJobs.at(-1)?.status, 'queued');
  assert.ok(retryState.updatedJobs.at(-1)?.nextAttemptAt);

  // Attempt 4 (>= 4) -> marked failed with redacted lastError + retry({ delaySeconds: 60 })
  const prev = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'secret-queue-key-999';
  try {
    const failState = makeDeps({ jobs: { 'job-err': { ...baseJob } } });
    const fMsg = makeMessage({ jobId: 'job-err' }, 4);
    await handleQueueMessage(fMsg.handle, {
      pipelineDeps: failState.pipelineDeps,
      runJob: async () => { throw new Error('crash secret-queue-key-999'); },
    });
    assert.equal(fMsg.getAcked(), 0);
    assert.deepEqual(fMsg.retries, [{ delaySeconds: 60 }]);
    const saved = failState.updatedJobs.at(-1);
    assert.equal(saved?.status, 'failed');
    assert.ok(saved?.lastError?.includes('REDACTED'));
    assert.ok(!saved?.lastError?.includes('secret-queue-key-999'));
  } finally {
    if (prev === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prev;
  }
});

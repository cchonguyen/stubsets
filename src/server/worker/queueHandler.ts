import { InputError, type PipelineDeps, runJob } from '../lineup/pipeline';
import { HttpError, redactSecrets } from '../lineup/http';
import { BudgetExhausted, DatabaseQuotaExceeded, makeBudget, runReserved, runWithBudget } from '../lineup/budget';
import { QuotaExhaustedError } from '../lineup/quota';
import { MusicBrainzUnavailableError } from '../lineup/musicbrainz';
import { CanonicalInputError, EditionNotFoundError } from '../lineup/canonicalIngest';
import { NotInvitedError } from '../auth/members';
import { PersonalFieldError } from '../lineup/store/types';
import { ReaderBusyError } from '../reader/types';
import { startTrace } from '../telemetry/trace';
import { defaultFinders, researchCatalogFor, runQueuedResearch } from '../events/details';
import { loadRefusals, refusalFetcher, saveRefusals } from '../events/refusedHosts';
import { rung4Urls, runReaderPage } from '../events/detailsGemini';
import { deepSearchWanted, runDeepSearch } from '../events/deepSearch';

// Node-importable queue message dispatcher for the Cloudflare Worker.
// Keeps message routing, subrequest budgets, tracing, and transient-error retry
// classification testable in standard Node without Cloudflare runtime globals.

// type is absent on messages queued before research moved to the queue: they are lookups.
export type LookupMessage =
  | { type?: 'lookup'; jobId: string; force?: boolean }
  | { type: 'research'; eventId: string; userId?: string; role?: 'owner' | 'member' }
  // Rung 4: the reader reads ONE page for the event, after rung 1 to 3 research.
  | { type: 'research_reader'; eventId: string; url: string; userId?: string; role?: 'owner' | 'member' }
  // Deep search (Stage 4b): up to 2 more web searches and 2 reader pages, once per event, after research found nothing usable.
  | { type: 'research_deep'; eventId: string; userId?: string; role?: 'owner' | 'member' };

export interface QueueMessageHandle<T = LookupMessage> {
  body: T;
  attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface QueueHandlerDeps {
  pipelineDeps: PipelineDeps;
  send?: (message: LookupMessage) => Promise<void> | void;
  braveSearchApiKey?: string;
  // Injectable hooks for deterministic unit testing in Node.
  runJob?: typeof runJob;
  runQueuedResearch?: typeof runQueuedResearch;
  runReaderPage?: typeof runReaderPage;
  runDeepSearch?: typeof runDeepSearch;
  rung4Urls?: typeof rung4Urls;
  deepSearchWanted?: typeof deepSearchWanted;
  loadRefusals?: typeof loadRefusals;
  saveRefusals?: typeof saveRefusals;
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

const TRANSIENT_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  // Transient Postgres / Supabase errors (serialization, deadlock, shutdown, connection loss)
  '57P01',
  '57P02',
  '57P03',
  '08000',
  '08003',
  '08006',
  '40001',
  '40P01',
]);

const TRANSIENT_MESSAGE_PATTERN =
  /\b(fetch failed|network ?error|socket hang up|econnreset|etimedout|econnrefused|eai_again|timed? ?out|timeout|connection (?:terminated|reset|lost|closed|refused)|too many connections|rate limit(?:ed)?|temporarily unavailable|service unavailable|bad gateway|gateway timeout|overloaded|upstream connect error)\b|\b(?:http|status)\s*(?:408|429|500|502|503|504)\b/i;

function numericStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const rec = err as Record<string, unknown>;
  if (typeof rec.status === 'number' && Number.isFinite(rec.status)) return rec.status;
  if (typeof rec.statusCode === 'number' && Number.isFinite(rec.statusCode)) return rec.statusCode;
  return null;
}

function stringCode(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const rec = err as Record<string, unknown>;
  if (typeof rec.code === 'string' && rec.code.trim()) return rec.code.trim();
  const cause = rec.cause;
  if (cause && typeof cause === 'object' && typeof (cause as Record<string, unknown>).code === 'string') {
    const code = String((cause as Record<string, unknown>).code).trim();
    if (code) return code;
  }
  return null;
}

// Classifies errors thrown during queue message delivery so transient network/HTTP/DB
// failures retry (honoring wrangler.jsonc max_retries + DLQ), while permanent domain,
// quota, and validation errors ack immediately without wasting retries.
export function isTransientQueueError(err: unknown): boolean {
  if (
    err instanceof InputError ||
    err instanceof QuotaExhaustedError ||
    err instanceof BudgetExhausted ||
    err instanceof DatabaseQuotaExceeded ||
    err instanceof CanonicalInputError ||
    err instanceof EditionNotFoundError ||
    err instanceof NotInvitedError ||
    err instanceof PersonalFieldError
  ) {
    return false;
  }
  if (err instanceof HttpError) {
    return TRANSIENT_HTTP_STATUSES.has(err.status);
  }
  const status = numericStatus(err);
  if (status !== null) {
    if (TRANSIENT_HTTP_STATUSES.has(status)) return true;
    if (status >= 400 && status < 500) return false;
  }
  if (err instanceof MusicBrainzUnavailableError || err instanceof ReaderBusyError) {
    return true;
  }
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return true;
  }
  const code = stringCode(err);
  if (code && TRANSIENT_ERROR_CODES.has(code)) {
    return true;
  }
  const text = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const causeText =
    err && typeof err === 'object' && (err as { cause?: unknown }).cause instanceof Error
      ? ((err as { cause: Error }).cause.message ?? '')
      : '';
  if (TRANSIENT_MESSAGE_PATTERN.test(text) || TRANSIENT_MESSAGE_PATTERN.test(causeText)) {
    return true;
  }
  return false;
}

export async function handleQueueMessage(
  message: QueueMessageHandle,
  deps: QueueHandlerDeps,
): Promise<void> {
  const { pipelineDeps } = deps;
  const loadRefusalsFn = deps.loadRefusals ?? loadRefusals;
  const saveRefusalsFn = deps.saveRefusals ?? saveRefusals;

  if (message.body.type === 'research') {
    const { eventId, userId, role } = message.body;
    // One research message: at most 27 subrequests (13 + catalog rungs 1 and 2; 1 over the plan's 26; details.ts, runQueuedResearch), in its own budget.
    const budget = makeBudget();
    await runWithBudget(budget, async () => {
      const trace = startTrace('research', { eventId });
      let shouldRetry = false;
      try {
        const store = userId && pipelineDeps.store.forUser ? pipelineDeps.store.forUser({ userId, role: role ?? 'member' }) : pipelineDeps.store;
        // A host that refused in the last 30 days is skipped; a new refusal is saved for later runs.
        const nowQ = pipelineDeps.now();
        const refusedBefore = await loadRefusalsFn(pipelineDeps.store, nowQ);
        const refusals = { ...refusedBefore };
        const done = await (deps.runQueuedResearch ?? runQueuedResearch)(
          store,
          eventId,
          defaultFinders(),
          refusalFetcher(pipelineDeps.fetcher, refusals, nowQ),
          nowQ,
          researchCatalogFor(role, userId, pipelineDeps.store),
        );
        await saveRefusalsFn(pipelineDeps.store, refusedBefore, refusals, nowQ).catch(() => undefined);
        // Rung 4: only with the reader set up, a full date and a gap left; at most 2 pages, one message each (+2 sends).
        trace.step('research_done', { ran: !!done });
        if (done && pipelineDeps.reader) {
          const urls = (deps.rung4Urls ?? rung4Urls)(done);
          trace.step('rung4_queued', { pages: urls.length });
          for (const url of urls) await deps.send?.({ type: 'research_reader', eventId, url, userId, role });
          // Deep search (Stage 4b): only when rung 4 has no page to read and research left nothing usable (+1 send).
          if (!urls.length && deps.braveSearchApiKey && (deps.deepSearchWanted ?? deepSearchWanted)(done)) {
            trace.step('deep_queued');
            await deps.send?.({ type: 'research_deep', eventId, userId, role });
          }
        }
      } catch (err) {
        shouldRetry = isTransientQueueError(err);
        trace.step(shouldRetry ? 'research_retry' : 'research_failed');
        // On permanent failure the event stays as typed and 'pending'; "Look again" can run it.
        console.error(`Queue research ${eventId} failed:`, redactSecrets(err instanceof Error ? err.message : String(err)));
      }
      trace.subrequests(budget.used);
      await trace.finish(pipelineDeps.store).catch(() => undefined); // +1 subrequest (one trace row per message)
      if (shouldRetry) message.retry({ delaySeconds: 60 });
      else message.ack();
    });
    return;
  }

  if (message.body.type === 'research_reader') {
    const { eventId, url, userId, role } = message.body;
    // One page per message. Worst case: getEvent 1 + page fetch 1 + one guarded model call (guard and ledger
    // store calls, ai_calls row, the model itself; about 8) + putEvent 1 = about 11 of 50.
    const budget = makeBudget();
    await runWithBudget(budget, async () => {
      const trace = startTrace('research_reader', { eventId });
      let shouldRetry = false;
      try {
        if (pipelineDeps.reader) {
          const store = userId && pipelineDeps.store.forUser ? pipelineDeps.store.forUser({ userId, role: role ?? 'member' }) : pipelineDeps.store;
          await (deps.runReaderPage ?? runReaderPage)(store, pipelineDeps.reader, eventId, url, pipelineDeps.fetcher, pipelineDeps.now(), trace);
          trace.step('reader_page_done');
        }
      } catch (err) {
        shouldRetry = isTransientQueueError(err);
        trace.step(shouldRetry ? 'reader_retry' : 'reader_failed');
        console.error(`Queue reader ${eventId} failed:`, redactSecrets(err instanceof Error ? err.message : String(err)));
      }
      trace.subrequests(budget.used);
      await trace.finish(pipelineDeps.store).catch(() => undefined); // +1 subrequest (one trace row per message)
      if (shouldRetry) message.retry({ delaySeconds: 60 });
      else message.ack();
    });
    return;
  }

  if (message.body.type === 'research_deep') {
    const { eventId, userId, role } = message.body;
    // One deep search per message, in its own budget: about 30 subrequests worst case (deepSearch.ts) + refusals
    // load and save 2 + trace 1.
    const budget = makeBudget();
    await runWithBudget(budget, async () => {
      // Traced as 'research_reader' (the reader after research): the ingest_traces trigger list is fixed by migration 0043.
      const trace = startTrace('research_reader', { eventId });
      let shouldRetry = false;
      try {
        if (pipelineDeps.reader && deps.braveSearchApiKey) {
          const store = userId && pipelineDeps.store.forUser ? pipelineDeps.store.forUser({ userId, role: role ?? 'member' }) : pipelineDeps.store;
          const nowQ = pipelineDeps.now();
          const refusedBefore = await loadRefusalsFn(pipelineDeps.store, nowQ);
          const refusals = { ...refusedBefore };
          const outcome = await (deps.runDeepSearch ?? runDeepSearch)(
            {
              store,
              settings: pipelineDeps.store,
              reader: pipelineDeps.reader,
              fetcher: refusalFetcher(pipelineDeps.fetcher, refusals, nowQ),
              braveKey: deps.braveSearchApiKey,
              now: nowQ,
              trace,
            },
            eventId,
          );
          await saveRefusalsFn(pipelineDeps.store, refusedBefore, refusals, nowQ).catch(() => undefined);
          trace.step('deep_done', { outcome });
        }
      } catch (err) {
        shouldRetry = isTransientQueueError(err);
        trace.step(shouldRetry ? 'deep_retry' : 'deep_failed');
        console.error(`Queue deep search ${eventId} failed:`, redactSecrets(err instanceof Error ? err.message : String(err)));
      }
      trace.subrequests(budget.used);
      await trace.finish(pipelineDeps.store).catch(() => undefined); // +1 subrequest (one trace row per message)
      if (shouldRetry) message.retry({ delaySeconds: 60 });
      else message.ack();
    });
    return;
  }

  const { jobId, force } = message.body;
  // Each message has its own subrequest budget (src/server/lineup/budget.ts).
  const budget = makeBudget();
  await runWithBudget(budget, async () => {
    try {
      // One stage (or one page) per message: a whole lookup in one
      // invocation went past the 50-subrequest limit and was left "running".
      const job = await (deps.runJob ?? runJob)(pipelineDeps, jobId, { force, oneStep: true });
      if (job?.status === 'queued' && !job.nextAttemptAt) {
        if (job.kind === 'resolve_portraits') {
          await deps.send?.({ type: 'lookup', jobId });
        } else {
          await deps.send?.({ jobId, force });
        }
      }
      const trace = startTrace('lookup', { jobId, eventId: job?.eventId });
      trace.step('lookup_step', { status: job?.status ?? 'missing' });
      trace.subrequests(budget.used);
      await trace.finish(pipelineDeps.store); // +1 subrequest (one trace row per message)
      message.ack();
    } catch (err) {
      const messageText = redactSecrets(err instanceof Error ? err.message : String(err));
      console.error(`Queue job ${jobId} unhandled failure (attempt ${message.attempts}):`, messageText);
      try {
        // The error path runs inside the budget's reserve, so the job's state can still be saved.
        const current = await runReserved(() => pipelineDeps.store.getJob(jobId));
        if (current && current.status === 'running') {
          // attempts starts at 1; with max_retries = 3, attempt >= 4 is the final delivery attempt
          if (message.attempts >= 4) {
            await runReserved(() =>
              pipelineDeps.store.updateJob({
                ...current,
                status: 'failed',
                lastError: `Queue delivery failed after ${message.attempts} attempts: ${messageText}`,
                updatedAt: pipelineDeps.now().toISOString(),
              }),
            );
          } else {
            await runReserved(() =>
              pipelineDeps.store.updateJob({
                ...current,
                status: 'queued',
                nextAttemptAt: new Date(pipelineDeps.now().getTime() + 60_000).toISOString(),
                updatedAt: pipelineDeps.now().toISOString(),
              }),
            );
          }
        }
      } catch (storeErr) {
        console.error(`Failed to update job ${jobId} state after queue error:`, storeErr);
      }
      // Retry with backoff. Once max_retries (3) is exceeded, Cloudflare Queues automatically
      // routes the message to the configured dead-letter queue (concert-tracker-lookups-dlq).
      message.retry({ delaySeconds: 60 });
    }
  });
}

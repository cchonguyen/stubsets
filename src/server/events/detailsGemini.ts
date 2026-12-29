import type { EditionWeekend, Fetcher } from '../lineup/types';
import { QuotaExhaustedError } from '../lineup/quota';
import { BudgetExhausted, currentBudget } from '../lineup/budget';
import { candidateId, commitBackgroundEventUpdate } from './backgroundCommit';
import { HttpError } from '../lineup/http';
import type { GuardedReader } from '../reader/guardedReader';
import { domainOf, htmlToText, isVerbatim, normalizeName } from '../lineup/text';
import { braveWebSearch, isEventDomain, matchesEventRelevance } from '../lineup/search';
import { findDates } from './parse';
import { CODES, splitCity } from './regions';
import { applyCandidate, braveFinder, createEmptyDeepStats, DetailQuery, DetailReader, getQueryStats, mergeCandidates, searchWindow, webQuery } from './details';
import { DetailCandidate, EventField, EventTypeHint, LoggedEvent } from './types';

const ALLOWED_EVENT_TYPE_HINTS = new Set<EventTypeHint>([
  'afterparty',
  'pre_party',
  'festival',
  'multi_stage',
  'residency',
  'club_night',
]);

// "Deep search with AI": stage 1 research that you asked to spend Gemini
// calls on. Gemini reads whole pages the search found, where a result's two
// lines rarely give the place. It is still only a reader:
// - every value must be written on the page, inside a quote that is on the page;
// - the date is read in code from the quote (findDates), never taken from Gemini;
// - a page counts only when it names the event (and its year, when known).
// Results are candidates like any other: they never overwrite what you typed.
// Out of quota, it stops and says so; what other sources found still shows.

export const MAX_GEMINI_PAGES = 3;
export const MAX_GEMINI_FETCHES = 4;

const MIN_FETCH_BUDGET = 5;
const MIN_GEMINI_BUDGET = 7;
const BUDGET_STOP_NOTE = 'gemini: stopped early to stay within request budget.';

function budgetRemaining(): number {
  const b = currentBudget();
  return b ? b.limit - b.reserve - (b.hold ?? 0) - b.used : Number.POSITIVE_INFINITY;
}

function geminiErrorStatus(err: unknown): number | null {
  if (err instanceof HttpError) return err.status;
  const e = err as { status?: unknown; code?: unknown; message?: unknown } | null;
  if (typeof e?.status === 'number' && e.status >= 400 && e.status <= 599) return e.status;
  if (typeof e?.code === 'number' && e.code >= 400 && e.code <= 599) return e.code;
  const msg = typeof e?.message === 'string' ? e.message : '';
  const m = /"code"\s*:\s*(\d{3})/.exec(msg);
  if (m) {
    const code = Number(m[1]);
    if (code >= 400 && code <= 599) return code;
  }
  if (/FAILED_PRECONDITION/i.test(msg)) return 400;
  return null;
}

function geminiUnavailableNote(err: unknown): string {
  const status = geminiErrorStatus(err);
  return status ? `gemini: reader unavailable (HTTP ${status})` : 'gemini: reader unavailable';
}

const isAxs = (url: string) => /(^|\.)axs\.com$/.test(domainOf(url));

const EVENT_DIRECTORIES = new Set([
  'dice.fm',
  'eventbrite.com',
  'shotgun.live',
  'songkick.com',
  'bandsintown.com',
  'edmtrain.com',
  'shazam.com',
  'jambase.com',
]);

const RESELLER_DOMAINS = new Set([
  'eventticketscenter.com',
  'vividseats.com',
  'stubhub.com',
  'seatgeek.com',
  'viagogo.com',
]);

const JS_BOT_SHELL_RE = /\b(enable javascript|javascript is required|checking your browser|captcha|verify you are human|access denied|cookies must be enabled)\b/i;

function matchesDomainSet(host: string, domains: Set<string>): boolean {
  const h = host.toLowerCase().replace(/^www\./, '');
  if (domains.has(h)) return true;
  for (const d of domains) {
    if (h.endsWith(`.${d}`)) return true;
  }
  return false;
}

export function scoreBraveResult(r: { url: string; title: string; description: string }, q: DetailQuery): number {
  let score = 0;
  const text = `${r.title} ${r.description}`;
  if (q.isAfterparty && /\b(after\s*party|afterparty)\b/i.test(text)) score += 3;
  if (findDates(text).length > 0) score += 2;
  const host = domainOf(r.url);
  if (isEventDomain(r.url, q.name) || matchesDomainSet(host, EVENT_DIRECTORIES)) score += 2;
  if (matchesDomainSet(host, RESELLER_DOMAINS)) score -= 4;
  return score;
}

export function isShellOrEmptyPage(text: string): boolean {
  const t = text.trim();
  if (t.length < 150 && findDates(t).length === 0) return true;
  if (t.length < 1500 && JS_BOT_SHELL_RE.test(t) && findDates(t).length === 0) return true;
  return false;
}

export function namesEvent(text: string, q: DetailQuery): boolean {
  const page = ` ${normalizeName(text)} `;
  const yearOk =
    !q.year ||
    page.includes(String(q.year)) ||
    Boolean(q.dateWindow && page.includes(q.dateWindow.from.slice(0, 4)));
  return matchesEventRelevance(page, q.name, { artistName: q.artistName }) && yearOk;
}

function hasExtractedDateOrPlace(got: {
  dateQuote?: string;
  weekendQuotes?: string[];
  venue?: string;
  city?: string;
  region?: string | null;
  country?: string;
  placeQuote?: string;
}): boolean {
  return Boolean(
    got.dateQuote?.trim() ||
      (Array.isArray(got.weekendQuotes) && got.weekendQuotes.some((w) => typeof w === 'string' && w.trim().length > 0)) ||
      got.placeQuote?.trim() ||
      got.venue?.trim() ||
      got.city?.trim() ||
      got.region?.trim() ||
      got.country?.trim(),
  );
}

// Calls go through the guarded reader (feature details_extract, one job per
// event per day, one call per page read, at most MAX_GEMINI_PAGES a press).
// When full fetched pages yield 0 candidates, already-fetched Brave snippets
// are read once as a strictly chooseOnly fallback (never written to source_documents).
// Guard blocks and quota errors stop the press the same way: no fallback.
export function geminiReader(
  reader: GuardedReader,
  eventId: string,
  now: () => Date,
  opts?: { onInferences?: (list: ReaderInference[]) => void },
): DetailReader {
  const jobKey = () => `details:${eventId}:${now().toISOString().slice(0, 10)}`;
  return {
    async read(q, urls, fetcher: Fetcher, notes) {
      const stats = getQueryStats(q);
      const deepStats = stats ? (stats.deep ??= createEmptyDeepStats()) : undefined;
      let pages = urls;
      // Keep Brave result titles & descriptions even for AXS URLs (which we never fetch/scrape),
      // so snippet-only fallback can still read Brave's already-returned previews.
      const braveSnippets: Array<{ url: string; title: string; description: string }> = [];
      if (braveFinder.enabled()) {
        try {
          const reply = await braveWebSearch(fetcher, webQuery(q), process.env.BRAVE_SEARCH_API_KEY!, 'stage1_gemini');
          if (reply.limited) {
            if (deepStats) deepStats.quotaOrBudgetStopped = true;
            notes.push('gemini: web search failed: Brave Search limit reached; look again later.');
          } else {
            if (deepStats) deepStats.braveResultCount = reply.results.length;
            const matched: Array<{ url: string; score: number; idx: number }> = [];
            const other: string[] = [];
            for (let idx = 0; idx < reply.results.length; idx += 1) {
              const r = reply.results[idx];
              if (!r.url) continue;
              const title = r.title ?? '';
              const description = r.description ?? '';
              if (title.trim() || description.trim()) {
                braveSnippets.push({ url: r.url, title, description });
              }
              const norm = ` ${normalizeName(`${title}. ${description}`)} `;
              if (matchesEventRelevance(norm, q.name, { artistName: q.artistName })) {
                matched.push({ url: r.url, score: scoreBraveResult({ url: r.url, title, description }, q), idx });
              } else {
                other.push(r.url);
              }
            }
            matched.sort((a, b) => b.score - a.score || a.idx - b.idx);
            if (deepStats) {
              deepStats.snippetsWithDateCount = braveSnippets.filter(
                (s) => findDates(`${s.title} ${s.description}`).length > 0,
              ).length;
            }
            pages = [...new Set([...urls, ...matched.map((m) => m.url), ...other])];
          }
        } catch (err) {
          if (err instanceof BudgetExhausted) {
            if (deepStats) deepStats.quotaOrBudgetStopped = true;
            notes.push(BUDGET_STOP_NOTE);
            return [];
          }
          notes.push(`gemini: web search failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const skipSet = new Set(q.skipUrls ?? []);
      const nonAxsPages = pages.filter((u) => !isAxs(u));
      const skippedTriedCount = nonAxsPages.filter((u) => skipSet.has(u)).length;
      pages = nonAxsPages.filter((u) => !skipSet.has(u)); // AXS is never scraped; skip already-tried URLs
      if (deepStats) {
        deepStats.urlsSkippedTriedCount = skippedTriedCount;
        deepStats.urlsMatched = pages.length;
      }
      if (!pages.length && !braveSnippets.length) {
        notes.push(
          braveFinder.enabled()
            ? 'gemini: no web page to read (web search returned no pages for this event).'
            : 'gemini: no web page to read (web search is not configured; set BRAVE_SEARCH_API_KEY).',
        );
        return [];
      }
      const out: DetailCandidate[] = [];
      let read = 0;
      let fetched = 0;
      let stoppedOnQuota = false;
      let stoppedOnBudget = false;
      let stoppedOnError = false;
      for (const url of pages) {
        if (read >= MAX_GEMINI_PAGES || fetched >= MAX_GEMINI_FETCHES) break;
        if (budgetRemaining() < MIN_FETCH_BUDGET) {
          stoppedOnBudget = true;
          if (deepStats) deepStats.quotaOrBudgetStopped = true;
          notes.push(BUDGET_STOP_NOTE);
          break;
        }
        fetched += 1;
        if (deepStats) deepStats.pagesAttempted += 1;
        let text: string;
        try {
          const res = await fetcher.get(url, { headers: { Accept: 'text/html' }, timeoutMs: 15000 });
          if (res.status !== 200) {
            if (deepStats) {
              if (res.status === 403 || res.status === 429) deepStats.fetchBlockedCount += 1;
              else deepStats.fetchErrorCount += 1;
            }
            continue;
          }
          text = htmlToText(res.body);
        } catch (err) {
          if (err instanceof BudgetExhausted) {
            stoppedOnBudget = true;
            if (deepStats) deepStats.quotaOrBudgetStopped = true;
            notes.push(BUDGET_STOP_NOTE);
            break;
          }
          if (deepStats) deepStats.fetchErrorCount += 1;
          continue; // an unreachable page just gives nothing
        }
        if (isShellOrEmptyPage(text)) {
          if (deepStats) deepStats.pagesShellOrEmptyCount += 1;
          notes.push(`gemini: skipped ${url}, page is empty or requires JavaScript/verification.`);
          continue;
        }
        if (!namesEvent(text, q)) {
          if (deepStats) deepStats.pagesFailedNamesEvent += 1;
          if (stats) {
            stats.droppedCount += 1;
            if (stats.droppedSamples.length < 2) {
              stats.droppedSamples.push(`${domainOf(url)} | ${text.slice(0, 40)}`.trim().slice(0, 60));
            }
          }
          continue;
        }
        if (budgetRemaining() < MIN_GEMINI_BUDGET) {
          stoppedOnBudget = true;
          if (deepStats) deepStats.quotaOrBudgetStopped = true;
          notes.push(BUDGET_STOP_NOTE);
          break;
        }
        read += 1;
        let got;
        try {
          const res = await reader.extractEventDetails(
            { text, eventName: q.name, year: q.year },
            { feature: 'details_extract', jobKey: jobKey(), eventId },
          );
          if (!res.ok) {
            if (res.reason === 'input_too_large') {
              if (deepStats) deepStats.pagesTooLargeCount += 1;
            } else if ((res.reason as string) === 'job_cap') {
              if (deepStats) deepStats.quotaOrBudgetStopped = true;
            } else if (deepStats) {
              deepStats.readerCallsAttempted += 1;
            }
            notes.push(`gemini: skipped ${url}, ${res.reason === 'input_too_large' ? 'the page is too large to read' : 'the reader gave an unusable answer'}.`);
            continue;
          }
          if (deepStats) deepStats.readerCallsAttempted += 1;
          got = res.value;
        } catch (err) {
          if (err instanceof BudgetExhausted) {
            stoppedOnBudget = true;
            if (deepStats) deepStats.quotaOrBudgetStopped = true;
            notes.push(BUDGET_STOP_NOTE);
            break;
          }
          if (err instanceof QuotaExhaustedError) {
            notes.push(`gemini: stopped, ${err.reason}`);
            stoppedOnQuota = true;
            if (deepStats) deepStats.quotaOrBudgetStopped = true;
            break;
          }
          notes.push(geminiUnavailableNote(err));
          stoppedOnError = true;
          if (deepStats) deepStats.quotaOrBudgetStopped = true;
          break;
        }
        const c = checkedCandidate(q, url, text, got);
        if (!c && deepStats && hasExtractedDateOrPlace(got)) {
          deepStats.verbatimRejectedCount += 1;
        }
        notes.push(`gemini: read ${url}${c ? `: ${c.sources[0].fields.join(', ')}` : ', nothing found on the page'}.`);
        if (c) {
          // Corroborate startDate against already-fetched Brave snippets (zero extra Brave queries)
          // so single-pass convergence still works when braveFinder is deferred to Deep search.
          if (c.startDate && braveSnippets.length > 0) {
            const corrSnippet = braveSnippets.find((s) => s.url !== url && findDates(`${s.title} ${s.description}`).some((d) => d.startDate === c.startDate));
            if (corrSnippet) {
              const hit = findDates(`${corrSnippet.title} ${corrSnippet.description}`).find((d) => d.startDate === c.startDate);
              if (hit) {
                c.sources.push({ sourceType: 'discovered', sourceUrl: corrSnippet.url, fields: ['startDate'], quote: hit.quote });
              }
            }
          }
          out.push(c);
          if (deepStats) deepStats.fetchedCandidateCount += 1;
        }
        const inferred = checkedInferences(url, text, got, c);
        if (inferred.length) {
          opts?.onInferences?.(inferred);
          notes.push(`gemini: inferred ${inferred.map((i) => i.field).join(', ')} from ${url}.`);
        }
      }
      if (!read && pages.length) notes.push('gemini: none of the pages found named this event, so nothing was sent to the AI.');

      // Brave snippet fallback (zero extra Brave queries, never stored in source_documents).
      // Only spend a reader call when at least one snippet actually contains a parseable date.
      if (out.length === 0 && !stoppedOnQuota && !stoppedOnBudget && !stoppedOnError && braveSnippets.length > 0) {
        const snippetDoc = braveSnippets
          .map((s) => `${s.title}\n${s.description}`.trim())
          .filter(Boolean)
          .join('\n\n');
        if (snippetDoc && findDates(snippetDoc).length > 0) {
          if (budgetRemaining() < MIN_GEMINI_BUDGET) {
            stoppedOnBudget = true;
            if (deepStats) deepStats.quotaOrBudgetStopped = true;
            notes.push(BUDGET_STOP_NOTE);
          } else {
            try {
              if (deepStats) deepStats.snippetGeminiCalled = true;
              const res = await reader.extractEventDetails(
                { text: snippetDoc, eventName: q.name, year: q.year },
                { feature: 'details_extract', jobKey: jobKey(), eventId },
              );
              if (res.ok) {
                if (deepStats) deepStats.readerCallsAttempted += 1;
                const dateQuoteNorm = res.value.dateQuote ? normalizeName(res.value.dateQuote) : '';
                const matchedSnippet =
                  (dateQuoteNorm &&
                    braveSnippets.find((s) => normalizeName(`${s.title} ${s.description}`).includes(dateQuoteNorm))) ||
                  braveSnippets[0];
                const c = checkedCandidate(q, matchedSnippet.url, snippetDoc, res.value);
                if (c) {
                  out.push({ ...c, chooseOnly: true, origin: 'snippet' });
                  if (deepStats) deepStats.snippetCandidateCount = 1;
                  notes.push(`gemini: read search previews: ${c.sources[0].fields.join(', ')}.`);
                } else {
                  if (deepStats && hasExtractedDateOrPlace(res.value)) deepStats.verbatimRejectedCount += 1;
                  notes.push('gemini: read search previews, nothing verified in snippet text.');
                }
              } else if (res.reason === 'input_too_large') {
                if (deepStats) deepStats.pagesTooLargeCount += 1;
              } else if ((res.reason as string) === 'job_cap') {
                if (deepStats) deepStats.quotaOrBudgetStopped = true;
              } else if (deepStats) {
                deepStats.readerCallsAttempted += 1;
              }
            } catch (err) {
              if (err instanceof BudgetExhausted) {
                stoppedOnBudget = true;
                if (deepStats) deepStats.quotaOrBudgetStopped = true;
                notes.push(BUDGET_STOP_NOTE);
              } else if (err instanceof QuotaExhaustedError) {
                if (deepStats) deepStats.quotaOrBudgetStopped = true;
                notes.push(`gemini: stopped, ${err.reason}`);
              } else {
                notes.push(geminiUnavailableNote(err));
                stoppedOnError = true;
                if (deepStats) deepStats.quotaOrBudgetStopped = true;
              }
            }
          }
        }
      }
      return out;
    },
  };
}

// Rung 4: the reader without a button press, after the save, in its own queue message per page.
// - Runs only when the event has a full date and venue or city is still empty (rung4Wanted).
// - At most RUNG4_MAX_PAGES pages (rung4Urls), taken from the pages rung 3 already found; no new search here.
// - One message reads one page: it must be under RUNG4_MAX_CHARS characters, else it is skipped (never cut up).
// - A candidate fills only empty fields, and only when its date is the full date you gave (covers).
// - A guard block or quota error parks the work: a note, nothing else. No retry, no other model, no heuristics.
export const RUNG4_MAX_PAGES = 2;
export const RUNG4_MAX_CHARS = 30000;

const dayCovered = (c: DetailCandidate, date: string) =>
  c.startDate === date || Boolean(c.startDate && c.endDate && c.startDate <= date && date <= c.endDate);

export function rung4Wanted(event: LoggedEvent): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(event.startDate ?? '') && (!event.venue || !event.city);
}

// The pages (at most RUNG4_MAX_PAGES) whose date already matched the full date you gave.
export function rung4Urls(event: LoggedEvent): string[] {
  if (!rung4Wanted(event)) return [];
  const urls = event.details.candidates
    .filter((c) => dayCovered(c, event.startDate!))
    .flatMap((c) => c.sources.filter((s) => s.sourceType === 'discovered' && s.sourceUrl).map((s) => s.sourceUrl!))
    .filter((u) => !isAxs(u));
  return [...new Set(urls)].slice(0, RUNG4_MAX_PAGES);
}

export type Rung4Outcome = 'skipped' | 'applied' | 'nothing' | 'parked';

// One rung 4 message: reads one page for one event. Never throws for quota or guard stops.
export async function runReaderPage(
  store: { getEvent(id: string): Promise<LoggedEvent | null>; putEvent(event: LoggedEvent): Promise<void> },
  reader: GuardedReader,
  eventId: string,
  url: string,
  fetcher: Fetcher,
  now: Date,
): Promise<Rung4Outcome> {
  const event = await store.getEvent(eventId);
  if (!event || !rung4Wanted(event) || isAxs(url)) return 'skipped';
  const notes: string[] = [];
  let outcome: Rung4Outcome = 'nothing';
  const year = event.year ?? Number(event.startDate!.slice(0, 4));
  const q: DetailQuery = { name: event.name, year, startDate: event.startDate, endDate: event.endDate };
  let candidate: DetailCandidate | null = null;
  let text: string | null = null;
  try {
    const res = await fetcher.get(url, { headers: { Accept: 'text/html' }, timeoutMs: 15000 });
    if (res.status === 200) text = htmlToText(res.body);
  } catch {
    // An unreachable page gives nothing.
  }
  if (text === null) notes.push(`gemini (auto): could not fetch ${url}.`);
  else if (text.length >= RUNG4_MAX_CHARS) notes.push(`gemini (auto): skipped ${url}, the page is 30,000 characters or more.`);
  else if (!namesEvent(text, q)) notes.push(`gemini (auto): ${url} does not name this event, so nothing was sent to the AI.`);
  else {
    try {
      const res = await reader.extractEventDetails(
        { text, eventName: event.name, year },
        { feature: 'details_extract', jobKey: `details:${eventId}:${now.toISOString().slice(0, 10)}`, eventId },
      );
      if (!res.ok) {
        outcome = 'parked';
        notes.push(`gemini (auto): stopped, ${res.reason === 'invalid_json' ? 'the reader gave an unusable answer' : (res.reason ?? 'blocked')}.`);
      } else {
        const c = checkedCandidate(q, url, text, res.value ?? {});
        if (c && dayCovered(c, event.startDate!)) candidate = c;
        notes.push(`gemini (auto): read ${url}${candidate ? `: ${candidate.sources[0].fields.join(', ')}` : ', no place for your date on the page'}.`);
      }
    } catch (err) {
      if (!(err instanceof QuotaExhaustedError)) throw err;
      outcome = 'parked';
      notes.push(`gemini (auto): stopped, ${err.reason}`);
    }
  }
  // Re-read and commit via the shared background commit primitive.
  // Never bumps details.checkedAt on partial fills so queued Page 1 cannot self-abort queued Page 2.
  const commit = await commitBackgroundEventUpdate(store, eventId, {
    stillWanted: (latest) =>
      rung4Wanted(latest) &&
      latest.details.checkedAt === event.details.checkedAt &&
      latest.details.status === event.details.status,
    buildNext: (latest) => {
      let next: LoggedEvent = latest;
      if (candidate && dayCovered(candidate, latest.startDate!)) {
        next = applyCandidate(latest, candidate, false, ['venue', 'city', 'country']);
        next.details = { ...latest.details, candidates: mergeCandidates([...latest.details.candidates, candidate]) };
        outcome = next.venue !== latest.venue || next.city !== latest.city || next.country !== latest.country ? 'applied' : 'nothing';
      }
      return {
        ...next,
        details: { ...next.details, notes: [...(next.details.notes ?? []), ...notes] },
        updatedAt: now.toISOString(),
      };
    },
  });
  if (commit.outcome !== 'written') return 'skipped';
  return outcome;
}

const WEEKEND_INDEX_RE = /\b(?:weekend|wknd)\s*([1-9])\b|\bw([1-9])\b/i;

function verifiedWeekends(
  quotes: unknown,
  onPage: (q?: string) => boolean,
  w: { from: string; to: string },
): Array<{ weekend: number; startDate: string; endDate?: string; quote: string }> {
  if (!Array.isArray(quotes) || !quotes.length) return [];
  const rawEntries: Array<{ explicit?: number; startDate: string; endDate?: string; quote: string }> = [];
  const seenDates = new Set<string>();
  for (const item of quotes) {
    if (!onPage(item)) continue;
    const trimmed = (item as string).trim();
    const date = findDates(trimmed).find((d) => d.startDate >= w.from && d.startDate <= w.to);
    if (!date || seenDates.has(date.startDate)) continue;
    seenDates.add(date.startDate);
    const wm = trimmed.match(WEEKEND_INDEX_RE);
    const explicit = wm ? Number(wm[1] ?? wm[2]) : undefined;
    rawEntries.push({ explicit, startDate: date.startDate, endDate: date.endDate, quote: trimmed });
  }
  if (rawEntries.length < 2) return [];
  rawEntries.sort((a, b) => a.startDate.localeCompare(b.startDate));

  const usedWeekends = new Set<number>();
  const assigned: Array<{ weekend: number; startDate: string; endDate?: string; quote: string }> = [];
  const implicit: typeof rawEntries = [];
  for (const entry of rawEntries) {
    if (entry.explicit !== undefined) {
      if (usedWeekends.has(entry.explicit)) continue;
      usedWeekends.add(entry.explicit);
      assigned.push({ weekend: entry.explicit, startDate: entry.startDate, endDate: entry.endDate, quote: entry.quote });
    } else {
      implicit.push(entry);
    }
  }
  let nextSeq = 1;
  for (const entry of implicit) {
    while (usedWeekends.has(nextSeq)) nextSeq++;
    usedWeekends.add(nextSeq);
    assigned.push({ weekend: nextSeq, startDate: entry.startDate, endDate: entry.endDate, quote: entry.quote });
    nextSeq++;
  }
  assigned.sort((a, b) => a.weekend - b.weekend);
  return assigned;
}

// A place the reader inferred from words on a fetched page (docs/specs/inferred-values.md).
// Stored only as an inferred value on the shared edition, never as a candidate field.
export interface ReaderInference {
  field: 'venue' | 'city' | 'region' | 'country';
  value: string;
  quote: string;
  reason: string;
  url: string;
}

const INFERRED_FIELDS: readonly ReaderInference['field'][] = ['venue', 'city', 'region', 'country'];
const MAX_INFERENCES = 4;
const MAX_INFERENCE_REASON = 200;

// Keeps only the inferences the page supports. Needs a checked candidate: the page must be about this event's date.
// Exported for tests.
export function checkedInferences(
  url: string,
  pageText: string,
  got: { inferred?: unknown },
  candidate: DetailCandidate | null,
): ReaderInference[] {
  if (!candidate || !Array.isArray(got.inferred)) return [];
  const page = normalizeName(pageText);
  const out: ReaderInference[] = [];
  const seen = new Set<ReaderInference['field']>();
  for (const item of got.inferred) {
    if (out.length >= MAX_INFERENCES) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const field = INFERRED_FIELDS.find((f) => f === r.field);
    if (!field || seen.has(field)) continue; // dates and any other field are dropped
    if (candidate[field]) continue; // the page already states this field
    const value = typeof r.value === 'string' ? r.value.trim() : '';
    const reason = typeof r.reason === 'string' ? r.reason.trim() : '';
    const quote = typeof r.quote === 'string' ? r.quote.trim() : '';
    if (!value || !reason || reason.length > MAX_INFERENCE_REASON) continue;
    if (!quote || !isVerbatim(quote, quote, page)) continue;
    seen.add(field);
    out.push({ field, value, quote, reason, url });
  }
  return out;
}

// Keeps only what the page itself says. Exported for tests.
export function checkedCandidate(
  q: DetailQuery,
  url: string,
  pageText: string,
  got: {
    dateQuote?: string;
    endDate?: string;
    weekendQuotes?: string[];
    venue?: string;
    city?: string;
    region?: string | null;
    country?: string;
    placeQuote?: string;
    performers?: string[];
    eventTypeHints?: string[];
  },
): DetailCandidate | null {
  const page = normalizeName(pageText);
  const onPage = (quote?: string) => typeof quote === 'string' && Boolean(quote.trim()) && isVerbatim(quote, quote, page);
  const w = searchWindow(q);

  const weekendHits = verifiedWeekends(got.weekendQuotes, onPage, w);
  let startDate: string;
  let endDate: string | undefined;
  let weekends: EditionWeekend[] | undefined;
  const quotes: string[] = [];

  if (weekendHits.length >= 2) {
    startDate = weekendHits.reduce((min, x) => (x.startDate < min ? x.startDate : min), weekendHits[0].startDate);
    const maxEnd = weekendHits.reduce((max, x) => {
      const end = x.endDate ?? x.startDate;
      return end > max ? end : max;
    }, startDate);
    endDate = maxEnd !== startDate ? maxEnd : undefined;
    weekends = weekendHits.map((x) => ({
      weekend: x.weekend,
      startDate: x.startDate,
      ...(x.endDate && x.endDate !== x.startDate ? { endDate: x.endDate } : {}),
    }));
    quotes.push(...weekendHits.map((x) => x.quote));
  } else {
    if (!onPage(got.dateQuote)) return null;
    const date = findDates(got.dateQuote!).find((d) => d.startDate >= w.from && d.startDate <= w.to);
    if (!date) return null; // a page without the event's date can't be placed among the others
    startDate = date.startDate;
    endDate = date.endDate;
    quotes.push(date.quote);
  }

  const c: DetailCandidate = {
    id: candidateId({ startDate, sources: [{ sourceType: 'discovered', sourceUrl: url }] }),
    startDate,
    endDate,
    ...(weekends ? { weekends } : {}),
    sources: [],
  };
  const fields: EventField[] = endDate ? ['startDate', 'endDate'] : ['startDate'];
  if (onPage(got.placeQuote)) {
    for (const f of ['venue', 'city', 'region', 'country'] as const) {
      const v = typeof got[f] === 'string' ? got[f]!.trim() : '';
      if (v && isVerbatim(v, got.placeQuote!, page)) {
        if (f === 'region') {
          c.region = splitCity({ city: 'X', region: v }, true, false).region ?? v;
        } else {
          c[f] = v;
        }
        fields.push(f);
      }
    }
    // Deterministic US/CA state/province fallback: when Gemini leaves region null/empty
    // and the verbatim quote contains "<city>, <2-letter US/CA code>", extract region
    // without coercing international cities into "City, ST".
    if (!c.region && c.city) {
      const bareCity = c.city.split(',')[0].trim();
      if (bareCity) {
        const escaped = bareCity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const m = got.placeQuote!.match(new RegExp(`\\b${escaped}\\s*,\\s*([A-Z]{2})(?:\\s*[,;|)\\n]|$)`));
        if (m && CODES.has(m[1])) {
          c.region = m[1];
          fields.push('region');
        }
      }
    }
    if (fields.length > (endDate ? 2 : 1)) quotes.push(got.placeQuote!.trim());
  }
  // Accept explicit endDate only when valid YYYY-MM-DD >= startDate and grounded in the page text.
  if (!c.endDate && typeof got.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(got.endDate) && got.endDate > c.startDate!) {
    const endDatesInQuote = findDates(got.dateQuote ?? '');
    if (endDatesInQuote.some((d) => d.endDate === got.endDate || d.startDate === got.endDate)) {
      c.endDate = got.endDate;
      if (!fields.includes('endDate')) fields.push('endDate');
    }
  }
  // Validate verbatim performers (capped at 15) against the fetched page text.
  if (Array.isArray(got.performers) && got.performers.length > 0) {
    const seen = new Set<string>();
    const validPerformers: Array<{ name: string; sourceType: 'discovered'; sourceUrl: string }> = [];
    for (const raw of got.performers) {
      if (validPerformers.length >= 15) break;
      const name = typeof raw === 'string' ? raw.trim() : '';
      const norm = normalizeName(name);
      if (!name || !norm || seen.has(norm)) continue;
      if (!isVerbatim(name, name, page)) continue;
      seen.add(norm);
      validPerformers.push({ name, sourceType: 'discovered', sourceUrl: url });
    }
    if (validPerformers.length > 0) {
      c.performers = validPerformers;
    }
  }
  if (Array.isArray(got.eventTypeHints) && got.eventTypeHints.length > 0) {
    const validHints = [...new Set(got.eventTypeHints.filter((h): h is EventTypeHint => ALLOWED_EVENT_TYPE_HINTS.has(h as EventTypeHint)))];
    if (validHints.length > 0) c.eventTypeHints = validHints;
  }
  c.sources.push({ sourceType: 'discovered', sourceUrl: url, fields, quote: quotes.join(' … '), readBy: 'gemini' });
  return c;
}

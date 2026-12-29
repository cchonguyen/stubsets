import type { Fetcher } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { commitBackgroundEventUpdate } from './backgroundCommit';
import type { Trace } from '../telemetry/trace';
import { QuotaExhaustedError } from '../lineup/quota';
import { braveWebSearch } from '../lineup/search';
import { MONTH_NAMES } from '../lineup/months';
import { domainOf, htmlToText } from '../lineup/text';
import type { GuardedReader } from '../reader/guardedReader';
import { BRAVE_MONTHLY_CAP, BRAVE_SETTING, monthOf, type BraveCount } from './braveBudget';
import { leavesGap, mergeCandidates, rankCandidates, webQuery, type DetailQuery } from './details';
import { checkedCandidate, namesEvent } from './detailsGemini';
import { cityWithRegion } from './regions';
import type { DetailCandidate, LoggedEvent } from './types';

// Deep search for hard events (event fetch Stage 4b, docs/specs/event-fetch-upgrade-prd.md).
// When rungs 1 to 3 found nothing usable, code writes up to 2 more web searches from what you typed, opens the
// pages they return that name the event, and lets the reader take the date and place from them. It runs once per
// event, in its own queue message after the research message, never during the save. Rules it keeps:
// - the reader only reads pages the app fetched; it never searches, picks URLs or answers from memory;
// - at most DEEP_MAX_PAGES pages read (AGENTS.md: 2 in stage 1 without a button press), each under 30,000 characters;
// - its searches come from their own monthly allowance inside the 200 Brave cap;
// - results are candidates only, never applied, even with a full date;
// - a quota error or guard block stops it with a note: no retry, no other model.

export const DEEP_MONTHLY_ALLOWANCE = 60;
export const DEEP_BRAVE_SOURCE = 'stage1_deep';
export const DEEP_MAX_QUERIES = 2;
export const DEEP_MAX_PAGES = 2;
export const DEEP_MAX_FETCHES = 4;
export const DEEP_MAX_CHARS = 30000;
const NOTE = 'Deep search with AI:';

const isAxs = (url: string) => /(^|\.)axs\.com$/.test(domainOf(url));

export function eventYear(event: LoggedEvent): number | undefined {
  return event.year ?? (event.startDate ? Number(event.startDate.slice(0, 4)) : undefined);
}

function queryFor(event: LoggedEvent): DetailQuery {
  return {
    name: event.name,
    year: eventYear(event),
    month: event.month ?? (event.startDate ? Number(event.startDate.slice(5, 7)) : undefined),
    startDate: event.startDate,
    endDate: event.endDate,
    venue: event.venue,
    city: cityWithRegion(event.city, event.region),
  };
}

// Wanted only when the queued research found nothing usable, the event has at least a year, and deep search has
// not run on its own for this event before.
export function deepSearchWanted(event: LoggedEvent): boolean {
  const d = event.details;
  if (!d || d.deepSearchedAt || !eventYear(event)) return false;
  if (d.status !== 'none' && d.status !== 'choose') return false;
  return leavesGap(event, d.candidates ?? []);
}

// Up to 2 searches: the event with its venue (or city) and when; then the venue with its city and when.
// A search equal to the one rung 3 already sent is left out.
export function deepQueries(event: LoggedEvent): string[] {
  const q = queryFor(event);
  if (!q.year) return [];
  const when = q.month ? `${MONTH_NAMES[q.month - 1]} ${q.year}` : String(q.year);
  const bareCity = q.city?.split(',')[0].trim() || undefined;
  const venue = q.venue?.trim() || undefined;
  const out = [[`"${q.name}"`, venue ?? bareCity, when].filter(Boolean).join(' ')];
  if (venue) out.push([`"${venue}"`, bareCity, when].filter(Boolean).join(' '));
  // Same words in another order is the same search.
  const words = (s: string) => s.toLowerCase().split(/\s+/).sort().join(' ');
  const rung3 = words(webQuery(q));
  return [...new Set(out)].filter((s) => words(s) !== rung3).slice(0, DEEP_MAX_QUERIES);
}

// Searches deep search may still send this month: its own allowance, and never past the 200 cap.
export async function deepAllowanceLeft(store: Pick<LineupStore, 'getSetting'>, now: Date): Promise<number> {
  const c = await store.getSetting<BraveCount>(BRAVE_SETTING);
  const active = c && c.month === monthOf(now) ? c : undefined;
  const used = active?.used ?? 0;
  const deepUsed = active?.bySource?.[DEEP_BRAVE_SOURCE] ?? 0;
  return Math.max(0, Math.min(DEEP_MONTHLY_ALLOWANCE - deepUsed, BRAVE_MONTHLY_CAP - used));
}

export type DeepOutcome = 'skipped' | 'found' | 'nothing' | 'stopped';

export interface DeepSearchDeps {
  store: { getEvent(id: string): Promise<LoggedEvent | null>; putEvent(event: LoggedEvent): Promise<void> };
  settings: Pick<LineupStore, 'getSetting'>;
  reader: GuardedReader;
  fetcher: Fetcher; // the app's fetcher: Brave-capped (braveCapFetcher) and refused-hosts aware (refusalFetcher)
  braveKey: string;
  now: Date;
  trace?: Trace;
}

// One deep search for one event. Worst case subrequests: getEvent 1 + allowance read 1 + 2 searches (each 1 fetch
// and 2 counter calls in braveCapFetcher) 6 + 4 page fetches + 2 guarded reader calls (about 8 each) 16 + a second getEvent 1
// + putEvent 1 = 30, under the 45 a message may use.
export async function runDeepSearch(deps: DeepSearchDeps, eventId: string): Promise<DeepOutcome> {
  const { store, reader, fetcher, now } = deps;
  const event = await store.getEvent(eventId);
  if (!event || !deepSearchWanted(event)) return 'skipped';
  const notes: string[] = [];
  const found: DetailCandidate[] = [];
  let outcome: DeepOutcome = 'nothing';
  const q = queryFor(event);

  const left = await deepAllowanceLeft(deps.settings, now);
  const queries = deepQueries(event).slice(0, left);
  if (!left) notes.push(`${NOTE} this month's ${DEEP_MONTHLY_ALLOWANCE} searches are used up; not searched.`);
  else if (!queries.length) notes.push(`${NOTE} nothing new to search for.`);

  const known = new Set(event.details.candidates.flatMap((c) => c.sources.map((s) => s.sourceUrl).filter(Boolean) as string[]));
  const urls: string[] = [];
  for (const query of queries) {
    let reply;
    try {
      reply = await braveWebSearch(fetcher, query, deps.braveKey, DEEP_BRAVE_SOURCE);
    } catch (err) {
      notes.push(`${NOTE} web search failed: ${err instanceof Error ? err.message : String(err)}`);
      outcome = 'stopped';
      break;
    }
    if (reply.limited) {
      notes.push(`${NOTE} the monthly web search limit is reached; stopped.`);
      outcome = 'stopped';
      break;
    }
    for (const r of reply.results) {
      if (typeof r.url !== 'string' || isAxs(r.url) || known.has(r.url) || urls.includes(r.url)) continue;
      urls.push(r.url);
    }
  }

  let fetched = 0;
  let read = 0;
  for (const url of urls) {
    if (outcome === 'stopped' || read >= DEEP_MAX_PAGES || fetched >= DEEP_MAX_FETCHES) break;
    fetched += 1;
    let text: string;
    try {
      const res = await fetcher.get(url, { headers: { Accept: 'text/html' }, timeoutMs: 15000 });
      if (res.status !== 200) continue;
      text = htmlToText(res.body);
    } catch {
      continue; // an unreachable page gives nothing
    }
    if (text.length >= DEEP_MAX_CHARS || !namesEvent(text, q)) continue;
    read += 1;
    try {
      const res = await reader.extractEventDetails(
        { text, eventName: event.name, year: q.year },
        { feature: 'details_extract', jobKey: `details:${eventId}:${now.toISOString().slice(0, 10)}`, eventId },
      );
      if (!res.ok) {
        notes.push(`${NOTE} skipped ${url}, ${res.reason === 'input_too_large' ? 'the page is too large to read' : 'the reader gave an unusable answer'}.`);
        continue;
      }
      const c = checkedCandidate(q, url, text, res.value ?? {});
      notes.push(`${NOTE} read ${url}${c ? `: ${c.sources[0].fields.join(', ')}` : ', nothing found on the page'}.`);
      if (c) found.push(c);
    } catch (err) {
      if (!(err instanceof QuotaExhaustedError)) throw err;
      notes.push(`${NOTE} stopped, ${err.reason}`);
      outcome = 'stopped';
      break;
    }
  }
  if (queries.length && left && !read && outcome !== 'stopped') notes.push(`${NOTE} no page found named this event, so nothing was sent to the AI.`);

  const stamp = now.toISOString();
  const commit = await commitBackgroundEventUpdate(store, eventId, {
    stillWanted: (latest) =>
      deepSearchWanted(latest) &&
      latest.details.checkedAt === event.details.checkedAt &&
      latest.details.status === event.details.status,
    buildNext: (latest) => {
      const base = latest.details;
      let details = { ...base, notes: [...(base.notes ?? []), ...notes], deepSearchedAt: stamp };
      if (found.length) {
        if (outcome !== 'stopped') outcome = 'found';
        details = { ...details, status: 'choose', candidates: rankCandidates(mergeCandidates([...base.candidates, ...found]), latest.venue) };
      }
      return { ...latest, details, updatedAt: stamp };
    },
  });
  deps.trace?.step('bg_commit', { consumer: 'deep_search', outcome: commit.outcome, unlinked: commit.unlinked });
  if (commit.outcome !== 'written') return 'skipped';
  return found.length ? 'found' : outcome;
}


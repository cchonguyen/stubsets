import { Fetcher, LookupInput } from './types';
import { GeminiClient } from './gemini';
import { HttpError, parseJson } from './http';
import { QuotaExhaustedError } from './quota';
import { normalizeName } from './text';

// Web search used only when every source came back empty. It returns
// candidate URLs; the pipeline fetches each page, keeps it only if the page
// itself names the event and the year, and sends it to extraction, where every
// name must be quoted verbatim from the page. Search snippets are never used
// as evidence.

export interface LineupSearch {
  readonly id: 'brave' | 'gemini';
  // Grounded Gemini search spends the Gemini budget; other providers do not.
  readonly usesGeminiQuota: boolean;
  findLineupUrls(input: LookupInput): Promise<string[]>;
}

export function eventWords(eventName: string): string[] {
  return normalizeName(eventName.replace(/\b(19|20)\d{2}\b/g, ' ')).split(' ').filter(Boolean);
}

// Generic event-descriptor words stripped when matching informal titles against real venue listings
// (e.g. "seven lions red rocks after party" -> core words exclude "after", "party").
export const EVENT_DESCRIPTOR_STOPWORDS = new Set([
  'after',
  'party',
  'afterparty',
  'preparty',
  'pre',
  'official',
  'live',
  'tour',
  'presents',
  'show',
  'concert',
  'night',
  'day',
  'at',
  'the',
  'in',
]);

export function coreEventWords(eventName: string): string[] {
  const all = eventWords(eventName);
  const filtered = all.filter((w) => !EVENT_DESCRIPTOR_STOPWORDS.has(w));
  return filtered.length ? filtered : all;
}

// Checks that every word in `words` appears in a space-padded normalized text,
// allowing adjacent words to match either separately ("after party") or joined ("afterparty").
export function matchesEventWords(normalizedPadded: string, words: string[]): boolean {
  if (!words.length) return false;
  let i = 0;
  while (i < words.length) {
    if (normalizedPadded.includes(` ${words[i]} `)) {
      i += 1;
    } else if (i + 1 < words.length && normalizedPadded.includes(` ${words[i]}${words[i + 1]} `)) {
      i += 2;
    } else {
      return false;
    }
  }
  return true;
}

// Relaxed relevance gate for informal event titles:
// 1. Full event words (allowing adjacent compound spellings like "after party" / "afterparty"),
// 2. Core words after stripping generic event-descriptor stopwords,
// 3. Leading canonical artist match when provided (e.g. "Seven Lions at Gothic Theatre").
export function matchesEventRelevance(
  normalizedPadded: string,
  eventName: string,
  opts?: { artistName?: string },
): boolean {
  if (matchesEventWords(normalizedPadded, eventWords(eventName))) return true;
  const core = coreEventWords(eventName);
  if (core.length && matchesEventWords(normalizedPadded, core)) return true;
  if (opts?.artistName) {
    const artistWords = eventWords(opts.artistName);
    if (artistWords.length && matchesEventWords(normalizedPadded, artistWords)) return true;
  }
  return false;
}

export function searchQuery(input: LookupInput): string {
  const name = input.eventName.replace(/\b(19|20)\d{2}\b/g, ' ').replace(/\s+/g, ' ').trim();
  const where = input.city ? ` ${input.city}` : '';
  return `"${name}" ${input.year}${where} lineup`;
}

// A fetched page counts only if it names the event and the year. This keeps
// out pages about another edition or another event that a search matched.
export function pageMentionsEvent(text: string, input: LookupInput): boolean {
  const page = ` ${normalizeName(text)} `;
  return page.includes(String(input.year)) && eventWords(input.eventName).every((w) => page.includes(` ${w} `));
}

interface BraveResponse {
  web?: { results?: BraveResult[] };
}

export interface BraveResult {
  url?: string;
  title?: string;
  description?: string;
}

export type BraveReply = { limited: true; resetSeconds: number } | { limited: false; results: BraveResult[] };

// The Brave Search client, shared by Check details and Find the lineup: one web search, at most 10 results. A 429
// comes back as `limited` with the seconds until Brave's longest window resets (its "x-ratelimit-reset" header lists
// one value per window), so each stage handles its own limit. A rejected key throws HttpError with its reason.
export async function braveWebSearch(fetcher: Fetcher, query: string, apiKey: string, source?: string): Promise<BraveReply> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=10`;
  const res = await fetcher.get(url, {
    headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey },
    ...(source ? { braveSource: source } : {}),
  });
  if (res.status === 429) {
    const resets = (res.headers['x-ratelimit-reset'] ?? '').split(',').map((v) => Number(v.trim())).filter((v) => v > 0);
    return { limited: true, resetSeconds: resets.length ? Math.max(...resets) : 3600 };
  }
  if (res.status === 401 || res.status === 403) throw new HttpError(res.status, url, `Brave Search rejected the key (HTTP ${res.status}). Check BRAVE_SEARCH_API_KEY.`);
  return { limited: false, results: parseJson<BraveResponse>(res)?.web?.results ?? [] };
}

// Brave Search API (https://brave.com/search/api/). Free plan; the key goes in
// BRAVE_SEARCH_API_KEY. A 429 parks the job until the reset Brave reports.
export function braveSearch(fetcher: Fetcher, apiKey: string, now: () => Date = () => new Date()): LineupSearch {
  return {
    id: 'brave',
    usesGeminiQuota: false,
    async findLineupUrls(input) {
      const reply = await braveWebSearch(fetcher, searchQuery(input), apiKey, 'stage2_lineup');
      if (reply.limited) {
        const seconds = reply.resetSeconds;
        throw new QuotaExhaustedError(new Date(now().getTime() + (seconds + 1) * 1000), `Brave Search limit reached; retrying in ${Math.ceil(seconds / 60)} min.`);
      }
      const urls = reply.results.map((r) => r.url).filter((u): u is string => typeof u === 'string');
      return [...new Set(urls)];
    },
  };
}

export function geminiSearch(gemini: GeminiClient): LineupSearch {
  return { id: 'gemini', usesGeminiQuota: true, findLineupUrls: (input) => gemini.discoverLineupUrls(input) };
}

// A search result on the event's own domain (sunsoaked.insomniac.com for
// "Sun Soaked") is the organiser's page, so it counts as a promoter source.
export function isEventDomain(url: string, eventName: string): boolean {
  const joined = eventWords(eventName).join('');
  if (joined.length < 5) return false;
  try {
    return new URL(url).hostname.toLowerCase().replace(/[^a-z0-9.]/g, '').includes(joined);
  } catch {
    // Best-effort: malformed URL cannot match the event domain.
    return false;
  }
}

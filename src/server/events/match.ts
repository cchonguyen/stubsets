import { domainOf, normalizeName } from '../lineup/text';
import { coreEventWords, eventWords, isEventDomain, matchesEventWords } from '../lineup/search';
import { findDates } from './parse';

const EDITION_TOKENS_RE = /\b(?:weekend|wknd|day|night)\s*[1-9]\b|\bw[1-9]\b/gi;

// One-way query-token -> expanded city map, applied strictly against candidate.city.
const ONE_WAY_CITY_ABBR: Record<string, string[]> = {
  sf: ['san francisco'],
  la: ['los angeles'],
  nyc: ['new york'],
  dc: ['washington dc', 'district of columbia'],
  chi: ['chicago'],
  atl: ['atlanta'],
  vegas: ['las vegas'],
};

const TWO_LEVEL_CCTLDS = new Set([
  'co.uk',
  'org.uk',
  'com.au',
  'net.au',
  'co.nz',
  'co.jp',
  'com.br',
  'com.mx',
  'co.za',
  'com.sg',
  'co.kr',
]);

// Global event/ticketing platforms (no regional domains per ARCHITECTURE.md Invariant #8).
const GLOBAL_EVENT_PLATFORMS = new Set([
  'setlist.fm',
  'ticketmaster.com',
  'ticketmaster.ca',
  'ticketmaster.co.uk',
  'dice.fm',
  'eventbrite.com',
  'eventbrite.co.uk',
  'shotgun.live',
  'songkick.com',
  'bandsintown.com',
  'edmtrain.com',
  'shazam.com',
  'jambase.com',
  'ra.co',
]);

const RESELLER_DOMAINS = new Set([
  'eventticketscenter.com',
  'vividseats.com',
  'stubhub.com',
  'seatgeek.com',
  'viagogo.com',
]);

const isAxs = (url: string) => /(^|\.)axs\.com$/.test(domainOf(url));

function matchesDomainSet(host: string, domains: Set<string>): boolean {
  const h = host.toLowerCase().replace(/^www\./, '');
  if (domains.has(h)) return true;
  for (const d of domains) {
    if (h.endsWith(`.${d}`)) return true;
  }
  return false;
}

/**
 * Extracts the registrable root domain for deduplication, preserving compact
 * 2-level ccTLDs (e.g. `foo.co.uk` -> `foo.co.uk`, `sf.example.com` -> `example.com`).
 */
export function registrableRootDomain(url: string): string {
  const host = domainOf(url).toLowerCase().replace(/^(?:www|m)\./, '');
  if (!host) return '';
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return host;
  const lastTwo = parts.slice(-2).join('.');
  if (TWO_LEVEL_CCTLDS.has(lastTwo)) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

export interface TypedEventQuery {
  name: string;
  artistName?: string;
  isAfterparty?: boolean;
}

export interface MatchableCandidate {
  names: string[];
  venue?: string;
  city?: string;
}

/**
 * Unified Stage 1 event matcher shared by placeFromPage, eventsFromPage, and URL hydration.
 *
 * - Strips generic event stopwords and edition/weekend tokens (`w1`, `wknd`, `day 2`).
 * - Rule A: every remaining token must match across `[...names, venue, city]` (with adjacent
 *   compound-word support and one-way city abbreviation expansion strictly against `city`).
 * - Rule B: at least one core token (or `artistName` when present) must match `names`
 *   (`Event.name` or `performer`), rejecting venue-only matches for a different artist.
 * - Afterparty parity: when `isAfterparty && artistName`, matches `artistName` against `names`
 *   so an afterparty at a different venue (e.g. Gothic Theatre) is not rejected for lacking the
 *   anchor venue (e.g. Red Rocks).
 */
export function matchesTypedEvent(
  query: string | TypedEventQuery,
  candidate: MatchableCandidate,
): boolean {
  const q: TypedEventQuery = typeof query === 'string' ? { name: query } : query;
  const namesText = candidate.names.map(normalizeName).filter(Boolean).join(' ');
  if (!namesText) return false;
  const namesPad = ` ${namesText} `;
  const venuePad = candidate.venue ? ` ${normalizeName(candidate.venue)} ` : ' ';
  const cityPad = candidate.city ? ` ${normalizeName(candidate.city)} ` : ' ';
  const combinedPad = `${namesPad}${venuePad.slice(1)}${cityPad.slice(1)}`;

  // Afterparty parity with matchesEventRelevance: artist match in names is sufficient.
  if (q.isAfterparty && q.artistName) {
    const artistTokens = eventWords(q.artistName);
    if (artistTokens.length && matchesEventWords(namesPad, artistTokens)) return true;
  }

  const strippedName = q.name.replace(EDITION_TOKENS_RE, ' ').replace(/\s+/g, ' ').trim();
  const core = coreEventWords(strippedName);
  const tokens = core.length ? core : eventWords(strippedName);
  if (!tokens.length) return false;

  // Rule B: at least one core token (or artistName token) must appear in candidate.names.
  const artistTokens = q.artistName ? eventWords(q.artistName) : [];
  const hasNameAnchor =
    tokens.some((w) => namesPad.includes(` ${w} `)) ||
    (artistTokens.length > 0 && matchesEventWords(namesPad, artistTokens)) ||
    tokens.some((w, i) => i + 1 < tokens.length && namesPad.includes(` ${w}${tokens[i + 1]} `));
  if (!hasNameAnchor) return false;

  // Rule A: every token must match across combined haystack (or one-way city abbreviation strictly in cityPad).
  for (let i = 0; i < tokens.length; i += 1) {
    const w = tokens[i];
    if (combinedPad.includes(` ${w} `)) continue;
    if (i + 1 < tokens.length && combinedPad.includes(` ${w}${tokens[i + 1]} `)) {
      i += 1;
      continue;
    }
    const cityExpansions = ONE_WAY_CITY_ABBR[w];
    if (cityExpansions && cityExpansions.some((exp) => cityPad.includes(` ${exp} `))) continue;
    return false;
  }
  return true;
}

export interface DiscoveredUrlItem {
  url: string;
  title?: string;
  description?: string;
}

export interface RankUrlsOptions {
  eventName: string;
  isAfterparty?: boolean;
  skipUrls?: Iterable<string>;
  refusedHosts?: Iterable<string>;
  maxPerRootDomain?: number;
  /** When true, URLs exceeding maxPerRootDomain are demoted after distinct-domain URLs instead of dropped. */
  keepOverflow?: boolean;
}

export function scoreDiscoveredUrl(
  item: DiscoveredUrlItem,
  opts: { eventName: string; isAfterparty?: boolean },
): number {
  let score = 0;
  const text = `${item.title ?? ''} ${item.description ?? ''}`.trim();
  if (text) {
    if (opts.isAfterparty && /\b(after\s*party|afterparty)\b/i.test(text)) score += 3;
    if (findDates(text).length > 0) score += 2;
  }
  const host = domainOf(item.url);
  if (isEventDomain(item.url, opts.eventName) || matchesDomainSet(host, GLOBAL_EVENT_PLATFORMS)) score += 2;
  if (matchesDomainSet(host, RESELLER_DOMAINS)) score -= 4;
  return score;
}

export interface RankedUrlsResult {
  urls: string[];
  dedupedHosts: number;
  skippedCount: number;
}

/**
 * Shared discovered-URL ranker for addPlaces (maxPerRootDomain=1) and geminiReader (maxPerRootDomain=2).
 * Order:
 * 1. Filter out AXS, refused hosts, skipUrls, and exact duplicate URLs.
 * 2. Rank BEFORE root-domain deduplication.
 * 3. Keep at most `maxPerRootDomain` URLs per registrable root domain (2-level ccTLD aware).
 */
export function rankDiscoveredUrls(
  items: DiscoveredUrlItem[],
  opts: RankUrlsOptions,
): RankedUrlsResult {
  const skipSet = new Set(opts.skipUrls ?? []);
  const refusedSet = new Set([...(opts.refusedHosts ?? [])].map((h) => h.toLowerCase()));
  const maxPerRoot = opts.maxPerRootDomain ?? 1;

  const seenExact = new Set<string>();
  const filtered: Array<{ url: string; score: number; idx: number }> = [];
  let skippedCount = 0;

  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    const url = item.url?.trim();
    if (!url || seenExact.has(url)) continue;
    seenExact.add(url);
    if (isAxs(url)) continue;
    const host = domainOf(url).toLowerCase();
    if (refusedSet.has(host)) {
      skippedCount += 1;
      continue;
    }
    if (skipSet.has(url)) {
      skippedCount += 1;
      continue;
    }
    filtered.push({ url, score: scoreDiscoveredUrl(item, opts), idx });
  }

  // Rank BEFORE root-domain deduplication.
  filtered.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const countByRoot = new Map<string, number>();
  const urls: string[] = [];
  const overflow: string[] = [];
  let dedupedHosts = 0;

  for (const entry of filtered) {
    const root = registrableRootDomain(entry.url) || entry.url;
    const cur = countByRoot.get(root) ?? 0;
    if (cur >= maxPerRoot) {
      dedupedHosts += 1;
      if (opts.keepOverflow) overflow.push(entry.url);
      continue;
    }
    countByRoot.set(root, cur + 1);
    urls.push(entry.url);
  }

  return { urls: opts.keepOverflow ? [...urls, ...overflow] : urls, dedupedHosts, skippedCount };
}

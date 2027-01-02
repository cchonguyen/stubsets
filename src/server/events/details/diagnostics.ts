import type { Fetcher, SourceType } from '../../lineup/types';
import { DetailCandidate } from '../types';
import type { ResolutionOrigin } from '../activityLog';

export type { ResolutionOrigin };

export type LookupMissReason =
  | 'hit'
  | 'needs_deep'
  | 'discovery_empty'
  | 'fetch_blocked'
  | 'shell_filtered'
  | 'too_large'
  | 'reader_empty'
  | 'verbatim_rejected'
  | 'quota_or_budget';

export interface DetailsLookupDiagnostics {
  event: 'details_lookup';
  mode: 'structured' | 'deep';
  usedSearchAs: boolean;
  isColdLookup: boolean;
  missReason: LookupMissReason;
  subrequestsUsed?: number;
  deepRetryAttempt?: number;
  blurb: {
    artistMatched: boolean;
    artistLookupsUsed: number;
    venueMatched: boolean;
    venueIdsChecked?: number;
    seriesMatched?: boolean;
    tier0ShortCircuit?: boolean;
    isAfterparty: boolean;
    anchorSource: 'user_event' | 'edition' | 'none';
    hasAnchorWindow: boolean;
  };
  structured: {
    rawCount: number;
    afterRelevanceCount: number;
    fallbackTriggered: boolean;
    fallbackSkipReason: 'not_needed' | 'lt_4_words' | 'no_artist' | 'no_window';
    fallbackCount: number;
  };
  deep?: {
    braveResultCount: number;
    fetchedCandidateCount: number;
    snippetsWithDateCount: number;
    snippetGeminiCalled: boolean;
    snippetCandidateCount: number;
    pagesAttempted: number;
    fetchBlockedCount: number;
    fetchErrorCount: number;
    pagesFailedNamesEvent: number;
    urlsMatched: number;
    urlsSkippedTriedCount: number;
    pagesShellOrEmptyCount: number;
    pagesTooLargeCount: number;
    readerCallsAttempted: number;
    verbatimRejectedCount: number;
    quotaOrBudgetStopped: boolean;
  };
  relevance: {
    droppedCount: number;
    droppedSamples?: string[];
  };
  finalCandidateCount: number;
  origins: string[];
  hydratedCount?: number;
  placePagesFetched?: number;
  placeFieldsResolved?: number;
  durationMs: number;
}

export function createEmptyDeepStats(): NonNullable<DetailsLookupDiagnostics['deep']> {
  return {
    braveResultCount: 0,
    fetchedCandidateCount: 0,
    snippetsWithDateCount: 0,
    snippetGeminiCalled: false,
    snippetCandidateCount: 0,
    pagesAttempted: 0,
    fetchBlockedCount: 0,
    fetchErrorCount: 0,
    pagesFailedNamesEvent: 0,
    urlsMatched: 0,
    urlsSkippedTriedCount: 0,
    pagesShellOrEmptyCount: 0,
    pagesTooLargeCount: 0,
    readerCallsAttempted: 0,
    verbatimRejectedCount: 0,
    quotaOrBudgetStopped: false,
  };
}

export function classifyMissReason(args: {
  mode: 'structured' | 'deep';
  finalCandidateCount: number;
  deep?: DetailsLookupDiagnostics['deep'];
}): LookupMissReason {
  if (args.finalCandidateCount > 0) return 'hit';
  if (args.mode === 'structured') return 'needs_deep';
  const d = args.deep;
  if (!d) return 'discovery_empty';
  if (d.quotaOrBudgetStopped) return 'quota_or_budget';
  if (d.braveResultCount === 0 || d.urlsMatched === 0) return 'discovery_empty';
  if (d.verbatimRejectedCount > 0) return 'verbatim_rejected';
  if (d.pagesTooLargeCount > 0 && d.readerCallsAttempted === 0) return 'too_large';
  if (d.fetchBlockedCount + d.fetchErrorCount > 0 && d.readerCallsAttempted === 0) return 'fetch_blocked';
  if (d.pagesShellOrEmptyCount > 0 && d.readerCallsAttempted === 0) return 'shell_filtered';
  if (d.readerCallsAttempted > 0) return 'reader_empty';
  return 'discovery_empty';
}

export interface DetailsPasteDiagnostics {
  event: 'details_paste';
  inputLength: number;
  datesFoundCount: number;
  extractedFields: {
    hasDate: boolean;
    hasVenue: boolean;
    hasCity: boolean;
    hasTitle: boolean;
  };
  candidateProduced: boolean;
  durationMs: number;
}

export interface DetailQueryStats {
  rawCount: number;
  afterRelevanceCount: number;
  droppedCount: number;
  droppedSamples: string[];
  deep?: NonNullable<DetailsLookupDiagnostics['deep']>;
}

const queryStatsMap = new WeakMap<DetailQuery, DetailQueryStats>();

export function getQueryStats(q: DetailQuery): DetailQueryStats | undefined {
  return queryStatsMap.get(q);
}

export function setQueryStats(q: DetailQuery, stats: DetailQueryStats): void {
  queryStatsMap.set(q, stats);
}

export function createQueryStats(): DetailQueryStats {
  return { rawCount: 0, afterRelevanceCount: 0, droppedCount: 0, droppedSamples: [] };
}

export function candidateOrigin(c: DetailCandidate): string {
  if (c.origin) return c.origin;
  if (c.chooseOnly) return 'fallback';
  return 'structured';
}

// Stage 1 research: find and verify an event's date and place from structured
// sources and web search results. No Gemini here unless you ask for it with
// "Deep search with AI" (a DetailReader, events/detailsGemini.ts), so it
// never waits on quota (REQUIREMENTS.md, principle 8).
// Results are candidates with sources; applying one is decided in code
// and never overwrites what you typed.

export interface DetailQuery {
  name: string;
  // Missing when you don't know when it was; only finders that can search
  // without a year (withoutYear) run then, and their dates are suggestions.
  year?: number;
  month?: number;
  startDate?: string;
  endDate?: string;
  venue?: string;
  city?: string;
  // Canonical edition research may already hold Weekend 1's startDate while
  // looking up additional weekends in the same year.
  fullYearWindow?: boolean;
  // Populated by local blurb decomposition (src/server/events/blurb.ts).
  artistKey?: string;
  artistName?: string;
  dateWindow?: { from: string; to: string };
  isAfterparty?: boolean;
  // Previously failed/skipped URLs carried across unchanged-query Deep search presses.
  skipUrls?: string[];
}

export interface DetailFinder {
  id: SourceType;
  enabled(): boolean;
  withoutYear?: boolean;
  find(q: DetailQuery, fetcher: Fetcher, now?: Date): Promise<DetailCandidate[]>;
}

// Reads whole pages for an event's date and place when you ask for it (Gemini,
// events/detailsGemini.ts). urls: the pages the finders' results came from.
export interface DetailReader {
  read(q: DetailQuery, urls: string[], fetcher: Fetcher, notes: string[]): Promise<DetailCandidate[]>;
}

export const MAX_CANDIDATES = 5;
export const DAY_MS = 86_400_000;
export const PAGE_READS_PER_SEARCH = 1;
export const WEEKEND_MENTION_RE = /\b(?:weekends?|wknds?|w[1-9])\b/i;
export const WEEKEND_TOKEN_EXTRACT_RE = /\b(?:weekend|wknd)\s*([1-9])\b|\bw([1-9])\b/i;
export const WEEKEND_TOKEN_STRIP_RE = /\b(?:weekends?|wknds?)\s*[1-9]?\b|\bw[1-9]\b/gi;
export const WEEKEND_SUFFIX_STRIP_RE = /[\s\-–—·:,]*(?:\b(?:weekends?|wknds?)\s*[1-9]\b|\bw[1-9]\b)\s*$/i;

export function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

import type { ReaderRefreshSources } from '../readerRefresh';
import {
  ArtistIdentity,
  ArtistPortrait,
  BlocklistEntry,
  Correction,
  CanonicalVenue,
  VenueFormatInfo,
  Edition,
  EditionArtistRef,
  EditionChange,
  EditionHeader,
  EditionInference,
  InferenceStatus,
  InferenceVote,
  NewEditionInference,
  EditionPerformance,
  EditionWeekend,
  ExtractionExample,
  ReviewQueueItem,
  ReviewQueueKind,
  LookupJob,
  PerformerClaim,
  PortraitHealthCounts,
  QuotaUsage,
  SeriesKind,
  SeriesRecord,
  SeriesSummary,
  SourceDocument,
  SourceStat,
  SourceType,
} from '../types';
import { LoggedEvent } from '../../events/types';
import { normalizeName } from '../normalizeName';
import type { SeriesArtistRow, TourCommitBatch, TourCommitCounts, TourLinkRow } from '../../tours/types';
import type { TourStopCandidate, TourStopQuery } from '../../tours/match';
import type { ActivityEntry } from '../../events/activityLog';
import type { LineupFacts } from '../../events/scale';
import { EmailImport } from '../../events/email/types';
import type { ArtistGenres, GenreChange } from '../../events/genres';
import type { GenreVocabChange, GenreVocabOperation, GenreVocabulary, VocabGenre } from '../../events/genreTypes';
import { ArtistEditionRow, CANONICAL_OPERATIONS, Entity, EntityAlias, EntityKind, EntityLink, HistoryEntry } from '../../entities/types';
import type { ShareLink } from '../../share/types';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CachedResponse } from '../responseCache';
import type { SqlCanonicalEntry } from '../../entities/canonicalManage';
import type { ArtistCleanupReport, ArtistCleanupRow } from '../../entities/artistCleanupCsv';
import type { ArtistOrbit, ArtistOrbitChange, ArtistOrbitMeta } from '../../events/artistOrbits';

// One member's view of the store (multi-user mode). Personal rows (events,
// email imports, lookup jobs, share links, settings) are that member's only.
// db: a Supabase client carrying the member's short-lived token, so row level
// security also applies; left out by the system paths (queue, share page),
// which filter by userId with the service key.
export interface UserScope {
  userId: string;
  role: 'owner' | 'member';
  db?: SupabaseClient;
}

// 'verified' also matches the legacy 'confirmed' status; 'confirmed' is kept as an alias of 'verified'.
export type CanonicalEditionStatusFilter = 'all' | 'verified' | 'confirmed' | 'provisional' | 'draft';

// Same meaning in both stores and in the owner's list: verified (and its legacy alias confirmed) is one group.
export function editionMatchesStatusFilter(status: string | undefined | null, filter: CanonicalEditionStatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'verified' || filter === 'confirmed') return isVerifiedStatus(status);
  return status === filter;
}

export type CanonicalEditionSort = 'recent' | 'az' | 'za';

export interface CanonicalEditionPageOptions {
  query?: string;
  status?: CanonicalEditionStatusFilter;
  limit: number;
  offset?: number;
  sort?: CanonicalEditionSort;
}

export interface CanonicalEditionPage<T = Edition> {
  editions: T[];
  total: number;
  hasMore: boolean;
}

export type CanonicalEditionListRow = Pick<Edition, 'id' | 'seriesSlug' | 'year' | 'name' | 'venue' | 'status'> &
  Partial<Pick<Edition, 'seriesName' | 'seriesBrand'>>;

// Keep filtering and the visible order identical in both stores. Filter the
// full catalog before slicing so an older matching edition remains findable.
export function canonicalEditionPage<T extends CanonicalEditionListRow>(
  rows: T[],
  options: CanonicalEditionPageOptions,
): CanonicalEditionPage<T> {
  const query = (options.query ?? '').trim().toLowerCase();
  const status = options.status ?? 'all';
  const sort: CanonicalEditionSort = options.sort ?? 'recent';
  const matching = rows
    .filter((edition) => editionMatchesStatusFilter(edition.status, status))
    .filter(
      (edition) =>
        !query ||
        [edition.name, edition.seriesSlug ?? '', edition.seriesName ?? '', edition.seriesBrand ?? '', edition.venue ?? ''].some(
          (value) => value.toLowerCase().includes(query),
        ),
    )
    .sort((a, b) => {
      if (sort === 'az') return a.name.localeCompare(b.name) || b.year - a.year || a.id.localeCompare(b.id);
      if (sort === 'za') return b.name.localeCompare(a.name) || b.year - a.year || a.id.localeCompare(b.id);
      return b.year - a.year || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    });
  const limit = Math.max(0, Math.min(200, Math.floor(options.limit)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const editions = matching.slice(offset, offset + limit);
  return { editions, total: matching.length, hasMore: matching.length > offset + editions.length };
}

// Canonical edition suggestions. Confirmed editions only. Each typed word must be a word prefix of a
// word in the edition name, series slug, series name, series brand, or series aliases. Years typed in the query
// are not matched; they only rank equal-year editions first. Both stores call this so their results agree.
export const EDITION_SUGGEST_MAX_LIMIT = 8;

export interface EditionSuggestion {
  id: string;
  name: string;
  subtitle?: string;
  year?: number;
  startDate?: string;
  endDate?: string;
  venue?: string;
  city?: string;
  region?: string;
  country?: string;
  seriesSlug?: string;
  seriesName?: string;
  seriesBrand?: string;
  seriesKind?: SeriesKind;
  seriesCity?: string;
  seriesRegion?: string;
  seriesCountry?: string;
  weekends?: EditionWeekend[];
  actCount: number;
}

export interface SuggestEditionOptions {
  excludeIds: string[];
  limit: number;
  loggedWeekendsByEdition?: Record<string, Array<number | null>>;
}

// Fewer than two letters in the query returns no suggestions.
export function isEditionSuggestQuery(query: string): boolean {
  return (query.match(/\p{L}/gu) ?? []).length >= 2;
}

const YEAR_WORD = /^\d{4}$/;

// Newest start date first; an edition with no start date sorts after one that has one.
function startDateDesc(a: string | undefined, b: string | undefined): number {
  if (a && b) return b.localeCompare(a);
  if (a) return -1;
  if (b) return 1;
  return 0;
}

function toEditionSuggestion(e: EditionHeader & { performances?: EditionPerformance[] }): EditionSuggestion {
  const out: EditionSuggestion = { id: e.id, name: e.name, year: e.year, actCount: e.performances?.length ?? 0 };
  if (e.subtitle?.trim()) out.subtitle = e.subtitle.trim();
  if (e.startDate) out.startDate = e.startDate;
  if (e.endDate) out.endDate = e.endDate;
  if (e.venue) out.venue = e.venue;
  if (e.city) out.city = e.city;
  if (e.region) out.region = e.region;
  if (e.country) out.country = e.country;
  if (e.seriesSlug) out.seriesSlug = e.seriesSlug;
  if (e.seriesName) out.seriesName = e.seriesName;
  if (e.seriesBrand) out.seriesBrand = e.seriesBrand;
  if (e.seriesKind) out.seriesKind = e.seriesKind;
  if (e.seriesKind !== 'tour') {
    if (e.seriesCity) out.seriesCity = e.seriesCity;
    if (e.seriesRegion) out.seriesRegion = e.seriesRegion;
    if (e.seriesCountry) out.seriesCountry = e.seriesCountry;
  }
  if (e.weekends?.length) out.weekends = e.weekends;
  return out;
}

function canSuggestEdition(
  e: Pick<EditionHeader, 'id' | 'weekends' | 'cancelled'>,
  excluded: Set<string>,
  loggedWeekendsByEdition?: Record<string, Array<number | null>>,
): boolean {
  // A cancelled edition (0084) is never offered: nobody attended it.
  if (e.cancelled) return false;
  const isMultiWeekend = Boolean(e.weekends && e.weekends.length > 1);
  if (loggedWeekendsByEdition && Object.prototype.hasOwnProperty.call(loggedWeekendsByEdition, e.id)) {
    const logged = loggedWeekendsByEdition[e.id] ?? [];
    if (!isMultiWeekend) return logged.length === 0;
    return logged.length < e.weekends!.length && e.weekends!.some((w) => !logged.includes(w.weekend));
  }
  return !excluded.has(e.id);
}

export function suggestEditionMatches(
  editions: Array<EditionHeader & { performances?: EditionPerformance[]; venueAliases?: string[] }>,
  query: string,
  opts: SuggestEditionOptions,
): EditionSuggestion[] {
  if (!isEditionSuggestQuery(query)) return [];
  const tokens = normalizeName(query).split(' ').filter(Boolean);
  const years = new Set(tokens.filter((t) => YEAR_WORD.test(t)).map(Number));
  const words = tokens.filter((t) => !YEAR_WORD.test(t));
  // A query of only years has nothing to match on.
  if (words.length === 0) return [];
  const excluded = new Set(opts.excludeIds);
  const limit = Math.max(0, Math.min(EDITION_SUGGEST_MAX_LIMIT, Math.floor(opts.limit)));
  return editions
    .filter((e) => isVerifiedStatus(e.status) && canSuggestEdition(e, excluded, opts.loggedWeekendsByEdition))
    .filter((e) => {
      const haystack = normalizeName(
        `${e.name} ${e.subtitle ?? ''} ${e.city ?? ''} ${e.seriesCity ?? ''} ${e.venue ?? ''} ${(e.venueAliases ?? []).join(' ')} ${e.seriesSlug ?? ''} ${e.seriesName ?? ''} ${e.seriesBrand ?? ''} ${(e.seriesAliases ?? []).join(' ')}`,
      )
        .split(' ')
        .filter(Boolean);
      return words.every((w) => haystack.some((h) => h.startsWith(w)));
    })
    .sort(
      (a, b) =>
        Number(years.has(b.year)) - Number(years.has(a.year)) ||
        startDateDesc(a.startDate, b.startDate) ||
        b.year - a.year ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, limit)
    .map(toEditionSuggestion);
}

// Canonical history feed: only canonical operations, newest first, paged by a keyset cursor on
// (createdAt, id) descending. The operation filter runs in the store query before the limit, never after it.
export const CANONICAL_HISTORY_DEFAULT_LIMIT = 50;
export const CANONICAL_HISTORY_MAX_LIMIT = 100;

export type CanonicalOperation = (typeof CANONICAL_OPERATIONS)[number];

export function isCanonicalOperation(op: string): op is CanonicalOperation {
  return (CANONICAL_OPERATIONS as readonly string[]).includes(op);
}

export interface CanonicalHistoryPageOptions {
  // Default 50. Out-of-range values are clamped to 1..100. Non-integers (NaN, 1.5) are rejected with a RangeError.
  limit?: number;
  // The nextCursor from the previous page. Undefined or null starts at the newest entry.
  cursor?: string | null;
}

export interface CanonicalHistoryEntry {
  id: string;
  operation: CanonicalOperation;
  createdAt: string;
  // Set once the change was undone. Taken from the undone_at column in Supabase, or the stored undoneAt in FileStore.
  undoneAt?: string;
  // The stored manifest as written by the change (a canonical plan entry for the apply path). Narrow it before use.
  manifest: unknown;
}

export interface CanonicalHistoryPage {
  entries: CanonicalHistoryEntry[];
  // Opaque cursor for the next (older) page. Null when there are no older canonical entries.
  nextCursor: string | null;
}

export class CanonicalHistoryCursorError extends Error {
  readonly code = 'invalid_cursor' as const;
  constructor(message = 'The history cursor is malformed.') {
    super(message);
    this.name = 'CanonicalHistoryCursorError';
  }
}

interface HistoryKey {
  createdAt: string;
  id: string;
}

// Timestamps as Postgres (timestamptz) or JS (toISOString) prints them. Ids as uuids or simple tokens.
// The fixed character sets keep commas, parentheses and dots out of the cursor, so it is safe in a PostgREST filter.
const KEY_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CURSOR_HEX = /^(?:[0-9a-f]{2}){1,1024}$/;

export function normalizeCanonicalHistoryLimit(limit: number | undefined): number {
  if (limit === undefined) return CANONICAL_HISTORY_DEFAULT_LIMIT;
  if (!Number.isInteger(limit)) throw new RangeError('limit must be a whole number.');
  return Math.min(CANONICAL_HISTORY_MAX_LIMIT, Math.max(1, limit));
}

// Hex-encoded JSON of {c, i}. Hex keeps it to plain characters, so no Buffer or base64 is needed.
export function encodeCanonicalHistoryCursor(key: HistoryKey): string {
  if (!KEY_TIME.test(key.createdAt) || !KEY_ID.test(key.id)) {
    throw new CanonicalHistoryCursorError('This history entry has an id or timestamp that cannot be paged.');
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ c: key.createdAt, i: key.id }));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function decodeCanonicalHistoryCursor(cursor: string): HistoryKey {
  const bad = () => new CanonicalHistoryCursorError();
  if (typeof cursor !== 'string' || !CURSOR_HEX.test(cursor)) throw bad();
  const bytes = new Uint8Array(cursor.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(cursor.slice(2 * i, 2 * i + 2), 16);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    throw bad();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw bad();
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'c,i') throw bad();
  const { c, i } = record;
  if (typeof c !== 'string' || typeof i !== 'string' || !KEY_TIME.test(c) || !KEY_ID.test(i) || Number.isNaN(Date.parse(c))) throw bad();
  return { createdAt: c, id: i };
}

// True when an entry comes strictly after the cursor in the newest-first order, so it belongs on a later page.
export function isOlderThanCursor(entry: HistoryKey, cursor: HistoryKey): boolean {
  if (entry.createdAt !== cursor.createdAt) return entry.createdAt < cursor.createdAt;
  return entry.id < cursor.id;
}

// Failures of the canonical artist apply and Undo (migration 0037 codes, mapped the same way in both stores):
// 'stale' = P0409 (preview out of date, or the change already undone), 'forbidden' = 42501 (not the owner),
// 'generic' = anything else.
export type CanonicalStoreErrorCode = 'stale' | 'forbidden' | 'generic';

export class CanonicalStoreError extends Error {
  constructor(
    readonly code: CanonicalStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CanonicalStoreError';
  }
}

// A performance row as the store reads it. `id` is the performances row ID (Supabase); FileStore has no
// performance IDs, so it leaves `id` out. Never invent one: the planner marks such a plan not SQL-ready.
export type ArtistPerformanceRow = ArtistEditionRow & { id?: string };

// Result of the canonical RPCs (the jsonb they return).
export interface CanonicalApplyResult {
  id: string;
  operation: string;
}

export interface CanonicalUndoResult {
  id: string;
  undone: true;
}

// Persistence boundary for the lineup pipeline. Two implementations:
// fileStore (local dev, no setup) and supabaseStore (durable, used when
// SUPABASE_URL is configured). Both must behave identically.
export interface JobSummaryRow {
  id: string;
  eventId?: string;
  status: LookupJob['status'];
  waitingReason?: string;
  nextAttemptAt?: string;
  actCount: number;
}

export interface ActivityPageQuery {
  limit: number;
  offset?: number;
  action?: import('../../events/activityLog').ActivityAction;
  eventId?: string;
  eventIds?: string[];
  fieldQuery?: string;
  sort?: 'desc' | 'asc';
}

export interface ActivityPageResult {
  activity: ActivityEntry[];
  total: number;
  hasMore: boolean;
}

export interface TourStopSibling {
  id: string;
  seriesSlug: string;
  startDate?: string;
  city?: string;
  venue?: string;
  format?: string;
  cancelled?: boolean;
}

export interface MemberEventsBundle {
  events: LoggedEvent[];
  headers: EditionHeader[];
  venueFormats: Map<string, VenueFormatInfo>;
  tourSiblings: Map<string, TourStopSibling[]>;
  byEdition: Record<string, LineupFacts>;
  jobSummaries: Array<{
    id: string;
    eventId?: string;
    status: LookupJob['status'];
    waitingReason?: string;
    nextAttemptAt?: string;
    actCount: number;
  }>;
}

export interface TaxonomyArtistKeySnapshot {
  series: Array<{ slug: string; artistKeys: string[] }>;
  brands: Array<{ id: string; artistKeys: string[] }>;
  editions: Array<{ id: string; artistKeys: string[] }>;
}

export interface LineupStore {
  readonly kind: 'file' | 'supabase';

  // Raw upstream responses kept (responseCache.ts); only for hosts whose terms allow it.
  getCachedResponse?(key: string, now: Date): Promise<CachedResponse | null>;
  putCachedResponse?(entry: CachedResponse): Promise<void>;
  purgeCachedResponses?(olderThan: string): Promise<number>;

  // The owner's user id (multi-user mode), for the owner's quota reserve.
  ownerUserId?(): Promise<string | null>;

  // The same store limited to one member's personal rows (see UserScope).
  forUser?(scope: UserScope): LineupStore;

  createJob(job: LookupJob): Promise<void>;
  getJob(id: string): Promise<LookupJob | null>;
  updateJob(job: LookupJob): Promise<void>;
  listJobs(limit: number): Promise<LookupJob[]>;
  // Jobs of one kind (and, when given, these statuses), newest first, read by the database's filter: listJobs reads
  // every job's log and facts, which cost the hourly cron about 90 ms of CPU (Workers Free allows about 10).
  findJobs?(q: { kind: LookupJob['kind']; statuses?: LookupJob['status'][]; limit: number }): Promise<LookupJob[]>;
  // One-time Muse refresh (readerRefresh.ts): what to re-read, empty editions, queued refresh jobs, past Deep searches.
  readerRefreshSources?(): Promise<ReaderRefreshSources>;
  // Jobs with no saved event (the owner's canonical ingest), newest first.
  listCanonicalJobs(limit: number): Promise<LookupJob[]>;
  getJobs(ids: string[]): Promise<LookupJob[]>;
  // Lightweight job summaries for /api/events: avoids selecting candidate JSONB except on needs_review rows.
  getJobSummaries?(ids: string[]): Promise<JobSummaryRow[]>;
  // Close stale needs_review jobs once an edition is verified with a lineup.
  closeStaleReviewJobs?(editionId: string, editionKey: string, nowIso: string): Promise<number>;
  // Queued or waiting jobs whose nextAttemptAt (if any) has passed.
  dueJobs(now: Date, limit: number): Promise<LookupJob[]>;

  // Deduplicates on (url, contentHash) and returns the stored document.
  putDocument(doc: SourceDocument): Promise<SourceDocument>;
  getDocument(id: string): Promise<SourceDocument | null>;
  // R2 document offload helpers (migration 0092).
  findDocumentByHash?(url: string, contentHash: string): Promise<SourceDocument | null>;
  getPendingR2Documents?(limit: number): Promise<SourceDocument[]>;
  markDocumentOffloaded?(id: string, r2Key: string, byteSize: number): Promise<void>;

  addPerformerClaims(claims: PerformerClaim[]): Promise<void>;
  listPerformerClaims(jobId: string): Promise<PerformerClaim[]>;
  // Claims an earlier job for the same edition took from this document with
  // this extractor and prompt version (the extraction cache).
  findExtractedClaims(q: { editionKey: string; documentId: string; extractor: string; extractorVersion: string; excludeJobId: string }): Promise<PerformerClaim[]>;

  getSeries(slug: string): Promise<SeriesRecord | null>;
  upsertSeries(series: SeriesRecord): Promise<void>;
  listSeries(opts?: { query?: string; brand?: string; limit?: number }): Promise<SeriesSummary[]>;
  listSeriesByArtistKey?(artistKey: string): Promise<SeriesRecord[]>;
  // Replaces fromKey with toKey in event_series.artist_keys and brands.artist_keys on artist rename/merge.
  replaceTaxonomyArtistKey?(fromKey: string, toKey: string): Promise<TaxonomyArtistKeySnapshot | void>;
  restoreTaxonomyArtistKeys?(snapshot: TaxonomyArtistKeySnapshot): Promise<void>;
  // Festival series (every kind but tour) with only the fields the festivals import matches on: one read with no
  // edition counts, for a save request on the free plan. Stores without it fall back to listSeries.
  listFestivalSeries?(): Promise<SeriesRecord[]>;
  mergeSeries(keepSlug: string, dropSlug: string): Promise<MergeSummary>;

  getEditionByKey(key: string): Promise<Edition | null>;
  getEdition(id: string): Promise<Edition | null>;
  getEditionHeader?(id: string): Promise<EditionHeader | null>;
  getEditions(ids: string[]): Promise<Edition[]>;
  getEditionHeaders(ids: string[]): Promise<EditionHeader[]>;
  findEditionByOccurrence?(startDate: string, venueId: string, subjectKey: string): Promise<Edition | null>;
  upsertEdition(edition: Edition): Promise<void>;
  // Metadata-only edition write: updates event_editions without reading, deleting, or re-inserting performances.
  updateEditionHeader?(edition: EditionHeader): Promise<void>;
  listEditions(limit: number): Promise<Edition[]>;
  listEditionHeaders(
    opts?: number | { limit?: number; startDate?: string; seriesSlug?: string; year?: number; status?: CanonicalEditionStatusFilter },
  ): Promise<EditionHeader[]>;
  listEditionArtistRefs(opts?: { editionIds?: string[]; artistKey?: string; verifiedOnly?: boolean }): Promise<EditionArtistRef[]>;
  // Verified/confirmed performance counts per artist key (RPC when applied, else slim fallback).
  verifiedArtistEditionCounts?(): Promise<Map<string, number>>;
  // Slim logged_events projection (edition_id, weekend) for /api/editions/suggest exclusion.
  listLoggedEditionWeekends?(): Promise<Array<{ editionId: string; weekend: number | null }>>;
  // Slim canonical_artists projection (key, name) for catalog name matching.
  listArtistNames?(): Promise<Array<{ key: string; name: string }>>;
  // Slim performances projection (no sources JSONB) for lineup co-occurrence calculation.
  listPerformanceBills?(): Promise<Array<{ editionId: string; artistKey: string; stages: string[]; status?: string; slotId?: string }>>;
  // Head-only count helpers for the Manage "Needs you" badge (0 row bytes transferred).
  countOpenReviewItems?(): Promise<number>;
  countNeedsReviewCanonicalJobs?(): Promise<number>;
  countArtistIdCollisions?(): Promise<number>;
  // Every shared act with a set note (docs/specs/special-set-types.md), with its first source quote. Few rows.
  listActSets?(): Promise<ActSetRow[]>;
  // The Global Archive: filters and counts the full catalog before returning
  // at most 200 editions in year-descending/name-ascending order.
  listCanonicalEditionsPage(options: CanonicalEditionPageOptions): Promise<CanonicalEditionPage>;
  // Confirmed editions matching the typed words; see suggestEditionMatches. Never drafts.
  suggestEditions(query: string, opts: SuggestEditionOptions): Promise<EditionSuggestion[]>;
  // Size of each confirmed lineup, by edition id, for Concert or Festival.
  editionLineupFacts(ids: string[]): Promise<Record<string, LineupFacts>>;
  // Stamps weekend on live logged_events linked to editionId where weekend is still null.
  stampUnsetWeekend(editionId: string, weekend: number): Promise<number>;

  getQuota(key: string): Promise<QuotaUsage | null>;
  setQuota(usage: QuotaUsage): Promise<void>;

  // Normalized alias -> canonical display name.
  getAliases(): Promise<Record<string, string>>;
  putAliases(aliases: Record<string, string>): Promise<void>;
  deleteAlias(alias: string): Promise<void>;

  getBlocklist(domains: string[]): Promise<BlocklistEntry[]>;
  // One rejection each; repeats in the list count again.
  bumpBlocklist(entries: Array<{ domain: string; normalized: string }>): Promise<void>;

  getSourceStats(): Promise<SourceStat[]>;
  // Adds each entry's accepted and rejected counts. Writes that grow with a
  // lineup's size take lists, so a confirm stays within a Worker's
  // subrequest limit (Workers Free allows 50 per request).
  bumpSourceStats(deltas: SourceStat[]): Promise<void>;

  addCorrections(corrections: Correction[]): Promise<void>;

  getExamples(domain: string): Promise<ExtractionExample[]>;
  addExample(example: ExtractionExample): Promise<void>;

  // Your event log (stage 1), separate from canonical editions.
  putEvent(event: LoggedEvent): Promise<void>;
  putEvents(events: LoggedEvent[]): Promise<void>;
  getEvent(id: string): Promise<LoggedEvent | null>;
  listEvents(): Promise<LoggedEvent[]>;
  // Slim list projection (logged_events_slim, 0091) for GET /api/events: omits sources/captured/input and trims resolved details.
  listEventSummaries?(): Promise<LoggedEvent[]>;
  // Hybrid read RPC (0098) bundling slim events, headers, venue formats, tour siblings, lineup facts, and job summaries.
  getMemberEventsBundle?(): Promise<MemberEventsBundle | null>;
  // Distinct or all artist names you have seen across non-deleted events, for spelling resolution.
  listSeenArtistNames(): Promise<string[]>;
  // Delete moves a show to Recently deleted; restore brings it back; the nightly job purges old trash.
  deleteEvent(id: string): Promise<void>;
  restoreEvent(id: string): Promise<boolean>;
  listDeletedEvents(): Promise<LoggedEvent[]>;
  purgeDeletedEvents(olderThan: string): Promise<number>;
  // Unscoped cron helpers for auto-link watermark & single-query batching.
  latestAutoLinkWatermark?(): Promise<{ editionUpdatedAt: string | null; eventUpdatedAt: string | null }>;
  listAllActiveEventsByUser?(): Promise<Map<string, LoggedEvent[]>>;
  // Delete permanently: one show in Recently deleted, or all of it. Only trashed rows are touched.
  eraseDeletedEvent(id: string): Promise<boolean>;
  emptyTrash(): Promise<number>;
  purgeActivity(olderThan: string): Promise<number>;
  listActivity(limit: number): Promise<ActivityEntry[]>;
  listActivityPage(query: ActivityPageQuery): Promise<ActivityPageResult>;

  // Ticket emails waiting for your review (stage 1 from email).
  listImports(): Promise<EmailImport[]>;
  // Single-event import lookup: avoids scanning all email_imports rows just to read one event's ticket facts.
  listImportsByEvent?(eventId: string): Promise<EmailImport[]>;
  putImports(rows: EmailImport[]): Promise<void>;
  // Small JSON settings by key (app_settings): the Gmail sign-in, how far
  // your mail has been read.
  getSetting<T>(key: string): Promise<T | null>;
  putSetting<T>(key: string, data: T): Promise<void>;
  listUserSettingsByKeys?(keys: string[]): Promise<Array<{ userId: string; key: string; data: unknown }>>;
  listPendingResearchUserIds?(): Promise<string[]>;

  getArtist(key: string): Promise<ArtistIdentity | null>;
  // Targeted single-artist resolution by normalized name or alias: avoids scanning all canonical_artists + artist_aliases.
  resolveArtistKey?(normalized: string): Promise<string | null>;
  getArtists(keys: string[]): Promise<ArtistIdentity[]>;
  upsertArtist(artist: ArtistIdentity): Promise<void>;
  // Adds the artists not stored yet; existing ones are left as they are.
  ensureArtists(artists: ArtistIdentity[]): Promise<void>;
  listUnresolvedArtists(limit: number): Promise<ArtistIdentity[]>;
  // Canonical artist apply and Undo (migration 0037). Both take only the server-built plan entry
  // (planArtistChange().entry), never a client-built plan. Serialized per store instance; owner only.
  // The fingerprint is computed from the current state of the rows the change touches.
  canonicalArtistFingerprint(entry: SqlCanonicalEntry): Promise<string>;
  applyCanonicalArtistChange(entry: SqlCanonicalEntry, fingerprint: string): Promise<CanonicalApplyResult>;
  // Restores the stored "before" side of a history entry, after checking its current "after" side.
  undoCanonicalArtistChange(historyId: string): Promise<CanonicalUndoResult>;
  // Every canonical artist (canonical_artists), for the owner's Global Archive.
  listArtists(): Promise<ArtistIdentity[]>;
  // "Same artist?" checks (migration 0074), owner and system only. Pairs come back as [artistKey, otherKey].
  listArtistIdCollisions(): Promise<[string, string][]>;
  // The lookup found mbid already on another artist: remember the pair in place of dropping it silently.
  recordArtistIdCollision(artistKey: string, mbid: string): Promise<void>;
  // Pairs the owner answered "Different", sorted (a < b).
  listArtistNotSame(): Promise<[string, string][]>;
  addArtistNotSame(pairs: [string, string][]): Promise<void>;
  // Removes canonical artists (a merged-away one). Only after its performances moved.
  deleteArtists(keys: string[]): Promise<void>;
  // Canonical artist portraits (migration 0071, docs/specs/artist-portraits.md).
  // Shared catalog metadata only; assertNoPersonalFields enforced on writes.
  getArtistPortrait(artistKey: string): Promise<ArtistPortrait | null>;
  getArtistPortraits(artistKeys: string[]): Promise<ArtistPortrait[]>;
  listArtistPortraits(): Promise<ArtistPortrait[]>;
  upsertArtistPortrait(portrait: ArtistPortrait): Promise<void>;
  upsertArtistPortraits(portraits: ArtistPortrait[]): Promise<void>;
  deleteArtistPortrait(artistKey: string): Promise<void>;
  listArtistsNeedingPortraits(limit: number, now?: Date): Promise<ArtistIdentity[]>;
  // Ready Spotify portraits that still need a large (640 px) variant, most-seen first (migration 0076).
  listPortraitsNeedingLarge?(limit: number): Promise<Array<{ artistKey: string; spotifyId: string }>>;
  portraitHealthCounts(): Promise<PortraitHealthCounts>;
  // Performances (edition links) of these artists, each with its edition ID.
  artistPerformances(keys: string[]): Promise<ArtistPerformanceRow[]>;
  // Performances that list any of these artists as a surprise guest (migration 0085), each with its edition ID.
  guestPerformances?(keys: string[]): Promise<ArtistPerformanceRow[]>;
  // Writes performances as given, keyed by edition and artist (upsert).
  putArtistPerformances(rows: ArtistEditionRow[]): Promise<void>;
  deleteArtistPerformances(rows: Array<{ editionId: string; artistKey: string }>): Promise<void>;
  // Owner view only: artist name key -> members who have it on a live event. Null where the store cannot count across members.
  communityCounts(): Promise<Map<string, number> | null>;

  // Genres of acts you saw (0013), one row per act and source.
  listArtistGenres(): Promise<ArtistGenres[]>;
  // Scoped genre lookup by artist keys: avoids scanning the full artist_genres table on single-artist or lineup reads.
  listArtistGenresByKeys?(keys: string[]): Promise<ArtistGenres[]>;
  // Replaces the rows with the same act and source.
  putArtistGenres(rows: ArtistGenres[]): Promise<void>;
  deleteArtistGenres(key: string, source: ArtistGenres['source']): Promise<void>;
  // Shared genre writes, each logged in artist_genre_changes (0059) in the same transaction. A row
  // that changes only checkedAt writes no change. Owner and system only: a member scope throws.
  writeArtistGenres(rows: GenreWriteRow[], meta: GenreWriteMeta): Promise<GenreChange[]>;
  // Newest first. latestBatchReason: only the changes of the newest batch with that reason that is not undone.
  listGenreChanges(q: GenreChangeQuery): Promise<GenreChange[]>;
  markGenreChangesUndone(ids: string[], at: string): Promise<void>;
  // The owner's genre vocabulary (0060): genres with their aliases and umbrellas. Every scope reads it
  // through the service client; it holds no personal fields.
  getGenreVocabulary(): Promise<GenreVocabulary>;
  // genre_vocabulary_write (0060): replaces the listed genres (image null deletes one) and logs one
  // change in the same transaction. Owner and system only: a member scope throws.
  writeGenreVocabulary(after: GenreVocabWriteRow[], meta: GenreVocabWriteMeta): Promise<GenreVocabChange>;
  // Newest first. Owner and system only.
  listGenreVocabChanges(q: GenreVocabChangeQuery): Promise<GenreVocabChange[]>;
  markGenreVocabChangesUndone(ids: string[], at: string): Promise<void>;
  // Artist orbits (0064): the owner's shared curation. Reads are shared; writes are owner and system only,
  // logged in artist_orbit_changes and undoable. A member scope throws on the writes.
  listArtistOrbits(): Promise<ArtistOrbit[]>;
  // Replaces the orbits named in replaceIds and the ones in next, and logs one change.
  writeArtistOrbits(next: ArtistOrbit[], replaceIds: string[], meta: ArtistOrbitMeta): Promise<ArtistOrbitChange>;
  // Newest first.
  listOrbitChanges(q: { limit: number }): Promise<ArtistOrbitChange[]>;
  // Refused (409) when the change is already undone or an orbit in it changed since.
  undoOrbitChange(id: string, actor: string): Promise<ArtistOrbitChange>;
  // Every act any member marked as seen, once per key, names only (seen_act_names()). Owner and system only.
  listSeenActNames(): Promise<Array<{ key: string; name: string }>>;
  // Reusable single-transaction artist entity cleanup (0060). Owner and system only.
  runArtistCleanup(rows: ArtistCleanupRow[], opts: { dryRun: boolean; actor: string; reason: string }): Promise<ArtistCleanupReport>;
  // Records with permanent IDs (0014, src/server/entities/). Optional until
  // the Manage tab: createStore only links events when the tables exist.
  // Both stores enforce entities/integrity.ts.
  // `kind` reads only that kind (a save request reads organizations, not every record).
  listEntities(opts?: { kind?: EntityKind }): Promise<Entity[]>;
  // Adds records; an ID already stored is left as it is.
  addEntities(entities: Entity[]): Promise<void>;
  listEntityAliases(opts?: { kind?: EntityKind }): Promise<EntityAlias[]>;
  // Adds aliases; one already held by the same record is left as it is.
  addEntityAliases(aliases: EntityAlias[]): Promise<void>;
  listEntityLinks(): Promise<EntityLink[]>;
  // Adds links; one already stored is left as it is.
  addEntityLinks(links: EntityLink[]): Promise<void>;
  // Writes records as given (renames, merges, undo).
  putEntities(entities: Entity[]): Promise<void>;
  // Replaces every alias of these records with `aliases`.
  replaceEntityAliases(entityIds: string[], aliases: EntityAlias[]): Promise<void>;
  // Replaces every link from or to these records with `links`.
  replaceEntityLinks(entityIds: string[], links: EntityLink[]): Promise<void>;
  // Removes records with their aliases and links. Only a member's own
  // records (a person turned into an encrypted one); the shared tables never delete.
  deleteEntities(ids: string[]): Promise<void>;
  putEntityHistory(entry: HistoryEntry): Promise<void>;
  deleteEntityHistory(ids: string[]): Promise<void>;
  getEntityHistory(id: string): Promise<HistoryEntry | null>;
  // Newest first.
  listEntityHistory(limit: number): Promise<HistoryEntry[]>;
  // Canonical operations only, newest first, one page. Owner only. Does not change listEntityHistory.
  listCanonicalHistoryPage(options?: CanonicalHistoryPageOptions): Promise<CanonicalHistoryPage>;

  // Share page links (0015, src/server/share/). Optional: only the share
  // page needs the table.
  listShareLinks(): Promise<ShareLink[]>;
  getShareLinkByHash(codeHash: string): Promise<ShareLink | null>;
  putShareLink(link: ShareLink): Promise<void>;
  // Your events with only the columns the share page reads
  // (SHARE_EVENT_COLUMNS); every other field comes back empty.
  listShareEvents(): Promise<LoggedEvent[]>;
  // AI call log (migration 0038). Counts and sizes only: never page text, prompts, quotes or names.
  addAiCall(row: AiCallRow): Promise<void>;
  // Newest first.
  listAiCalls(limit: number): Promise<AiCallRow[]>;
  // Returns how many rows were deleted.
  deleteAiCallsBefore(cutoff: Date): Promise<number>;
  // Ingest traces (migration 0043). One row per message. Counts, status words and ids only.
  addIngestTrace(row: IngestTraceRow): Promise<void>;
  // Newest first.
  listIngestTraces(limit: number): Promise<IngestTraceRow[]>;

  // Shared occurrences (0041, 0042). Service key only. Same behavior in both stores.
  // Returns the canonical venue for this name and place, creating it once; also records the normalized name as an alias.
  // A state given for a record without one is filled in; a state already stored is never changed.
  upsertVenue(v: { name: string; city?: string; region?: string; country?: string }): Promise<CanonicalVenue>;
  // The one venue holding this normalized alias; null when none, or when more than one venue holds it (never guessed).
  findVenueByAlias(aliasNormalized: string): Promise<CanonicalVenue | null>;
  // findVenueByAlias for many names in a few requests (tour import check). Only names held by exactly one venue appear.
  findVenuesByAliases(aliasesNormalized: string[]): Promise<Map<string, CanonicalVenue>>;
  // Batched alias lookup returning all matching venues per normalized alias (venueFill).
  listVenuesByAliases?(aliasesNormalized: string[]): Promise<Map<string, CanonicalVenue[]>>;
  // Indexed batched lookup of event_series by derived slugs and aliases (Tier 0 blurb resolution).
  findSeriesByAliases?(phrases: string[]): Promise<Array<{ slug: string; name: string; kind?: string; aliases?: string[]; city?: string; region?: string }>>;
  // Targeted lookup of event_series records matching cleaned name or alias (avoids full listSeries scan).
  findSeriesByNameOrAlias?(phrases: string[]): Promise<SeriesRecord[]>;
  // Batched read-only artist key/alias resolution (zero auto-creation).
  resolveArtistKeys?(normalizedNames: string[]): Promise<Map<string, string>>;
  // Tour import (migration 0065, docs/specs/tour-ingestion-v1.md). Writes go through tour_commit in one transaction.
  commitTourBatch(batch: TourCommitBatch): Promise<TourCommitCounts>;
  listTourLinks(seriesSlug: string): Promise<TourLinkRow[]>;
  // Links a festival placeholder (edition_id empty) to an existing edition of another series. Throws when it is not open.
  linkTourPlaceholder(linkId: string, editionId: string): Promise<TourLinkRow>;
  listSeriesArtists(seriesSlug: string): Promise<SeriesArtistRow[]>;
  // Tour stops for the capture bar: an artist at a place on a date or in a year (tour_suggest, migration 0065).
  tourSuggest(q: TourStopQuery): Promise<TourStopCandidate[]>;
  // Every venue holding this normalized alias (empty when none). For the venue location rule, which reads all of them.
  listVenuesByAlias(aliasNormalized: string): Promise<CanonicalVenue[]>;
  // The ids among these that at least one edition points at (venueResolve.ts prefers them over merged-away copies).
  venueIdsInUse?(ids: string[]): Promise<Set<string>>;
  // Every shared venue record, for the venue name suggestions while typing (venueSuggest.ts). Shared records only.
  listCanonicalVenues(): Promise<CanonicalVenue[]>;
  // Slim name-only list of shared venues for GET /api/canon/venues/suggest (avoids SELECT *).
  listCanonicalVenueNames?(): Promise<string[]>;
  // Slim key+name list of canonical artists for GET /api/canon/artists/suggest (avoids SELECT *).
  listCanonicalArtistNames?(): Promise<Array<{ key: string; name: string }>>;
  // Slim batched lookup of defaultFormat and setting for referenced venue_ids (0086).
  getVenueFormatMap?(ids: string[]): Promise<Map<string, VenueFormatInfo>>;
  // Slim batched fetch of non-draft sibling editions for deriving tour stop Day N labels.
  listTourStopSiblings?(seriesSlugs: string[]): Promise<Map<string, TourStopSibling[]>>;
  // Owner-only update of a shared venue's defaultFormat and/or setting (0086).
  updateVenueFormat?(venueId: string, patch: { defaultFormat?: string | null; setting?: CanonicalVenue['setting'] | null; region?: string | null }): Promise<CanonicalVenue | null>;
  // Slim list of canonical editions tied to one or more canonical_venues (Manage > Venues).
  listEditionsByVenueIds?(venueIds: string[]): Promise<Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; venueId: string; status?: EditionHeader['status']; cancelled?: boolean }>>;
  // Slim lists of canonical editions for owner Manage views (Place, Artist, Series).
  listEditionsByPlace?(place: { city: string; region?: string; country?: string }): Promise<Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; status?: EditionHeader['status']; cancelled?: boolean }>>;
  listEditionsByArtistKey?(artistKey: string): Promise<Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; status?: EditionHeader['status']; cancelled?: boolean }>>;
  listEditionsBySeriesSlugs?(slugs: string[]): Promise<Array<{ id: string; name: string; year: number; startDate?: string; endDate?: string; venue?: string; city?: string; region?: string; country?: string; status?: EditionHeader['status']; cancelled?: boolean }>>;
  // Slim catalog summaries for owner Manage > Places and Manage > Venues.
  listCatalogPlaceSummaries?(): Promise<Array<{ key: string; city: string; region?: string; country?: string; editionCount: number }>>;
  listCatalogVenueSummaries?(): Promise<Array<{ id: string; name: string; nameNormalized: string; city?: string; region?: string; country?: string; editionCount: number }>>;
  // Idempotent on (alias, venue). A source's external ID already held by another venue throws ExternalIdConflictError.
  addVenueAlias(venueId: string, aliasNormalized: string, source?: string, externalId?: string): Promise<void>;
  listAllVenueAliases?(): Promise<Array<{ venueId: string; aliasNormalized: string }>>;
  repointVenueAliases?(fromVenueIds: string[], toVenueId: string): Promise<number>;
  findEditionByExternalId(source: string, externalId: string): Promise<Edition | null>;
  // 'added' the first time, 'exists' when the same pair already points at this edition.
  // The same pair on a different edition throws ExternalIdConflictError and changes nothing.
  addEditionExternalId(editionId: string, source: string, externalId: string): Promise<'added' | 'exists'>;
  // Append-only. before and after must not hold personal fields.
  recordEditionChange(c: { editionId: string; actor: string; reason?: string; before?: Record<string, unknown>; after?: Record<string, unknown> }): Promise<EditionChange>;
  // Newest first.
  listEditionChanges(editionId: string): Promise<EditionChange[]>;
  // Sets undone_at once. False when the change is unknown or was already undone.
  markChangeUndone(changeId: string): Promise<boolean>;
  // Refuses (throws) an empty reason, and a second active inference for the same edition, field and subject.
  addEditionInference(i: NewEditionInference): Promise<EditionInference>;
  // Newest first.
  listEditionInferences(editionId: string): Promise<EditionInference[]>;
  // Rows whose parents include this inference ID.
  listInferenceChildren(id: string): Promise<EditionInference[]>;
  // Only an active row can be resolved; returns null otherwise.
  resolveEditionInference(id: string, r: { status: Exclude<InferenceStatus, 'active'>; by: string; reason: string }): Promise<EditionInference | null>;
  // One inference by id, any status. Null when unknown.
  getEditionInference(id: string): Promise<EditionInference | null>;
  // Only a 'confirmed' row goes back to 'active' (undo of a confirm). Clears its resolution. Null otherwise.
  reactivateEditionInference(id: string, r: { by: string; reason: string }): Promise<EditionInference | null>;
  // Active inferences across all editions, newest first, capped at 200 (the owner's review list).
  listActiveInferences(): Promise<EditionInference[]>;
  // Idempotent per inference and member: a second tap returns the existing vote.
  addInferenceVote(inferenceId: string, memberId: string): Promise<InferenceVote>;
  listInferenceVotes(inferenceId: string): Promise<InferenceVote[]>;
  // Votes for many inferences in one read (chunks of 100 ids in the Supabase store). Empty input gives [].
  listInferenceVotesFor(inferenceIds: string[]): Promise<InferenceVote[]>;
  // Throws PersonalFieldError when the payload holds a personal field at any depth.
  addReviewItem(i: { kind: ReviewQueueKind; editionId?: string; eventId?: string; payload: Record<string, unknown> }): Promise<ReviewQueueItem>;
  enqueueReview?(i: { kind: ReviewQueueKind; editionId?: string; eventId?: string; payload: Record<string, unknown> }): Promise<ReviewQueueItem>;
  // Oldest first.
  listReviewItems(q?: { status?: string; kind?: ReviewQueueKind }): Promise<ReviewQueueItem[]>;
  // Single-row lookup by primary key: avoids downloading the whole review_queue table to act on one item.
  getReviewItem?(id: string): Promise<ReviewQueueItem | null>;
  // Closes an open item. False when it is unknown or no longer open.
  resolveReviewItem(id: string, resolvedBy: string, status: string): Promise<boolean>;
  // Folds dropId into keepId (the 0042 merge_editions function in Supabase). Returns the counts moved.
  mergeEditions(keepId: string, dropId: string, actor: string, reason?: string): Promise<MergeSummary>;
  // Festivals import undo. In use = a logged event (any member's) or a tour link points at the edition.
  editionInUse(id: string): Promise<boolean>;
  // Removes one edition the import created; its acts go with it. Callers check editionInUse first.
  deleteEdition(id: string): Promise<void>;
  // In use = an edition, a logged event, a tour link or a series credit points at the series.
  seriesInUse(slug: string): Promise<boolean>;
  deleteSeries(slug: string): Promise<void>;
}

export type MergeSummary = Record<string, unknown>;

// 'confirmed' is the old name of 'verified' (0041 keeps both until a later conversion).
export function isVerifiedStatus(status: string | undefined | null): boolean {
  return status === 'verified' || status === 'confirmed';
}

export interface EditionConflictInfo {
  id: string;
  key: string;
  name: string;
}

// Thrown when an edition occurrence unique index (start_date, venue_id, subject_key) is hit.
export class EditionOccurrenceConflictError extends Error {
  constructor(
    public readonly editionId: string,
    public readonly startDate?: string,
    public readonly venueId?: string,
    public readonly subjectKey?: string,
    public readonly conflictingEdition?: EditionConflictInfo,
  ) {
    const msg =
      conflictingEdition && conflictingEdition.id !== editionId
        ? `Edition ${editionId} clashes with edition ${conflictingEdition.id} (${conflictingEdition.name || conflictingEdition.key}) on the same date, venue and subject.`
        : `Edition ${editionId} clashes with another edition on the same date, venue and subject.`;
    super(msg);
    this.name = 'EditionOccurrenceConflictError';
  }
}

// Same (source, external_id) already belongs to something else.
export class ExternalIdConflictError extends Error {
  constructor(readonly source: string, readonly externalId: string, readonly existingId: string) {
    super(`External ID ${source}:${externalId} already belongs to ${existingId}`);
    this.name = 'ExternalIdConflictError';
  }
}

// A MusicBrainz ID that another canonical artist already holds (canonical_artists_mbid_key).
export class ArtistIdTakenError extends Error {
  constructor(readonly key: string, readonly mbid: string) {
    super(`MusicBrainz ID ${mbid} for "${key}" already belongs to another artist`);
    this.name = 'ArtistIdTakenError';
  }
}

export class PersonalFieldError extends Error {
  constructor(readonly field: string) {
    super(`Shared data must not hold the personal field "${field}"`);
    this.name = 'PersonalFieldError';
  }
}

const PERSONAL_KEYS = new Set(['companions', 'notes', 'rating', 'price', 'attendance']);

// Deep check of keys (case-insensitive). Shared tables, traces and the review queue never hold these.
export function assertNoPersonalFields(value: unknown): void {
  if (Array.isArray(value)) {
    for (const v of value) assertNoPersonalFields(v);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (PERSONAL_KEYS.has(k.toLowerCase())) throw new PersonalFieldError(k);
      assertNoPersonalFields(v);
    }
  }
}

// Stable id for a canonical venue: same normalized name and place, same id, in both stores.
// The state is left out (its slot stays empty) so a venue saved with and without its state is one record and the ids
// made before venues kept a state do not change. The state is stored on the record instead.
export function venueIdFor(v: { name: string; city?: string; region?: string; country?: string }, normalize: (s: string) => string): string {
  return 'venue:' + [v.name, v.city, undefined, v.country].map((x) => normalize(x ?? '').replace(/ /g, '-')).join('|');
}

export type IngestTraceTrigger = 'save' | 'research' | 'research_reader' | 'backfill' | 'research_backfill' | 'lookup';
export interface IngestTraceRow {
  id: string;
  trigger: IngestTraceTrigger;
  eventId: string | null;
  editionId: string | null;
  jobId: string | null;
  steps: Array<{ name: string; at: number; detail?: Record<string, string | number | boolean | null> }>;
  subrequests: number | null;
  aiCostMicros: number | null;
  createdAt: string;
}

export type AiCallFeature = 'lineup_extract' | 'details_extract' | 'discovery';
export type AiCallOutcome = 'ok' | 'invalid_json' | 'quota' | 'busy' | 'blocked_by_guard' | 'error';

// One ai_calls row, camelCased. createdAt is an ISO string, as on other store rows.
export interface AiCallRow {
  id: string;
  createdAt: string;
  feature: AiCallFeature;
  jobId: string | null;
  eventId: string | null;
  userId: string | null;
  provider: string;
  model: string;
  sourceDocumentId: string | null;
  inputChars: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  estCostUsd: number | null;
  durationMs: number | null;
  outcome: AiCallOutcome;
  errorCode: string | null;
  guardReason: string | null;
  namesReturned: number | null;
  namesVerbatim: number | null;
  namesRejected: number | null;
}

export const MAX_EXAMPLES_PER_DOMAIN = 3;

// A job left "running" this long was cut off mid-run (a Worker hit its
// subrequest or CPU limit, or the process died) and may be picked up again.
export const STALE_RUN_MS = 10 * 60_000;
export function isStaleRun(job: LookupJob, now: Date): boolean {
  return job.status === 'running' && Date.parse(job.updatedAt) <= now.getTime() - STALE_RUN_MS;
}

// Due jobs in turn by member, so one member's pile of lookups cannot keep
// everyone else waiting: the oldest job of each member, then the next oldest,
// and so on. Members with the oldest waiting job go first. Jobs with no
// member (single-owner) are one group, so their order is unchanged.
export function roundRobin(jobs: LookupJob[], limit: number): LookupJob[] {
  const groups = new Map<string, LookupJob[]>();
  for (const j of [...jobs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const g = groups.get(j.userId ?? '') ?? [];
    g.push(j);
    groups.set(j.userId ?? '', g);
  }
  const lists = [...groups.values()];
  const out: LookupJob[] = [];
  for (let round = 0; out.length < limit && lists.some((l) => l.length > round); round++) {
    for (const l of lists) if (l[round] && out.length < limit) out.push(l[round]);
  }
  return out;
}

// One shared genre row to write; row null removes it.
export interface GenreWriteRow {
  key: string;
  source: ArtistGenres['source'];
  row: ArtistGenres | null;
}

export interface GenreWriteMeta {
  actor: GenreChange['actor'];
  reason: string;
  batchId?: string;
}

export interface GenreChangeQuery {
  key?: string;
  batchId?: string;
  latestBatchReason?: string;
  limit?: number;
}

// One genre of a vocabulary write; image null deletes the genre.
export interface GenreVocabWriteRow {
  key: string;
  image: VocabGenre | null;
}

export interface GenreVocabWriteMeta {
  operation: GenreVocabOperation;
  actor: GenreVocabChange['actor'];
  reason: string;
  summary: string;
}

export interface GenreVocabChangeQuery {
  limit?: number;
  id?: string;
}

// Large-variant backfill eligibility (docs/specs/artist-photo-showcase.md §1), shared by both stores:
// ready, unlocked Spotify portraits with a Spotify ID, no large key and no "none found" marker.
export function portraitNeedsLarge(
  p: Pick<ArtistPortrait, 'portraitStatus' | 'portraitSource' | 'spotifyId' | 'portraitLocked' | 'portraitKeyLg' | 'lgWidth'>,
): boolean {
  return (
    p.portraitStatus === 'ready' &&
    p.portraitSource === 'spotify' &&
    Boolean(p.spotifyId) &&
    !p.portraitLocked &&
    !p.portraitKeyLg &&
    p.lgWidth == null
  );
}

// Portrait sweep eligibility (docs/specs/artist-portraits.md §6.2), shared by both stores:
// canonical_artists with mbid IS NOT NULL where no portrait exists, or an unlocked row whose mbid
// changed, or an unlocked failed row whose retry_after has passed (or is unset).
export function artistNeedsPortrait(
  artist: Pick<ArtistIdentity, 'mbid'>,
  portrait: Pick<ArtistPortrait, 'mbid' | 'portraitStatus' | 'portraitLocked' | 'retryAfter'> | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!artist.mbid) return false;
  if (!portrait) return true;
  if (portrait.portraitLocked) return false;
  if ((portrait.mbid ?? null) !== artist.mbid) return true;
  if (portrait.portraitStatus === 'failed') {
    if (!portrait.retryAfter) return true;
    const retryMs = Date.parse(portrait.retryAfter);
    return Number.isNaN(retryMs) ? portrait.retryAfter <= now.toISOString() : retryMs <= now.getTime();
  }
  return false;
}

export function computePortraitHealthCounts(
  eligibleArtistKeys: Iterable<string>,
  portraits: Iterable<Pick<ArtistPortrait, 'artistKey' | 'portraitStatus' | 'portraitSource'>>,
): PortraitHealthCounts {
  const counts: PortraitHealthCounts = {
    eligibleWithMbid: 0,
    ready: 0,
    missing: 0,
    failed: 0,
    suppressed: 0,
    manual: 0,
    unfetched: 0,
  };
  const seenPortraitKeys = new Set<string>();
  for (const p of portraits) {
    seenPortraitKeys.add(p.artistKey);
    if (p.portraitStatus === 'ready') counts.ready++;
    else if (p.portraitStatus === 'missing') counts.missing++;
    else if (p.portraitStatus === 'failed') counts.failed++;
    else if (p.portraitStatus === 'suppressed') counts.suppressed++;
    if (p.portraitSource === 'manual') counts.manual++;
  }
  for (const key of eligibleArtistKeys) {
    counts.eligibleWithMbid++;
    if (!seenPortraitKeys.has(key)) counts.unfetched++;
  }
  return counts;
}

// One shared act with a set note, for the Data health list of notes that are not set types.
export interface ActSetRow {
  editionId: string;
  artistKey: string;
  slotId?: string;
  name: string;
  set: string;
  quote?: string;
}

// Core types for the source-first lineup pipeline. See ARCHITECTURE.md.

import type { Billing } from './billing';
import type { EventWeather } from '../events/types';

export type SourceType =
  | 'clashfinder'
  | 'promoter'
  | 'wayback'
  | 'ticketmaster'
  | 'setlistfm'
  | 'musicbrainz'
  | 'discovered'
  | 'email' // your own ticket emails (stage 1 only, never lineup evidence)
  | 'user'
  | 'edition name' // the shared edition's own name, matched to a catalog artist (docs/archive/edition-lineup-from-name-spec.md)
  | 'pasted'; // a set-times page the owner pasted with its link (docs/specs/pasted-set-times.md)

// billed: announced on a lineup; performed: a post-show record says they played;
// crowd: a crowd-sourced listing (Clashfinder).
export type EvidenceKind = 'billed' | 'performed' | 'crowd';

export interface LookupInput {
  eventName: string;
  year: number;
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  venue?: string;
  city?: string;
  country?: string;
  seriesSlug?: string;
  lineupUrl?: string; // promoter lineup page or a Clashfinder URL
  notes?: string;
  // A set-times page the owner pasted (docs/specs/pasted-set-times.md). The lookup then runs only the pasted source.
  pasted?: { url: string; text: string };
  // Set only on the one-time Muse refresh jobs (readerRefresh.ts): read with Muse only, quiet when nothing is new.
  readerRefresh?: 'reread' | 'empty';
  // Format words Muse found on this job's pages, each with its quote (suggestions only; exported for the Format work).
  formatQuotes?: Array<{ value: string; quote: string; sourceUrl: string }>;
}

export interface SourceDocument {
  id: string;
  url: string;
  sourceType: SourceType;
  fetchedAt: string;
  contentHash: string;
  contentType: 'json' | 'html' | 'text';
  body: string;
  // R2 offload metadata (migration 0092). When r2Key is set, Postgres body is null.
  r2Key?: string;
  byteSize?: number;
}

import type { Setting } from '../../shared/formats';

export interface PerformerClaim {
  id: string;
  jobId: string;
  documentId: string;
  sourceType: SourceType;
  sourceUrl: string;
  name: string;
  quotedSpan: string;
  evidence: EvidenceKind;
  day?: string; // YYYY-MM-DD
  stage?: string;
  startTime?: string;
  endTime?: string;
  mbid?: string;
  // Set only when the quoted span itself bills the act as headliner or
  // support ("X with special guest Y"); see billing.ts.
  billing?: Billing;
  // setlist.fm only: guests the setlist names on this act's songs ("with" on a song). Names only, never song titles.
  guests?: string[];
  extractor: string; // adapter id or 'gemini:<model>'
  extractorVersion: string;
  createdAt: string;
}

export interface FactClaim<T = string> {
  value: T;
  sourceType: SourceType;
  sourceUrl: string;
}

export interface EditionFacts {
  name: FactClaim[];
  startDate: FactClaim[];
  endDate: FactClaim[];
  venue: FactClaim[];
  city: FactClaim[];
  country: FactClaim[];
}

export type NewPerformerClaim = Omit<PerformerClaim, 'id' | 'jobId' | 'createdAt'>;

export interface AdapterResult {
  documents: SourceDocument[];
  performers: NewPerformerClaim[];
  facts: Partial<EditionFacts>;
  // Unstructured documents that need Gemini extraction.
  extractionQueue: string[]; // document ids
  notes: string[];
  // Learned by the adapter, persisted on the series (e.g. Clashfinder slug).
  seriesHints?: Partial<SeriesRecord>;
}

export interface AdapterContext {
  input: LookupInput;
  editionKey: string;
  series: SeriesRecord | null;
  now: Date;
  fetcher: Fetcher;
}

export interface SourceAdapter {
  id: SourceType;
  enabled(): boolean;
  collect(ctx: AdapterContext): Promise<AdapterResult>;
}

export interface FetchResponse {
  url: string; // final url after redirects
  status: number;
  headers: Record<string, string>;
  body: string;
  truncated?: boolean; // the body was cut at maxBytes
}

export interface Fetcher {
  get(
    url: string,
    init?: { headers?: Record<string, string>; timeoutMs?: number; maxRetries?: number; maxBytes?: number; braveSource?: string },
  ): Promise<FetchResponse>;
}

export type JobStatus =
  | 'queued'
  | 'running'
  | 'waiting_quota'
  | 'needs_review'
  | 'no_data'
  | 'confirmed'
  | 'failed'
  | 'dismissed';

export type JobStage = 'collect' | 'extract' | 'discover' | 'merge' | 'done';

// One set as a source times it (Clashfinder gives stage, start and end).
export interface SetTime {
  day?: string; // YYYY-MM-DD, the festival day
  stage?: string;
  start?: string; // "YYYY-MM-DD HH:MM", local to the event
  end?: string;
}

export interface CandidateSource {
  sourceType: SourceType;
  sourceUrl: string;
  quotedSpan: string;
  evidence: EvidenceKind;
  extractor: string;
  sets?: SetTime[]; // the sets this source times for the act, if any
}

// From the lineup's own words ("A b2b B", "Porter Robinson (DJ Set)", "Kaskade: Redux"); see actName.ts.
export interface ActName {
  parts: string[];
  set?: string;
}

export interface CandidatePerformer {
  key: string; // normalized merge key
  slotId?: string; // identifier of the performance slot (shared by B2B partners)
  alias?: string; // collaborative project moniker (e.g. Subjohnics, Kx5)
  name: string;
  mbid?: string;
  days: string[];
  stages: string[];
  status: 'billed' | 'performed';
  billing?: Billing; // when every source that states a role agrees
  confidence: number; // 0..1, computed from sources
  // Sources that gave a full lineup for the edition without this act.
  missingFrom?: SourceType[];
  flagged: boolean; // low evidence, needs a look
  // From the lineup's own words ("A b2b B", "X DJ Set"); see actName.ts.
  set?: string;
  b2b?: string[]; // keys of the acts billed with it as a B2B
  schedule?: SetTime[]; // structured set times across sources (migration 0094)
  sources: CandidateSource[];
  // Surprise guests from setlist.fm (an API record: verified). Kept with the act when the lineup is confirmed.
  guests?: PerformanceGuest[];
}

export interface CandidateFacts {
  name?: string;
  startDate?: string;
  endDate?: string;
  venue?: string;
  city?: string;
  country?: string;
  sources: Record<string, FactClaim[]>;
}

export interface CandidateLineup {
  editionKey: string;
  cached: boolean;
  facts: CandidateFacts;
  performers: CandidatePerformer[];
  droppedCount: number; // names removed by blocklist or verification
}

export interface JobLogEntry {
  at: string;
  message: string;
}

export interface LookupJob {
  id: string;
  kind: 'lineup' | 'resolve_artists' | 'resolve_portraits';
  input: LookupInput;
  editionKey: string;
  status: JobStatus;
  stage: JobStage;
  attempts: number;
  nextAttemptAt?: string;
  waitingReason?: string;
  lastError?: string;
  pendingExtraction: string[]; // document ids still to extract
  discoveryDone: boolean;
  facts: Partial<EditionFacts>;
  candidate?: CandidateLineup;
  editionId?: string;
  eventId?: string; // the logged event this lookup was started from
  userId?: string; // the member who started it (multi-user mode)
  log: JobLogEntry[];
  createdAt: string;
  updatedAt: string;
}

export type SeriesKind = 'festival' | 'tour';

export type LogoTreatment = 'full_color' | 'mono_dark' | 'mono_light';

export interface LogoMeta {
  logoKey?: string | null;
  logoWidth?: number | null;
  logoHeight?: number | null;
  logoTreatment?: LogoTreatment | null;
}

export interface SeriesRecord {
  slug: string;
  name: string;
  kind?: SeriesKind;
  brand?: string;
  brandId?: string;
  // Optional headlining canonical artist keys for solo or co-headlined tours (migration 0087).
  artistKeys?: string[];
  // Optional series-specific logo override (migration 0103); falls back to brand logo at read time.
  logoKey?: string | null;
  logoWidth?: number | null;
  logoHeight?: number | null;
  logoTreatment?: LogoTreatment | null;
  // Brand logo carried on read for Manage UI inheritance display (read-only).
  brandLogoKey?: string | null;
  brandLogoWidth?: number | null;
  brandLogoHeight?: number | null;
  brandLogoTreatment?: LogoTreatment | null;
  // What sets this series apart inside its brand (0058): a place for a festival ("SoCal"), the tour name for a
  // tour ("Duality Tour"). Absent when the brand alone names it. The shown name is built by seriesDisplayName.
  qualifier?: string;
  city?: string;
  region?: string;
  country?: string;
  aliases?: string[];
  lineupUrl?: string; // learned from confirmed promoter sources
  clashfinderSlugs?: Record<string, string>; // year -> clashfinder event slug
  sourcePriority?: SourceType[]; // user override of trust order
}

export interface SeriesSummary extends SeriesRecord {
  editionCount: number;
}

export interface EditionWeekend {
  weekend: number;
  startDate: string;
  endDate?: string;
}

// A surprise guest who came out during this act's set (docs/specs/surprise-guests.md). A modifier on the host
// performance: never an act of its own, never counted as seeing the artist. artistKey is a canonical_artists key.
export interface PerformanceGuest {
  artistKey: string;
  name: string;
  verification: 'candidate' | 'verified';
  sources: CandidateSource[];
}

export interface EditionPerformance {
  slotId?: string; // identifier of the performance slot (shared by B2B partners)
  artistKey: string;
  alias?: string; // collaborative project moniker (e.g. Subjohnics, Kx5)
  name: string;
  mbid?: string;
  set?: string;
  b2b?: string[]; // partners in this B2B performance
  // Kept whole by you: a name with a splitting marker (" X ") that is one act. Never split.
  oneAct?: boolean;
  days: string[];
  stages: string[];
  schedule?: SetTime[]; // structured set times (migration 0094, performances.schedule)
  status: 'billed' | 'performed' | 'cancelled';
  billing?: Billing; // absent: no lead stated (filed under Artist)
  // Auto-verify status (docs/auto-verify-spec.md). Absent means verified: acts stored before migration 0052 are verified.
  verification?: 'candidate' | 'verified';
  confidence: number;
  sources: CandidateSource[];
  // Surprise guests on this set (migration 0085, performances.guests). Absent means none.
  guests?: PerformanceGuest[];
}

export interface Edition {
  id: string;
  key: string; // series_slug/year
  seriesSlug?: string;
  seriesName?: string;
  seriesBrand?: string;
  seriesBrandId?: string;
  seriesArtistKeys?: string[];
  seriesBrandArtistKeys?: string[];
  seriesQualifier?: string;
  seriesAliases?: string[];
  seriesKind?: SeriesKind;
  seriesCity?: string;
  seriesRegion?: string;
  seriesCountry?: string;
  year: number;
  name: string;
  // A short name for this one night when it has its own ("1000"), never a year or weekend (0058).
  // undefined keeps the stored value; an empty string clears it.
  subtitle?: string;
  startDate?: string;
  endDate?: string;
  venue?: string;
  city?: string;
  region?: string;
  country?: string;
  weekends?: EditionWeekend[];
  // 'confirmed' means 'verified'. Migration 0041 accepts both and converts nothing; a later step converts the
  // rows. It stays in the union so older code still compiles; read it as 'verified'.
  status: EditionStatus | 'confirmed';
  venueId?: string; // canonical_venues.id (0041)
  subjectKey?: string; // shared artist key for a headline show, series slug for a festival (0041)
  hasLineup?: boolean; // 0041
  performances: EditionPerformance[];
  confirmedAt?: string;
  updatedAt: string;
  // Admin-curated fact provenance (migration 0034): the owner's note for name, dates, venue, city.
  factSourceNote?: string;
  // One weather record shared by the edition's members (migration 0049). undefined keeps the stored value,
  // null clears it. See docs/archive/canonical-weather.md.
  weather?: EventWeather | null;
  // Shared Format (migration 0081, docs/specs/format-and-badges.md): a key from src/shared/formats.ts, how it was
  // filled, and house-rule keys. Same rule as weather: undefined keeps the stored value, null clears it.
  format?: string | null;
  formatReason?: FormatReason | null;
  houseRules?: string[] | null;
  // Announced but did not happen (0084). Same rule as weather: undefined keeps the stored value, null or false clears it.
  cancelled?: boolean | null;
  // Optional canonical headlining artist keys for standalone concerts (0102).
  // Same rule as weather/format: undefined keeps the stored value, null or [] clears it.
  artistKeys?: string[] | null;
  // Read-only resolved festival logo (series override ?? brand logo, 0103).
  logoKey?: string;
  logoWidth?: number;
  logoHeight?: number;
  logoTreatment?: LogoTreatment;
}

// How an edition's Format was filled: who or what, why, from which inputs, and the page quote when one stated it.
export interface FormatReason {
  by: 'owner' | 'member' | 'name' | 'scale' | 'venue-label' | 'venue' | 'quote';
  reason: string;
  inputs?: string[];
  quote?: string;
  url?: string;
}

export type EditionHeader = Omit<Edition, 'performances'>;

export interface EditionArtistRef {
  editionId: string;
  artistKey: string;
  name: string;
  status: EditionPerformance['status'];
}

export interface SourceStat {
  sourceType: SourceType;
  scope: string; // series slug or '*'
  accepted: number;
  rejected: number;
}

export interface Correction {
  id: string;
  editionKey: string;
  kind: 'rejected' | 'renamed' | 'added';
  original?: string;
  corrected?: string;
  sourceTypes: SourceType[];
  sourceUrls: string[];
  createdAt: string;
}

export interface BlocklistEntry {
  domain: string; // '*' for global
  normalized: string;
  rejections: number;
  reason?: string;
}

export interface ExtractionExample {
  domain: string;
  excerpt: string;
  names: string[];
  createdAt: string;
}

export interface QuotaUsage {
  key: string; // provider:model:window
  used: number;
  exhaustedUntil?: string;
}

export interface ArtistIdentity {
  key: string;
  name: string;
  mbid?: string;
  resolvedAt?: string;
  alterEgoOf?: string;
}

export type PortraitStatus = 'ready' | 'missing' | 'failed' | 'suppressed';
export type PortraitSource = 'spotify' | 'manual' | 'none';

export interface ArtistPortrait {
  artistKey: string;
  mbid?: string;
  portraitStatus: PortraitStatus;
  portraitKey?: string;
  portraitKey96?: string;
  portraitSource?: PortraitSource;
  spotifyId?: string;
  portraitLocked: boolean;
  portraitFetchedAt?: string;
  portraitError?: string;
  sourceUrl?: string;
  width?: number;
  height?: number;
  mime?: string;
  retryAfter?: string;
  // Large variant (migration 0076, docs/specs/artist-photo-showcase.md §1).
  portraitKeyLg?: string;
  // Short side of the stored large variant; 0 marks "checked, no large image exists".
  lgWidth?: number;
  // Owner marked this portrait as not a photo: never shown large.
  portraitKeepSmall?: boolean;
  updatedAt: string;
}

export interface PortraitHealthCounts {
  eligibleWithMbid: number;
  ready: number;
  missing: number;
  failed: number;
  suppressed: number;
  manual: number;
  unfetched: number;
}

// Shared occurrences (migrations 0041 and 0042; not used by code yet) ----------------------------------

export type EditionStatus = 'draft' | 'provisional' | 'verified';

export interface CanonicalVenue {
  id: string;
  name: string;
  city?: string;
  region?: string;
  country?: string;
  defaultFormat?: string; // key from src/shared/formats.ts (0086)
  setting?: Setting; // 'indoor' | 'outdoor' | 'rooftop' | 'water' (0086)
  createdAt: string;
}

export interface VenueFormatInfo {
  id: string;
  defaultFormat?: string;
  setting?: Setting;
}

export interface VenueAlias {
  venueId: string;
  aliasNormalized: string;
  source?: string;
  externalId?: string;
}

export interface EditionExternalId {
  editionId: string;
  source: string;
  externalId: string;
}

// One recorded change to a shared edition; append-only, only undoneAt is ever set later.
export interface EditionChange {
  id: string;
  editionId: string;
  at: string;
  actor: string;
  reason?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  undoneAt?: string;
}

// Inferred values for a shared edition. The rules are in docs/specs/inferred-values.md.
export type InferenceField = 'startDate' | 'endDate' | 'venue' | 'city' | 'region' | 'country';
// Fields that are about one act on the edition, not the edition row. Such a row carries a subject (the artist key).
export type InferenceSubjectField = 'billing';
export type InferenceStatus = 'active' | 'confirmed' | 'replaced' | 'rejected';
export type InferenceInput =
  | { kind: 'source'; url: string; quote: string }
  | { kind: 'record'; table: string; id: string }
  | { kind: 'inference'; id: string };
export interface EditionInference {
  id: string;
  editionId: string;
  field: InferenceField | InferenceSubjectField;
  subject?: string; // the performance's artist key, for a billing row
  value: unknown;
  reason: string;
  rule: string;
  inputs: InferenceInput[];
  parents: string[];
  status: InferenceStatus;
  actor: string;
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolvedReason?: string;
}
export type NewEditionInference = Omit<EditionInference, 'id' | 'status' | 'createdAt' | 'resolvedAt' | 'resolvedBy' | 'resolvedReason'>;

// A member's Verify tap on an active inferred value (docs/specs/inferred-values.md). Holds no personal fields.
export interface InferenceVote {
  id: string;
  inferenceId: string;
  memberId: string;
  createdAt: string;
}

export type ReviewQueueKind = 'override' | 'merge_suggestion' | 'provisional' | 'formatting' | 'failed_lookup' | 'lineup_proposal' | 'tour_stop' | 'group_project' | 'format_suggestion';

// Payloads hold edition facts and field names only, never personal fields.
export interface ReviewQueueItem {
  id: string;
  kind: ReviewQueueKind;
  editionId?: string;
  eventId?: string;
  payload: Record<string, unknown>;
  status: string; // 'open' by default
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
}

// logged_events.captured: the shared-fact fields as first typed or imported. Written once.
export interface CapturedFields {
  name?: string;
  year?: number | null;
  month?: number | null;
  start_date?: string | null;
  end_date?: string | null;
  venue?: string | null;
  city?: string | null;
  region?: string | null;
  country?: string | null;
}

// logged_events.overrides: the fields the person changed while linked to an edition.
export type EventOverrides = Partial<CapturedFields>;

// Optional extra columns of logged_events (0041), for the shared-occurrence store methods.
export interface LoggedEventInheritance {
  captured?: CapturedFields | null;
  overrides?: EventOverrides;
}

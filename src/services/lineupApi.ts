import type { VenueLocation, VenueLocationResult } from '../server/canon/venueLocation';
import type { DetailsLookupDiagnostics, DetailsPasteDiagnostics, ResolutionOrigin } from '../server/events/details';

export type { DetailsLookupDiagnostics, DetailsPasteDiagnostics, ResolutionOrigin };

const detailsDiagnosticsCache = new Map<string, DetailsLookupDiagnostics | DetailsPasteDiagnostics>();
const pendingPickOrigins = new Map<string, ResolutionOrigin>();

function rememberDiagnostics(checkedAt: string | undefined, diagnostics: DetailsLookupDiagnostics | DetailsPasteDiagnostics | undefined): void {
  if (!checkedAt || !diagnostics) return;
  if (detailsDiagnosticsCache.size >= 50) {
    const oldest = detailsDiagnosticsCache.keys().next().value;
    if (oldest !== undefined) detailsDiagnosticsCache.delete(oldest);
  }
  detailsDiagnosticsCache.set(checkedAt, diagnostics);
}

export function getDetailsDiagnostics(checkedAt?: string): DetailsLookupDiagnostics | DetailsPasteDiagnostics | null {
  if (!checkedAt) return null;
  return detailsDiagnosticsCache.get(checkedAt) ?? null;
}

export function setCandidateResolutionOrigin(candidateId: string, origin: ResolutionOrigin): void {
  if (pendingPickOrigins.size >= 100) {
    const oldest = pendingPickOrigins.keys().next().value;
    if (oldest !== undefined) pendingPickOrigins.delete(oldest);
  }
  pendingPickOrigins.set(candidateId, origin);
}
import type { CleanupResult } from '../server/entities/seriesCleanup';
import type { SeriesHealthIssue } from '../server/entities/seriesHealth';
import type { VenueFillPlan, VenueFillResult } from '../server/canon/venueFill';
import type { ArtistCleanupReport, ArtistCleanupRow } from '../server/entities/artistCleanupCsv';
import type { SameArtistKind, SameArtistRow } from '../server/entities/sameArtist';
import type {
  ArtistPortrait,
  Edition,
  EditionInference,
  EditionWeekend,
  InferenceField,
  LookupJob,
  PortraitHealthCounts,
  PortraitSource,
  PortraitStatus,
  SeriesKind,
  SeriesRecord,
  SeriesSummary,
  SourceType,
} from '../server/lineup/types';
import type { InferredField } from '../server/canon/inferences';
import type { InferredBilling } from '../server/canon/inferredBilling';
import type { ShareSettings } from '../server/share/types';
import type { NameIndex } from '../server/entities/link';
import { norm } from './listImport';
import type { Entity, EntityAlias, EntityLink, HistoryEntry, LinkRole } from '../server/entities/types';
import type { ConfirmRequest } from '../server/lineup/learning';
import type { CanonicalConfirmInput, CanonicalDiff } from '../server/lineup/canonicalIngest';
import type { ArtistAppearance, ArtistChangeImpact, CanonicalArtistRecord, CanonicalEditionSummary, CanonicalOperation } from '../server/entities/canonicalManage';
import type { EditionSuggestion, MergeSummary } from '../server/lineup/store/types';
import type { BundleApplyPayload, DetailCandidate, EventDetails, EventField, EventWeather, LineupSummary, LoggedEvent } from '../server/events/types';
import type { EventPatch } from '../server/events/service';
import type { ActivityEntry } from '../server/events/activityLog';
import type { EmailImport, MergeField } from '../server/events/email/types';
import type { TicketFacts } from '../server/events/email/ticketFacts';
import type { ArtistSuggestion } from '../server/events/artists';
import type { LineupFacts } from '../server/events/scale';
import type { CityPoint, PlaceGuess } from '../server/events/place';
import type { GenreVocabCsvPreview, GenreVocabCsvRow } from '../server/events/genreVocabCsv';
import type { GenreRelationsCsvPreview, GenreRelationsCsvRow } from '../server/events/genreRelationsCsv';
import type { LineupLinksPreview } from '../server/events/genreRoutes';
import type { ArtistOrbit, ArtistOrbitChange } from '../server/events/artistOrbits';
import type { OrbitsCsvPreview } from '../server/events/artistOrbitsCsv';
import type { ArtistGenres, GenreCollision, GenreMapEntry, GenreRelationType, GenreVocabChange, GenreVocabulary, KnownGenre } from '../server/events/genreTypes';
import type { GenreMergePlan } from '../server/events/genreVocabularyManage';
import type { MilestoneSaved, Prefs, TipsSaved } from '../server/auth/prefs';
import type { ArtistPortraitView, MemberPortraitsResponse } from '../server/portraits/memberRoutes';
import { dehydrateBody, hydrateEvent, type PeopleBook, type PeopleServer } from './vaultPeople';
import { allowedInSample, reportBlockedWrite, sampleSource, SAMPLE_WRITE_MESSAGE, SampleRefused, type SampleSource } from './sampleMode';
import { applyEventMutationToCache, clientApiCache, invalidatedPrefixesFor, persistentTtlFor } from './clientCache';

export type {
  ArtistPortrait,
  ArtistPortraitView,
  MemberPortraitsResponse,
  PortraitHealthCounts,
  PortraitSource,
  PortraitStatus,
  EditionSuggestion,
  EditionWeekend,
  CanonicalEditionSummary,
  SeriesKind,
  SeriesRecord,
  SeriesSummary,
  MergeSummary,
  LookupJob,
  Edition,
  ConfirmRequest,
  LoggedEvent,
  LineupSummary,
  DetailCandidate,
  EventDetails,
  EventField,
  EventPatch,
  EmailImport,
  ArtistSuggestion,
  LineupFacts,
  PlaceGuess,
};

export interface ReaderCallSummary {
  createdAt: string;
  feature: string;
  provider: string;
  model: string;
  outcome: string;
  reason: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  estCostUsd: number | null;
}

// Present only when a reader is configured. Spend, caps, log failures and recent are owner only.
export interface ReaderStatus {
  provider: string;
  model: string;
  thinkingLevel: string;
  enabled: boolean;
  breaker: { open: boolean; until?: string; failures: number };
  callsToday: number;
  callsMonth: number;
  spendTodayUsd?: number;
  spendMonthUsd?: number;
  caps?: { dayUsd: number; monthUsd: number; perJob: number; inputChars: number; outputTokens: number };
  logWriteFailuresToday?: number;
  recent?: ReaderCallSummary[];
}

export interface FinderReadoutRow {
  finder: string;
  runs: number;
  hits: number;
  empty: number;
  failures: number;
  successRate: number | null;
  medianMs: number | null;
}

export interface LineupStatus {
  store: 'file' | 'supabase';
  sources: Array<{ id: SourceType; enabled: boolean }>;
  gemini: { model: string; discovery: boolean } | null;
  quota: { used: number; limit: number; exhaustedUntil?: string } | null;
  reader?: ReaderStatus;
}

// With a vault on, the people who went travel as encrypted records. While the
// page has the vault, names in outgoing events become person ids and incoming
// events get their names back; without the keys the people are left out and
// the event is marked (see services/vaultPeople.ts). Set by VaultProvider.
let peopleHooks: { book: PeopleBook | null } | null = null;
export const setPeopleHooks = (hooks: { book: PeopleBook | null } | null): void => {
  peopleHooks = hooks;
};

async function outgoing(init?: RequestInit): Promise<RequestInit | undefined> {
  if (!peopleHooks || typeof init?.body !== 'string' || !init.body.includes('"companions"')) return init;
  const body = JSON.parse(init.body);
  for (const holder of [body, body?.patch, body?.event]) {
    if (holder && Array.isArray(holder.companions) && holder.companions.length) Object.assign(holder, await dehydrateBody(holder, peopleHooks.book));
  }
  return { ...init, body: JSON.stringify(body) };
}

function incoming<T>(data: T): T {
  if (!peopleHooks) return data;
  const walk = (v: any): any => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    if (typeof v.id === 'string' && Array.isArray(v.companions) && Array.isArray(v.personIds)) return hydrateEvent(v, peopleHooks!.book);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
  };
  return walk(data);
}

// In sample mode a call is answered from the sample and never sent to the server,
// except the two request-access calls a stranger may make. A write is refused and
// opens the sample explainer (the top-level fallback; every save control checks first too).
function answerFromSample<T>(sample: SampleSource, method: string, url: string): Promise<T> {
  if (method !== 'GET') {
    reportBlockedWrite();
    return Promise.reject(new SampleRefused(SAMPLE_WRITE_MESSAGE));
  }
  return Promise.resolve().then(() => sample.answer(url) as T);
}

const GET_CACHE_TTLS: ReadonlyArray<[string, number]> = [
  ['/api/artist-genres', 60_000],
  ['/api/entities/history', 45_000],
  ['/api/entities', 45_000],
  ['/api/me/prefs', 60_000],
  ['/api/me', 60_000],
  ['/api/imports', 30_000],
  ['/api/lineup/status', 15_000],
  ['/api/events', 15_000],
  ['/api/vault', 45_000],
  ['/api/collaborations', 45_000],
  ['/api/portraits', 60_000],
  ['/api/canon/venues/suggest', 30 * 60_000],
  ['/api/canon/artists/suggest', 30 * 60_000],
  ['/api/manage/canonical/artists', 60_000],
  ['/api/manage/canonical/places-and-venues', 15 * 60_000],
  ['/api/manage/needs-you', 30_000],
  ['/api/manage/canonical/portraits/health', 15_000],
];

const inFlightGets = new Map<string, Promise<unknown>>();

export function clearApiCache(): void {
  clientApiCache.clear();
  inFlightGets.clear();
  sharedVenueNames = undefined;
}

export function setApiCacheUserScope(scope: string | null): void {
  clientApiCache.setUserScope(scope);
  inFlightGets.clear();
  sharedVenueNames = undefined;
}

/**
 * Keeps `/api/entities` and `/api/entities/history` in clientApiCache aligned with
 * locally patched ManageView state so switching tabs does not re-download all entity tables.
 * Skipped when the people vault is active so decrypted person names are never persisted.
 */
export function syncManageCaches(
  nextData?: { entities: Entity[]; aliases: EntityAlias[]; links: EntityLink[]; duplicates: string[][] } | null,
  nextHistory?: HistoryEntry[] | null,
): void {
  if (peopleHooks) return;
  if (nextData) {
    clientApiCache.set('/api/entities', nextData, 45_000);
  }
  if (nextHistory) {
    clientApiCache.set('/api/entities/history', { history: nextHistory }, 45_000);
  }
}

function cacheTtlFor(url: string): number {
  const parsed = new URL(url, 'http://localhost');
  // Member & edition portrait reads are cacheable with or without query params (?editionId=, ?keys=).
  if (parsed.pathname === '/api/portraits') return 60_000;
  // Shared venue autocomplete list is cacheable with or without ?q= filter.
  if (parsed.pathname === '/api/canon/venues/suggest') return 30 * 60_000;
  if (parsed.pathname === '/api/canon/artists/suggest') return 30 * 60_000;
  if (parsed.search) return 0;
  for (const [path, ttl] of GET_CACHE_TTLS) {
    if (parsed.pathname === path) return ttl;
  }
  return 0;
}

async function request<T>(url: string, rawInit?: RequestInit): Promise<T> {
  const method = (rawInit?.method ?? 'GET').toUpperCase();
  const sample = sampleSource();
  if (sample && !allowedInSample(method, new URL(url, 'http://localhost').pathname)) return answerFromSample<T>(sample, method, url);

  const ttl = method === 'GET' && rawInit?.cache !== 'no-store' ? cacheTtlFor(url) : 0;
  const persistTtl = method === 'GET' && rawInit?.cache !== 'no-store' ? persistentTtlFor(url) : 0;
  if (ttl > 0 || persistTtl > 0) {
    const cachedRaw = clientApiCache.get(url);
    if (cachedRaw !== undefined) return incoming(cachedRaw) as T;
    if (!rawInit?.signal) {
      const pending = inFlightGets.get(url);
      if (pending) return pending as Promise<T>;
    }
  }

  const run = async (): Promise<T> => {
    const init = await outgoing(rawInit);
    const res = await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
    const data = await res.json().catch(() => ({}));
    // `retry`: the server says to wait a moment and call again.
    // `conflict`: a record that already has the name (Manage), to merge into.
    // `not_invited` (403): the signed-in email has no tracker here; sample mode shows it in the request banner (SampleBanner.tsx).
    if (!res.ok) {
      throw Object.assign(new Error(data.error || `Request failed with HTTP ${res.status}`), {
        status: res.status,
        retry: data.retry === true,
        conflict: data.conflict,
        code: data.code,
        email: data.email,
      });
    }
    if (method !== 'GET') {
      if (!applyEventMutationToCache(clientApiCache, url, method, init?.body, data)) {
        clientApiCache.invalidate(invalidatedPrefixesFor(url));
      }
    } else if (ttl > 0 || persistTtl > 0) {
      clientApiCache.set(url, data, ttl, persistTtl);
    }
    return incoming(data) as T;
  };

  if ((ttl > 0 || persistTtl > 0) && !rawInit?.signal) {
    const p = run().finally(() => {
      if (inFlightGets.get(url) === p) inFlightGets.delete(url);
    });
    inFlightGets.set(url, p);
    return p;
  }
  return run();
}

const post = (body?: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body ?? {}) });

// What the server did about research for an event just created: 'queued' (it is looking), 'pending' (the
// queue could not be reached; the event stays as typed). Absent: the server has no queue, so the browser asks.
const researchOutcome = new Map<string, 'queued' | 'pending'>();
export const takeResearchOutcome = (id: string): 'queued' | 'pending' | undefined => {
  const v = researchOutcome.get(id);
  researchOutcome.delete(id);
  return v;
};

// Your event log: capture and details (stage 1), lineup lookups (stage 2).
// An active inferred value for the owner's review (the edition it sits on, and its member votes).
export type ReviewInference = EditionInference & { editionName: string; votes: number };

export const eventsApi = {
  list: () =>
    request<{ events: LoggedEvent[]; lineups: Record<string, LineupSummary>; editions: Record<string, LineupFacts> }>('/api/events'),
  pollAll: (ids: string[]) =>
    request<{ jobs: LookupJob[]; pendingIds: string[] }>(
      ids.length ? `/api/events/poll?ids=${ids.map(encodeURIComponent).join(',')}` : '/api/events/poll',
    ),
  pollOne: (id: string) =>
    request<{ job: LookupJob | null; detailsStatus?: EventDetails['status'] }>(`/api/events/${encodeURIComponent(id)}/poll`),
  // The linked edition's shared Format and house rules. A member's change to a set Format comes back as proposed.
  setActSet: (eventId: string, body: { artistKey: string; slotId?: string; set: string | null }) =>
    request<{ personal: boolean; edition?: import('../server/lineup/types').Edition }>(`/api/events/${encodeURIComponent(eventId)}/set`, post(body)),
  setFormat: (eventId: string, body: { format?: string | null; houseRules?: string[] }) =>
    request<{ proposed: boolean; event?: LoggedEvent }>(`/api/events/${encodeURIComponent(eventId)}/format`, post(body)),
  verifyInference: (eventId: string, inferenceId: string) =>
    request<{ votes: number; verified: boolean }>(`/api/events/${encodeURIComponent(eventId)}/inferences/${encodeURIComponent(inferenceId)}/verify`, post({})),
  get: (id: string) =>
    request<{
      event: LoggedEvent;
      job: LookupJob | null;
      edition: Edition | null;
      suggestions: ArtistSuggestion[];
      inferred?: Partial<Record<InferenceField, InferredField>>;
      inferredBilling?: Record<string, InferredBilling>;
    }>(`/api/events/${id}`),
  // research: true (the capture bar) asks the server to research the new event from its queue. The answer is
  // remembered by event id (takeQueuedResearch). Imports leave it off and are never researched.
  create: (text: string, editionId?: string, research = false, weekend?: number) =>
    request<{ event: LoggedEvent; research?: 'queued' | 'pending' }>(
      '/api/events',
      post(
        editionId
          ? { text, editionId, ...(weekend !== undefined ? { weekend } : {}) }
          : research
            ? { text, research: true }
            : { text },
      ),
    ).then((r) => {
      if (r.research) researchOutcome.set(r.event.id, r.research);
      return r.event;
    }),
  dismissCanon: (id: string) =>
    request<{ event: LoggedEvent; research?: 'queued' | 'pending' }>(
      `/api/events/${encodeURIComponent(id)}/details/dismiss-canon`,
      post({}),
    ).then((r) => {
      if (r.research) researchOutcome.set(r.event.id, r.research);
      return r.event;
    }),
  update: (id: string, patch: EventPatch) =>
    request<{ event: LoggedEvent }>(`/api/events/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }).then((r) => r.event),
  remove: (id: string) => request<unknown>(`/api/events/${id}`, { method: 'DELETE' }),
  deleted: () => request<{ events: LoggedEvent[] }>('/api/events/deleted').then((r) => r.events),
  restore: (id: string) => request<unknown>(`/api/events/${id}/restore`, post()),
  erase: (id: string) => request<unknown>(`/api/events/${id}/erase`, post()),
  emptyTrash: () => request<{ removed: number }>('/api/events/trash/empty', post()).then((r) => r.removed),
  activity: (limit = 200) => request<{ activity: ActivityEntry[] }>(`/api/activity?limit=${limit}`).then((r) => r.activity),
  activityPage: (params: {
    limit?: number;
    offset?: number;
    action?: string;
    eventId?: string;
    sort?: 'desc' | 'asc';
    q?: string;
  } = {}) => {
    const p = new URLSearchParams();
    if (params.limit) p.set('limit', String(params.limit));
    if (params.offset) p.set('offset', String(params.offset));
    if (params.action && params.action !== 'all') p.set('action', params.action);
    if (params.eventId) p.set('eventId', params.eventId);
    if (params.sort) p.set('sort', params.sort);
    if (params.q?.trim()) p.set('q', params.q.trim());
    const qs = p.toString();
    return request<{ activity: ActivityEntry[]; total: number; hasMore: boolean }>(`/api/activity${qs ? `?${qs}` : ''}`);
  },
  // vaultLocked says whether this browser has the vault open; the server refuses sensitive rows while it is locked.
  undo: (id: string, vaultLocked: boolean) => request<unknown>(`/api/activity/${id}/undo`, post({ vaultLocked })),
  research: (id: string, useGemini = false, searchQuery?: string) =>
    request<{ event: LoggedEvent; diagnostics?: DetailsLookupDiagnostics }>(
      `/api/events/${id}/details`,
      post({ useGemini, ...(searchQuery?.trim() ? { searchQuery: searchQuery.trim() } : {}) }),
    ).then((r) => {
      rememberDiagnostics(r.event.details.checkedAt, r.diagnostics);
      return r.event;
    }),
  pasteDetails: (id: string, text: string) =>
    request<{ event: LoggedEvent; diagnostics?: DetailsPasteDiagnostics }>(`/api/events/${id}/details/paste`, post({ text })).then((r) => {
      rememberDiagnostics(r.event.details.checkedAt, r.diagnostics);
      return r.event;
    }),
  weather: (id: string) => request<{ event: LoggedEvent; note?: string }>(`/api/events/${id}/weather`, post()),
  // Detach from the shared edition (undoes an automatic link: docs/specs/series-sync.md).
  unlink: (id: string) => request<{ event: LoggedEvent }>(`/api/events/${encodeURIComponent(id)}/unlink`, post()).then((r) => r.event),
  // Clear explicit post-link overrides so the linked event inherits canonical edition/series values again.
  resetCanon: (id: string, fields?: string[]) =>
    request<{ event: LoggedEvent }>(`/api/events/${encodeURIComponent(id)}/reset-canon`, post(fields ? { fields } : {})).then((r) => r.event),
  // Change date: a date (saved on your event, and reviewed by the owner if it is not on the tour) or the other night.
  // The tour's other nights at the same place and year ("Different date").
  tourNights: (id: string) =>
    request<{ nights: { editionId: string; name: string; startDate: string; venue: string | null }[] }>(
      `/api/events/${encodeURIComponent(id)}/tour-nights`,
    ).then((r) => r.nights),
  changeDate: (id: string, body: { date?: string; editionId?: string }) =>
    request<{ event: LoggedEvent }>(`/api/events/${encodeURIComponent(id)}/change-date`, post(body)).then((r) => r.event),
  pick: (id: string, candidateId?: string, fields?: EventField[], resolutionOrigin?: ResolutionOrigin, bundle?: BundleApplyPayload) => {
    const origin = resolutionOrigin ?? (candidateId ? pendingPickOrigins.get(candidateId) : undefined);
    if (candidateId) pendingPickOrigins.delete(candidateId);
    return request<{ event: LoggedEvent }>(
      `/api/events/${id}/details/pick`,
      post({
        candidateId,
        fields,
        ...(origin ? { resolutionOrigin: origin } : {}),
        ...(bundle ?? {}),
      }),
    ).then((r) => r.event);
  },
  // "Keep mine" (Stage 5.3): removes the "Did you mean?" near matches and changes nothing else.
  keepMine: (id: string) => request<{ event: LoggedEvent }>(`/api/events/${id}/details/pick`, post({ keepMine: true })).then((r) => r.event),
  nameArtists: (id: string) =>
    request<{ suggestions: ArtistSuggestion[] }>(`/api/events/${id}/name-artists`).then((r) => r.suggestions),
  titleArtists: (ids: string[]) =>
    request<{ suggestions: Record<string, ArtistSuggestion[]> }>('/api/events/name-artists', post({ ids })).then((r) => r.suggestions),
  findLineups: (ids: string[]) =>
    request<{ started: string[]; skipped: Array<{ id: string; reason: string }> }>('/api/events/lineups', post({ ids })),
  findLineup: (id: string, lineupUrl?: string, replaceConfirmed?: boolean) =>
    request<{ event: LoggedEvent; job: LookupJob }>(`/api/events/${id}/lineup`, post({ lineupUrl, replaceConfirmed: replaceConfirmed || undefined })),
  // Owner only: a set-times page pasted with its link (docs/specs/pasted-set-times.md).
  pasteSetTimes: (id: string, url: string, text: string) =>
    request<{ event: LoggedEvent; job: LookupJob }>(`/api/events/${id}/lineup/paste`, post({ url, text })),
  lineupVersions: (id: string) =>
    request<{ versions: Array<{ slug: string; name: string; startDate?: string; lastEdit?: string; edits?: number; numActs?: number; url: string }> }>(
      `/api/events/${id}/lineup/versions`,
    ).then((r) => r.versions),
  cities: (q: string) => request<{ cities: string[] }>(`/api/places/cities?q=${encodeURIComponent(q)}`).then((r) => r.cities),
  placeGuess: (place: { city: string; region?: string; country?: string }) =>
    request<{ guess: PlaceGuess | null; note?: string }>(
      `/api/places/guess?${new URLSearchParams(Object.entries(place).filter((kv): kv is [string, string] => Boolean(kv[1])))}`,
    ),
  cityPoint: (city: string, country?: string) =>
    request<{ point: CityPoint | null }>(
      `/api/places/point?city=${encodeURIComponent(city)}${country ? `&country=${encodeURIComponent(country)}` : ''}`,
    ).then((r) => r.point),
};

// Canonical editions matching the capture line's name. Read-only; the caller handles errors.
// A tour night offered on the capture bar (docs/specs/tour-ingestion-v1.md). A choice only: nothing links until picked.
export interface TourStopSuggestion {
  editionId: string;
  name: string;
  startDate?: string;
  endDate?: string;
  venue?: string;
  city?: string;
  region?: string;
  country?: string;
  seriesSlug?: string;
  placeScore: number;
}

export interface EditionSuggestions {
  editions: EditionSuggestion[];
  tourStops: TourStopSuggestion[];
  nearbyTourStops: TourStopSuggestion[];
}

export const suggestEditions = (q: string, signal?: AbortSignal): Promise<EditionSuggestions> =>
  request<{ editions: EditionSuggestion[]; tourStops?: TourStopSuggestion[]; nearbyTourStops?: TourStopSuggestion[] }>(
    `/api/editions/suggest?q=${encodeURIComponent(q)}`,
    signal ? { signal } : undefined,
  ).then((r) => ({ editions: r.editions, tourStops: r.tourStops ?? [], nearbyTourStops: r.nearbyTourStops ?? [] }));

// "Check email": whether Gmail is connected and how far your mail was read.
export interface EmailScanStatus {
  configured: boolean;
  connected: boolean;
  account?: string;
  scannedThrough?: string;
  lastCheckedAt?: string;
  clientId?: string; // for the browser scan's Google sign-in
  browserCursors?: { streamA?: string; streamB?: string };
}

export interface EmailScanStep {
  read: number;
  skipped: number;
  remaining: number;
  added: number;
  scannedThrough?: string;
  lastCheckedAt?: string;
}

// Ticket emails waiting for your review (stage 1 from email).
export const importsApi = {
  scanStatus: () => request<EmailScanStatus>('/api/imports/scan'),
  scan: () => request<EmailScanStep>('/api/imports/scan', post()),
  // The browser scan's shows; cursors only when the watermark should move.
  proposals: (body: { proposals: unknown[]; messages: unknown[]; updatedCursors?: { streamA?: string; streamB?: string } }) =>
    request<{ changed: number; added: number; cursorsSaved: boolean }>('/api/imports/proposals', post(body)),
  list: () => request<{ imports: EmailImport[] }>('/api/imports').then((r) => r.imports),
  // Seller, order last 4 and tickets of the email an event came from or was merged into.
  facts: (eventId: string) =>
    request<{ facts: TicketFacts | null }>(`/api/imports/facts/${encodeURIComponent(eventId)}`).then((r) => r.facts),
  add: (ids: string[]) => request<{ events: LoggedEvent[]; imports: EmailImport[] }>('/api/imports/add', post({ ids })),
  skip: (ids: string[], restore = false) =>
    request<{ imports: EmailImport[] }>('/api/imports/skip', post({ ids, restore })).then((r) => r.imports),
  // "Same as one of mine": fills only the event's empty fields; yours are kept.
  merge: (id: string, eventId: string) =>
    request<{ event: LoggedEvent; import: EmailImport; filled: MergeField[]; kept: Array<{ field: MergeField; yours: string; email: string }> }>(
      '/api/imports/merge',
      post({ id, eventId }),
    ),
  unmerge: (id: string) => request<{ event?: LoggedEvent; import: EmailImport }>('/api/imports/unmerge', post({ id })),
};

// "Sync with Google Sheets" in the Table view.
export interface LinkedSheetView {
  id: string;
  title: string;
  tab: string;
  url: string;
  linkedAt: string;
  syncedAt?: string;
}

export interface SheetsStatus {
  configured: boolean;
  // A member's sheets use the narrow drive.file scope: make a new sheet or
  // choose one in Google's picker (picker is true when the server has its keys).
  member?: boolean;
  picker?: boolean;
  connected: boolean;
  account?: string;
  sheet?: LinkedSheetView;
}

export type SheetCellValue = string | number | boolean;

export const sheetsApi = {
  status: () => request<SheetsStatus>('/api/sheets'),
  link: (url: string) => request<{ sheet: LinkedSheetView }>('/api/sheets/link', post({ url })).then((r) => r.sheet),
  create: () => request<{ sheet: LinkedSheetView }>('/api/sheets/link', post({ create: true })).then((r) => r.sheet),
  linkPicked: (pickedId: string) => request<{ sheet: LinkedSheetView }>('/api/sheets/link', post({ pickedId })).then((r) => r.sheet),
  pickerInfo: () => request<{ accessToken: string; apiKey: string; appId: string }>('/api/sheets/picker'),
  unlink: () => request<unknown>('/api/sheets/unlink', post()),
  disconnect: () => request<unknown>('/api/sheets/disconnect', post()),
  read: () =>
    request<{ values: SheetCellValue[][]; version: string; base?: Array<Array<SheetCellValue | null>>; sheet: LinkedSheetView }>('/api/sheets/values'),
  write: (rows: Array<Array<string | number | null>>, version: string) =>
    request<{ sheet: LinkedSheetView }>('/api/sheets/values', { method: 'PUT', body: JSON.stringify({ rows, version }) }).then((r) => r.sheet),
};

// The share page's link and settings (src/server/share/). The code comes
// back only when a link is made.
export interface ShareLinkView {
  id: string;
  createdAt: string;
  settings: ShareSettings;
  /** A link preview image is stored (settings.previewPhotos on and the card uploaded). */
  previewReady?: boolean;
}
export const shareApi = {
  status: () => request<{ link: ShareLinkView | null }>('/api/share').then((r) => r.link),
  create: (settings: ShareSettings) => request<{ link: ShareLinkView; code: string }>('/api/share', post({ settings })),
  update: (settings: ShareSettings) =>
    request<{ link: ShareLinkView }>('/api/share/settings', { method: 'PUT', body: JSON.stringify({ settings }) }).then((r) => r.link),
  turnOff: () => request<unknown>('/api/share', { method: 'DELETE' }),
  // The link preview image (the Most seen card drawn in the browser), PNG or JPEG under 1 MB.
  uploadCard: (image: Blob) =>
    request<{ link: ShareLinkView }>('/api/share/card', { method: 'PUT', body: image, headers: { 'Content-Type': image.type } }).then((r) => r.link),
  previewUrl: '/api/share/preview',
};

export interface MemberRow {
  email: string;
  role: 'owner' | 'member';
  joined: boolean;
  blocked?: boolean;
  invitedAt: string;
}
// Who is signed in, and (owner only, multi-user) the invite list.
export const meApi = {
  get: () =>
    request<{ multiUser: boolean; role: 'owner' | 'member'; email: string | null; noticeAccepted?: boolean; pendingRequests?: number }>('/api/me'),
  acceptNotice: () => request<unknown>('/api/me/notice', post()),
};

// Home tips and the milestone mark, kept on the account (src/server/auth/prefs.ts).
export const prefsApi = {
  get: () => request<Prefs>('/api/me/prefs'),
  saveTips: (tips: TipsSaved) => request<Prefs>('/api/me/prefs', { method: 'PUT', body: JSON.stringify({ tips }) }),
  saveMilestone: (milestone: Partial<MilestoneSaved>) => request<Prefs>('/api/me/prefs', { method: 'PUT', body: JSON.stringify({ milestone }) }),
};
export interface EmailPrefsView {
  email: string;
  optedOut: boolean;
  optedOutAt: string | null;
  configured: boolean;
}
export const emailPrefsApi = {
  get: () => request<EmailPrefsView>('/api/me/email-prefs'),
  setOptOut: (optedOut: boolean) =>
    request<EmailPrefsView>('/api/me/email-prefs', { method: 'PUT', body: JSON.stringify({ optedOut }) }),
};

export const membersApi = {
  list: () => request<{ members: MemberRow[] }>('/api/members').then((r) => r.members),
  invite: (email: string, opts?: { sendEmail?: boolean; resend?: boolean }) =>
    request<{ ok: boolean; emailSent?: boolean; emailReason?: string }>('/api/members', post({ email, ...opts })),
  // Deletes the member's account and data. The server wants the email again as `confirm`.
  remove: (email: string) => request<unknown>(`/api/members/${encodeURIComponent(email)}`, { method: 'DELETE', body: JSON.stringify({ confirm: email }) }),
  // Whether the event research batch also runs for accepted members. Off by default.
  researchBatch: () => request<{ on: boolean }>('/api/members/research-batch'),
  setResearchBatch: (on: boolean) => request<{ on: boolean }>('/api/members/research-batch', { method: 'PUT', body: JSON.stringify({ on }) }),
};

// Request access (ARCHITECTURE.md "Request access"). The owner's list, settings and status changes.
export type RequestStatus = 'pending' | 'accepted' | 'declined' | 'left';
export interface AccessRequestRow {
  email: string;
  status: RequestStatus;
  source: 'requested' | 'invited' | 'blocked';
  requestedAt: string;
  statusChangedAt: string;
  hasAccount: boolean;
  blocked: boolean;
}
export interface RequestSettings {
  paused: boolean;
  cap: number;
}
export const accessRequestsApi = {
  // A signed-in stranger: their own state, and the ask itself.
  mine: () => request<{ state: 'none' | 'sent' | 'closed' }>('/api/access-requests/mine'),
  ask: () => request<{ state: 'sent' | 'closed' }>('/api/access-requests', post()),
  list: () => request<{ requests: AccessRequestRow[]; settings: RequestSettings; pending: number }>('/api/access-requests'),
  setStatus: (email: string, to: 'pending' | 'accepted' | 'declined', opts?: { sendEmail?: boolean }) =>
    request<{ ok: boolean; emailSent?: boolean; emailReason?: string }>(`/api/access-requests/${encodeURIComponent(email)}`, {
      method: 'PUT',
      body: JSON.stringify({ to, ...opts }),
    }),
  saveSettings: (patch: Partial<RequestSettings>) =>
    request<{ settings: RequestSettings }>('/api/access-requests/settings', { method: 'PUT', body: JSON.stringify(patch) }),
};

import type { VaultMaterial } from './vault';
// The vault's wrapped key material (multi-user). The server never sees a key.
export const vaultApi = {
  get: () => request<{ state: 'plaintext' | 'encrypted'; material: VaultMaterial | null }>('/api/vault'),
  turnOn: (material: VaultMaterial) => request<unknown>('/api/vault', { method: 'PUT', body: JSON.stringify({ material }) }),
  rewrap: (material: VaultMaterial) => request<unknown>('/api/vault/rewrap', post({ material })),
};
export const peopleApi: PeopleServer = {
  list: () => request('/api/people'),
  put: (id, body) => request(`/api/people/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  merge: (id, into) => request(`/api/people/${id}/merge`, post({ into })),
  convert: (id, to) => request(`/api/people/${id}/convert`, post({ to })),
  finish: () => request('/api/people/finish', post()),
};
export const accountApi = {
  exportUrl: '/api/account/export',
  remove: (confirm: string) => request<unknown>('/api/account', { method: 'DELETE', body: JSON.stringify({ confirm }) }),
};

// Artist orbits (docs/specs/genre-taxonomy-release-3.md section 4). The owner's CSV: the file replaces the whole set.
export const orbitsApi = {
  // The orbits a member may see (the owner's list also carries the recent changes, which are not read here).
  list: () => request<{ orbits: ArtistOrbit[] }>('/api/artist-orbits').then((r) => r.orbits),
  // The CSV text of the orbits as they are stored (the browser downloads it).
  csvExport: async (): Promise<string> => {
    const init = await outgoing();
    const res = await fetch('/api/artist-orbits/csv', init);
    if (!res.ok) throw new Error(`Request failed with HTTP ${res.status}`);
    return res.text();
  },
  csvPreview: (csv: string) => request<OrbitsCsvPreview>('/api/artist-orbits/csv/preview', post({ csv })),
  csvApply: (csv: string) => request<{ change: ArtistOrbitChange | null }>('/api/artist-orbits/csv/apply', post({ csv })).then((r) => r.change),
  // Takes back one orbit change (the change id from csvApply).
  undo: (id: string) => request<{ change: ArtistOrbitChange }>(`/api/artist-orbits/undo/${encodeURIComponent(id)}`, post()).then((r) => r.change),
};

// Genres of the acts you saw: the music-story file, then MusicBrainz on request.
// What GET /api/artist-genres returns. The change log and the collisions come
// only to the owner.
export interface GenresList {
  genres: ArtistGenres[];
  hasMap: boolean;
  known: KnownGenre[];
  csvUndo: { at: string; count: number } | null;
  vocabulary: GenreVocabulary;
  map: GenreMapEntry[];
  vocabularyChanges?: GenreVocabChange[];
  collisions?: GenreCollision[];
}

const vocabWrite = (operation: string, body: Record<string, unknown>) =>
  request<{ change: GenreVocabChange }>(`/api/artist-genres/vocabulary/${operation}`, post(body)).then((r) => r.change);

export const genresApi = {
  list: () => request<GenresList>('/api/artist-genres'),
  // The owner's genre vocabulary (docs/archive/genre-vocabulary.md section 6).
  // Each write returns the change it recorded, which undoVocabulary takes back.
  // family is a family's key ('family:house') or name; a new genre goes in it (genre-taxonomy-phase-a.md section 6).
  createGenre: (name: string, parent?: string | null, family?: string | null) => vocabWrite('create', { name, parent, family }),
  renameGenre: (genre: string, name: string) => vocabWrite('rename', { genre, name }),
  addGenreAlias: (genre: string, alias: string) => vocabWrite('alias-add', { genre, alias }),
  removeGenreAlias: (genre: string, alias: string) => vocabWrite('alias-remove', { genre, alias }),
  // null clears the owner's group: it comes from the genre map again.
  setGenreParent: (genre: string, parent: string | null) => vocabWrite('parent', { genre, parent }),
  // null or '' clears the family: the genre is "Not grouped" (genre-taxonomy-phase-a.md section 6).
  setGenreFamily: (genre: string, family: string | null) => vocabWrite('family', { genre, family }),
  // A link's strength is above 0 and up to 1. A secondary family's target is a family key; the others take a genre key.
  addGenreRelation: (source: string, target: string, type: GenreRelationType, weight: number) =>
    vocabWrite('relation-add', { source, target, type, weight }),
  removeGenreRelation: (source: string, target: string, type: GenreRelationType) =>
    vocabWrite('relation-remove', { source, target, type }),
  setGenreRelationWeight: (source: string, target: string, type: GenreRelationType, weight: number) =>
    vocabWrite('relation-weight', { source, target, type, weight }),
  addGenreUmbrella: (genre: string, umbrella: string) => vocabWrite('umbrella-add', { genre, umbrella }),
  removeGenreUmbrella: (genre: string, umbrella: string) => vocabWrite('umbrella-remove', { genre, umbrella }),
  pickGenreSpelling: (key: string, spelling: string) => vocabWrite('spelling', { key, spelling }),
  previewGenreMerge: (drop: string, keep: string) =>
    request<{ plan: GenreMergePlan }>('/api/artist-genres/vocabulary/merge-preview', post({ drop, keep })).then((r) => r.plan),
  mergeGenres: (drop: string, keep: string) =>
    request<{ plan: GenreMergePlan; change: GenreVocabChange }>('/api/artist-genres/vocabulary/merge', post({ drop, keep })),
  undoVocabulary: (id: string) =>
    request<{ change: GenreVocabChange }>(`/api/artist-genres/vocabulary/undo/${encodeURIComponent(id)}`, post()).then((r) => r.change),
  vocabCsvPreview: (rows: GenreVocabCsvRow[]) =>
    request<{ preview: GenreVocabCsvPreview }>('/api/artist-genres/vocabulary/csv/preview', post({ rows })).then((r) => r.preview),
  vocabCsvApply: (rows: GenreVocabCsvRow[]) =>
    request<{ preview: GenreVocabCsvPreview; change: GenreVocabChange | null }>('/api/artist-genres/vocabulary/csv/apply', post({ rows })),
  relationsCsvPreview: (rows: GenreRelationsCsvRow[]) =>
    request<{ preview: GenreRelationsCsvPreview }>('/api/artist-genres/relations/csv/preview', post({ rows })).then((r) => r.preview),
  relationsCsvApply: (rows: GenreRelationsCsvRow[]) =>
    request<{ preview: GenreRelationsCsvPreview; change: GenreVocabChange | null }>('/api/artist-genres/relations/csv/apply', post({ rows })),
  // Bill links (genre taxonomy release 3, section 7): the owner previews, then applies, learned links.
  previewLineupLinks: () =>
    request<{ preview: LineupLinksPreview }>('/api/artist-genres/relations/lineup/preview', post()).then((r) => r.preview),
  applyLineupLinks: () =>
    request<{ preview: LineupLinksPreview; change: GenreVocabChange | null }>('/api/artist-genres/relations/lineup/apply', post()),
  // The CSV text of the acts you can give genres (the browser downloads it).
  csvExport: async (): Promise<string> => {
    const init = await outgoing();
    const res = await fetch('/api/artist-genres/csv/export', init);
    if (!res.ok) throw new Error(`Request failed with HTTP ${res.status}`);
    return res.text();
  },
  csvPreview: (rows: unknown[]) =>
    request<{ changes: unknown[]; skipped: Array<{ line: number; name: string; reason: string }> }>('/api/artist-genres/csv/preview', post({ rows })),
  csvApply: (rows: unknown[], overwrite: string[]) =>
    request<{ saved: number; skipped: Array<{ line: number; name: string; reason: string }>; batchId: string | null }>(
      '/api/artist-genres/csv/apply',
      post({ rows, overwrite }),
    ),
  csvUndo: () => request<{ restored: number; leftAlone: string[] }>('/api/artist-genres/csv/undo', post()),
  setOwn: (key: string, styles: string[]) =>
    request<{ row: ArtistGenres }>(`/api/artist-genres/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ styles }) }).then(
      (r) => r.row,
    ),
  resetOwn: (key: string) =>
    request<unknown>(`/api/artist-genres/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ reset: true }) }),
  undo: (key: string) =>
    request<{ restored: ArtistGenres | null; rows: ArtistGenres[] }>(`/api/artist-genres/${encodeURIComponent(key)}/undo`, post()),
  importMusicStory: (file: unknown) =>
    request<{ matched: number; seen: number; inFile: number; mapTags: number }>('/api/artist-genres/music-story', post(file)),
  musicBrainz: (keys: string[]) =>
    request<{ genres: ArtistGenres[] }>('/api/artist-genres/musicbrainz', post({ keys })).then((r) => r.genres),
  // The lineup of one of your events and the genre rows of its acts (GET /api/events/:id/lineup-genres). Reads only.
  getLineupGenres: (eventId: string) => request<LineupGenres>(`/api/events/${encodeURIComponent(eventId)}/lineup-genres`),
};

// One act on an event's lineup, as GET /api/events/:id/lineup-genres sends it.
export interface LineupGenresAct {
  key: string;
  name: string;
  alias?: string;
  stages: string[];
  days: string[];
  status?: 'billed' | 'performed'; // absent when no source stored one
  slotId?: string;
}

// What GET /api/events/:id/lineup-genres returns.
export interface LineupGenres {
  acts: LineupGenresAct[];
  genres: ArtistGenres[];
}

// The records behind your events' names (src/server/entities/).
// Manage: the records behind your events' names. Every change returns its
// history entry, which undo takes back.
// Manage with a vault on: a person whose name is encrypted is shown, renamed,
// merged and given AKAs through the people book (the server cannot read the
// name); everything else goes to the server as before.
const TOKEN = /^[0-9a-f]{64}$/;
const vaultPerson = (id: string) => peopleHooks?.book?.get(id);
const noEntry = (operation: HistoryEntry['operation'], summary: string, id: string, eventsChanged = false): HistoryEntry => ({
  id: '',
  operation,
  summary,
  sourceEntityId: id,
  entities: { before: [], after: [] },
  touched: [],
  aliases: { before: [], after: [] },
  links: { before: [], after: [] },
  events: [],
  createdAt: new Date().toISOString(),
  eventsChanged,
});

export function openPeople(data: { entities: Entity[]; aliases: EntityAlias[]; links: EntityLink[]; duplicates: string[][] }) {
  if (!data.entities.some((e) => e.kind === 'person' && e.nameEncrypted)) return data;
  const book = peopleHooks?.book ?? null;
  const entities = data.entities.map((e): Entity => {
    if (e.kind !== 'person' || !e.nameEncrypted) return e;
    const p = book?.get(e.id);
    if (!p) return { ...e, name: 'Locked person', nameNormalized: 'locked person', attrs: {} };
    const { first, last, note } = p.details;
    return { ...e, name: p.name, nameNormalized: norm(p.name), attrs: { ...(first ? { first } : {}), ...(last ? { last } : {}), ...(note ? { note } : {}) } };
  });
  const ids = new Set(entities.filter((e) => e.kind === 'person' && e.nameEncrypted).map((e) => e.id));
  const aliases = data.aliases.filter((a) => !(a.kind === 'person' && TOKEN.test(a.aliasNormalized) && ids.has(a.entityId)));
  for (const id of ids) for (const a of book?.get(id)?.details.aliases ?? []) aliases.push({ entityId: id, kind: 'person', aliasNormalized: norm(a) });
  return { ...data, entities, aliases };
}

const renameOnServer = (id: string, name: string) =>
  request<{ entry: HistoryEntry }>(`/api/entities/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }).then((r) => r.entry);
const updatePersonOnServer = (id: string, details: { first: string; last?: string; note?: string }) =>
  request<{ entry: HistoryEntry }>(`/api/entities/${id}/person`, { method: 'PATCH', body: JSON.stringify(details) }).then((r) => r.entry);

export const entitiesApi = {
  names: () => request<{ names: NameIndex }>('/api/entities/names').then((r) => r.names),
  list: () => request<{ entities: Entity[]; aliases: EntityAlias[]; links: EntityLink[]; duplicates: string[][] }>('/api/entities').then(openPeople),
  history: () => request<{ history: HistoryEntry[] }>('/api/entities/history').then((r) => r.history),
  // Data health: venues whose events use more than one city, and look-alikes.
  health: () =>
    request<{ venuePlaces: Array<{ venueId: string; places: Array<{ placeId: string; events: number }> }>; duplicates: string[][] }>(
      '/api/entities/health',
    ),
  // Puts venues whose events share one city in it (null: nothing to do).
  linkVenuePlaces: () => request<{ entry: HistoryEntry | null }>('/api/entities/venues/places', post()).then((r) => r.entry),
  undo: (historyId: string) =>
    request<{ entry: HistoryEntry; restored: number; skipped: Array<{ id: string; name: string }> }>(
      `/api/entities/history/${historyId}/undo`,
      post(),
    ),
  createOrganization: (name: string) => request<{ entity: Entity; entry: HistoryEntry }>('/api/entities', post({ kind: 'organization', name })),
  rename: async (id: string, name: string) => {
    const person = vaultPerson(id);
    if (person) {
      await peopleHooks!.book!.rename(id, name);
      return noEntry('rename', `Renamed ${person.name} to ${name.trim()}`, id);
    }
    return renameOnServer(id, name);
  },
  updatePerson: async (id: string, details: { first: string; last?: string; note?: string }) => {
    const person = vaultPerson(id);
    if (!person) return updatePersonOnServer(id, details);
    const book = peopleHooks!.book!;
    const name = [details.first, details.last].map((x) => x?.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
    if (name !== person.name) await book.rename(id, name);
    await book.setDetails(id, { first: details.first.trim(), last: details.last?.trim() || undefined, note: details.note?.trim() || undefined });
    return noEntry('details', `Updated ${name}'s details`, id);
  },
  updateAttrs: (id: string, values: Record<string, string>) =>
    request<{ entry: HistoryEntry }>(`/api/entities/${id}/attrs`, { method: 'PATCH', body: JSON.stringify(values) }).then((r) => r.entry),
  merge: async (id: string, into: string) => {
    const book = peopleHooks?.book;
    if (book?.get(id) && book.get(into)) {
      const [from, target] = [book.get(id)!.name, book.get(into)!.name];
      await book.merge(id, into);
      return noEntry('merge', `Merged ${from} into ${target}`, id, true);
    }
    return request<{ entry: HistoryEntry }>(`/api/entities/${id}/merge`, post({ into })).then((r) => r.entry);
  },
  addAlias: async (id: string, name: string) => {
    const person = vaultPerson(id);
    if (!person) return request<{ entry: HistoryEntry }>(`/api/entities/${id}/aliases`, post({ name })).then((r) => r.entry);
    await peopleHooks!.book!.addAlias(id, name);
    return noEntry('alias-add', `Added "${name.trim()}" as an AKA of ${person.name}`, id);
  },
  removeAlias: async (id: string, name: string) => {
    const person = vaultPerson(id);
    if (!person) return request<{ entry: HistoryEntry }>(`/api/entities/${id}/aliases/remove`, post({ name })).then((r) => r.entry);
    await peopleHooks!.book!.removeAlias(id, name);
    return noEntry('alias-remove', `Removed the AKA "${name.trim()}" from ${person.name}`, id);
  },
  createLabel: (name: string, group?: string) => request<{ entity: Entity; entry: HistoryEntry }>('/api/entities', post({ kind: 'label', name, group })),
  createPlace: (name: string) => request<{ entity: Entity; entry: HistoryEntry }>('/api/entities', post({ kind: 'place', name })),
  link: (id: string, to: string, role: LinkRole) =>
    request<{ entry: HistoryEntry }>(`/api/entities/${id}/links`, post({ to, role })).then((r) => r.entry),
  unlink: (id: string, to: string, role: LinkRole) =>
    request<{ entry: HistoryEntry }>(`/api/entities/${id}/links/remove`, post({ to, role })).then((r) => r.entry),
};

export interface CollaborationItem {
  alias: string;
  aliasNormalized: string;
  canonicalName: string;
  partners: string[];
  status?: 'verified' | 'provisional';
  proposalId?: string;
}

export const collaborationsApi = {
  list: () => request<CollaborationItem[]>('/api/collaborations'),
  save: (body: { alias: string; partners: string[]; oldAlias?: string }) =>
    request<{ record?: CollaborationItem; entry?: HistoryEntry; proposed?: boolean; duplicate?: boolean; id?: string }>(
      '/api/collaborations',
      post(body),
    ),
  approve: (id: string) =>
    request<{ record: CollaborationItem; entry: HistoryEntry }>(`/api/collaborations/proposals/${encodeURIComponent(id)}/approve`, post()),
  remove: (alias: string) =>
    request<{ entry: HistoryEntry }>(`/api/collaborations/${encodeURIComponent(alias)}`, { method: 'DELETE' }),
};

// Portrait summary attached to each artist row in GET /api/manage/canonical/artists.
export interface CanonicalArtistPortraitSummary {
  portraitStatus: PortraitStatus;
  portraitSource?: PortraitSource;
  portraitKey?: string;
  portraitKey96?: string;
  portraitLocked: boolean;
  portraitError?: string;
}

export type CanonicalArtistSummary = CanonicalArtistRecord & {
  portrait?: CanonicalArtistPortraitSummary;
};

export interface CanonicalArtistDetail {
  artist: CanonicalArtistRecord;
  appearances: ArtistAppearance[];
  portrait: ArtistPortrait | null;
  tours?: Array<{ slug: string; name: string; kind?: SeriesKind; qualifier?: string }>;
  brands?: Array<{ id: string; name: string }>;
}

export interface PortraitBackfillResponse {
  jobId: string;
  queued: boolean;
  eligibleCount: number;
  health: PortraitHealthCounts;
}

// Member portrait reads (docs/specs/artist-portraits.md §8.1).
// Cached & deduplicated via request(); invalidated automatically on any mutation via clearApiCache().
export const fetchMemberPortraits = (): Promise<MemberPortraitsResponse> =>
  request<MemberPortraitsResponse>('/api/portraits');

export const fetchEditionPortraits = (editionId: string): Promise<MemberPortraitsResponse> =>
  request<MemberPortraitsResponse>(`/api/portraits?editionId=${encodeURIComponent(editionId)}`);

export const fetchPortraitsByKeys = (keys: string[]): Promise<MemberPortraitsResponse> => {
  const unique = [...new Set(keys.map((k) => k.trim()).filter(Boolean))].slice(0, 50).sort();
  if (unique.length === 0) {
    return Promise.resolve({ portraits: {}, alterEgoOf: {}, aliases: {} });
  }
  return request<MemberPortraitsResponse>(`/api/portraits?keys=${encodeURIComponent(unique.join(','))}`);
};

// Owner portrait curation API (docs/specs/artist-portraits.md §9).
// Non-GET calls automatically clear the GET cache via request().
export const fetchPortraitHealth = (): Promise<PortraitHealthCounts> =>
  request<{ health: PortraitHealthCounts }>('/api/manage/canonical/portraits/health').then((r) => r.health);

export const refetchArtistPortrait = (key: string, unlock = true): Promise<ArtistPortrait> =>
  request<{ portrait: ArtistPortrait }>(
    `/api/manage/canonical/artists/${encodeURIComponent(key)}/portrait/refetch`,
    post({ unlock }),
  ).then((r) => r.portrait);

export const linkArtistSpotifyPortrait = (key: string, url: string): Promise<ArtistPortrait> =>
  request<{ portrait: ArtistPortrait }>(
    `/api/manage/canonical/artists/${encodeURIComponent(key)}/portrait/spotify`,
    post({ url }),
  ).then((r) => r.portrait);

export const uploadArtistPortrait = (key: string, dataUrl: string): Promise<ArtistPortrait> =>
  request<{ portrait: ArtistPortrait }>(
    `/api/manage/canonical/artists/${encodeURIComponent(key)}/portrait/upload`,
    post({ dataUrl }),
  ).then((r) => r.portrait);

export const setArtistPortraitSuppressed = (key: string, suppressed: boolean): Promise<ArtistPortrait | null> =>
  request<{ portrait: ArtistPortrait | null }>(
    `/api/manage/canonical/artists/${encodeURIComponent(key)}/portrait/suppress`,
    post({ suppressed }),
  ).then((r) => r.portrait);

// Owner: mark a portrait "Keep small (not a photo)" so it is never shown large; false undoes it.
export const setArtistPortraitKeepSmall = (key: string, keepSmall: boolean): Promise<ArtistPortrait> =>
  request<{ portrait: ArtistPortrait }>(
    `/api/manage/canonical/artists/${encodeURIComponent(key)}/portrait/keep-small`,
    post({ keepSmall }),
  ).then((r) => r.portrait);

export const backfillMissingPortraits = (): Promise<PortraitBackfillResponse> =>
  request<PortraitBackfillResponse>('/api/manage/canonical/portraits/backfill', post({}));

// Catalog artist change: one operation, discriminated by `op`. Same shape as the server body.
export type CanonicalArtistOperation =
  | { op: 'rename'; name: string }
  | { op: 'alias-add'; name: string }
  | { op: 'alias-remove'; name: string }
  | { op: 'merge'; into: string };

// Preview reply: the operation, aggregate impact counts and an opaque fingerprint. Nothing is written.
export interface CanonicalArtistPreview {
  operation: CanonicalOperation;
  impact: ArtistChangeImpact;
  previewFingerprint: string;
}

// Apply reply: the applied history entry summary and the community count recomputed at apply time.
export interface CanonicalArtistApplied {
  entry: { id: string; operation: CanonicalOperation; summary: string; at: string };
  communityNameKeysAffected: number | null;
}

// Owner only. Returns counts and a fingerprint; writes nothing.
export const previewCanonicalArtistChange = (key: string, body: CanonicalArtistOperation) =>
  request<CanonicalArtistPreview>(`/api/manage/canonical/artists/${encodeURIComponent(key)}/preview`, post(body));

// Owner only. The server recomputes the plan; previewFingerprint must match the current state or the reply is 409.
export const applyCanonicalArtistChange = (key: string, body: CanonicalArtistOperation, previewFingerprint: string) =>
  request<CanonicalArtistApplied>(`/api/manage/canonical/artists/${encodeURIComponent(key)}/apply`, post({ ...body, previewFingerprint }));

// The Changes list: canonical operations, newest first, one page per call.
export interface CanonicalChangeRow {
  id: string;
  operation: CanonicalOperation;
  summary: string;
  time: string;
  before: string;
  after: string;
  undoneAt: string | null;
}
export interface CanonicalChangesPage {
  changes: CanonicalChangeRow[];
  // Pass as `cursor` to get the next (older) page. Null on the last page.
  nextCursor: string | null;
  hasMore: boolean;
}
// The server's reply to an Undo. An entity-history entry comes back as `entry`; a file-store canonical change as `id` and `undoneAt`.
export interface HistoryUndoBody {
  entry?: { id?: string; undoneAt?: string };
  id?: string;
  undone?: boolean;
  undoneAt?: string;
  restored?: number;
  skipped?: Array<{ id: string; name: string }>;
}
// An Undo refused with 409 (the records changed after the change, or it was already undone). The message is the server's.
export class UndoConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UndoConflictError';
  }
}

// Shared venue names for the venue boxes (GET /api/canon/venues/suggest): names only, loaded once per page view.
// A failed load is retried on the next call and gives no suggestions meanwhile.
let sharedVenueNames: Promise<string[]> | undefined;
export function sharedVenueNamesOnce(): Promise<string[]> {
  if (!sharedVenueNames) {
    sharedVenueNames = request<{ names: string[] }>('/api/canon/venues/suggest')
      .then((r) => r.names)
      .catch(() => {
        sharedVenueNames = undefined;
        return [] as string[];
      });
  }
  return sharedVenueNames;
}

// Shared canonical artist key+name list (GET /api/canon/artists/suggest): cached for 30 min in memory & browser storage.
let sharedCanonicalArtists: Promise<Array<{ key: string; name: string }>> | undefined;
export function sharedCanonicalArtistsOnce(): Promise<Array<{ key: string; name: string }>> {
  if (!sharedCanonicalArtists) {
    sharedCanonicalArtists = request<{ artists: Array<{ key: string; name: string }> }>('/api/canon/artists/suggest')
      .then((r) => r.artists ?? [])
      .catch(() => {
        sharedCanonicalArtists = undefined;
        return [] as Array<{ key: string; name: string }>;
      });
  }
  return sharedCanonicalArtists;
}

// Global Archive (owner only): the shared catalog, not your log.
export const canonicalApi = {
  // A venue's known location from the shared venue records: one location, the choices, or none.
  // Bulk fill of editions' empty city, state and country from their "City, ST" text and their venue (owner only).
  inferencesForReview: () => request<{ inferences: ReviewInference[] }>('/api/manage/inferences'),
  confirmInference: (id: string) => request<{ inference: EditionInference }>(`/api/manage/inferences/${encodeURIComponent(id)}/confirm`, post({})),
  rejectInference: (id: string) => request<{ rows: EditionInference[] }>(`/api/manage/inferences/${encodeURIComponent(id)}/reject`, post({})),
  artistCleanupPreview: (rows: ArtistCleanupRow[]) =>
    request<ArtistCleanupReport>('/api/manage/canonical/artist-cleanup/preview', post({ rows })),
  artistCleanupApply: (rows: ArtistCleanupRow[]) =>
    request<ArtistCleanupReport>('/api/manage/canonical/artist-cleanup/apply', post({ rows })),
  // "Same artist?" list (owner only): pairs that may be one act, and the owner's answers.
  needsYou: () => request<{ inbox: number; lookups: number; sameArtist: number; health: number; total: number }>('/api/manage/needs-you'),
  sameArtistChecks: () => request<{ checks: SameArtistRow[] }>('/api/manage/canonical/same-artist'),
  sameArtistMerge: (from: string, into: string) =>
    request<{ report: ArtistCleanupReport }>('/api/manage/canonical/same-artist/merge', post({ from, into })),
  sameArtistSplit: (key: string) => request<{ report: ArtistCleanupReport }>('/api/manage/canonical/same-artist/split', post({ key })),
  sameArtistDifferent: (kind: SameArtistKind, keys: string[]) =>
    request<{ saved: number }>('/api/manage/canonical/same-artist/different', post({ kind, keys })),
  // The approved series cleanup (owner only): preview or run steps[from, from + count).
  seriesCleanupPreview: (from: number, count: number) =>
    request<{ total: number; results: CleanupResult[] }>(`/api/manage/canonical/series-cleanup?${new URLSearchParams({ from: String(from), count: String(count) }).toString()}`),
  seriesCleanupRun: (from: number, count: number) =>
    request<{ total: number; results: CleanupResult[] }>('/api/manage/canonical/series-cleanup', post({ from, count })),
  // Series health (owner only): issues with one offer each, and the tap that applies one.
  seriesHealth: () => request<{ issues: SeriesHealthIssue[] }>('/api/manage/canonical/series-health'),
  // Owner only: editions that start on the same day at the same venue, for the edition merge.
  setNotes: () => request<{ notes: import('../server/entities/setHealth').SetNote[] }>('/api/manage/canonical/set-notes'),
  fixSetNote: (body: { editionId: string; artistKey: string; slotId?: string; fix: 'clear' | 'show' }) =>
    request<{ ok: true }>('/api/manage/canonical/set-notes/fix', post(body)),
  editionDuplicates: () => request<{ groups: import('../server/entities/editionHealth').EditionDuplicateGroup[] }>('/api/manage/canonical/edition-duplicates'),
  // Owner only: shows not tied to their venue record, and the tap that ties those an existing venue matches.
  untiedEditions: () => request<{ editions: import('../server/entities/editionHealth').UntiedEdition[] }>('/api/manage/canonical/venue-ties'),
  tieVenues: (opts: { create?: boolean; ids?: string[] } = {}) =>
    request<import('../server/entities/editionHealth').VenueTieResult>('/api/manage/canonical/venue-ties', post(opts)),
  tourNightNames: () => request<import('../server/entities/tourNames').TourNightPlan>('/api/manage/canonical/tour-night-names'),
  renameTourNights: () => request<import('../server/entities/tourNames').TourRenameResult>('/api/manage/canonical/tour-night-names', post({})),
  previewTourList: (text: string) => request<import('../server/entities/tourNamesImport').TourListPreview>('/api/manage/canonical/tour-list', post({ text })),
  applyTourList: (text: string) =>
    request<import('../server/entities/tourNamesImport').TourListApplyResult>('/api/manage/canonical/tour-list', post({ text, apply: true })),
  fixSeriesIssue: (id: string) => request<{ results: CleanupResult[] }>('/api/manage/canonical/series-health/fix', post({ id })),
  venueFillPlan: () => request<VenueFillPlan>('/api/manage/canonical/venue-fill'),
  formatFillPlan: () => request<import('../server/events/formatFill').FormatFillPlan>('/api/manage/canonical/format-fill'),
  formatFillApply: (editionIds: string[]) =>
    request<import('../server/events/formatFill').FormatFillResult>('/api/manage/canonical/format-fill', post({ editionIds })),
  headlinerFillPreview: () =>
    request<import('../server/entities/headlinerFill').HeadlinerFillPreview>('/api/manage/canonical/headliner-fill'),
  headlinerFillApply: (items: import('../server/entities/headlinerFill').HeadlinerFillApplyItem[]) =>
    request<import('../server/entities/headlinerFill').HeadlinerFillApplyResult>('/api/manage/canonical/headliner-fill', post({ items })),
  venueFormatFor: (name: string) =>
    request<{
      venues: import('../server/lineup/types').CanonicalVenue[];
      editions?: Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; venueId: string; status?: import('../server/lineup/types').EditionStatus; cancelled?: boolean }>;
    }>(`/api/manage/canonical/venue-format?${new URLSearchParams({ name }).toString()}`),
  entityEditions: (params: { kind: 'venue' | 'place' | 'artist' | 'series'; name?: string; city?: string; region?: string; country?: string }) => {
    const q = new URLSearchParams({ kind: params.kind });
    if (params.name) q.set('name', params.name);
    if (params.city) q.set('city', params.city);
    if (params.region) q.set('region', params.region);
    if (params.country) q.set('country', params.country);
    return request<{
      editions: Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; status?: import('../server/lineup/types').EditionStatus; cancelled?: boolean }>;
    }>(`/api/manage/canonical/entity-editions?${q.toString()}`);
  },
  placesAndVenues: () =>
    request<{
      places: Array<{ key: string; city: string; region?: string; country?: string; editionCount: number }>;
      venues: Array<{ id: string; name: string; nameNormalized: string; city?: string; region?: string; country?: string; editionCount: number }>;
    }>('/api/manage/canonical/places-and-venues'),
  placeCleanupPlan: () => request<import('../server/canon/placeCleanup').PlaceCleanupPlan>('/api/manage/canonical/place-cleanup'),
  placeCleanupApply: (editionIds?: string[]) =>
    request<import('../server/canon/placeCleanup').PlaceCleanupResult>('/api/manage/canonical/place-cleanup', post({ editionIds })),
  placeMergeApply: (
    from: import('../server/canon/placeCleanup').PlacePartsKey,
    into: import('../server/canon/placeCleanup').PlacePartsKey,
  ) => request<import('../server/canon/placeCleanup').PlaceCleanupResult>('/api/manage/canonical/place-merge', post({ from, into })),
  setVenueFormat: (venueId: string, patch: { defaultFormat?: string | null; setting?: import('../shared/formats').Setting | null; region?: string | null }) =>
    request<{ venue: import('../server/lineup/types').CanonicalVenue }>('/api/manage/canonical/venue-format', post({ venueId, ...patch })),
  venueFormatSeedPlan: () => request<import('../server/canon/venueFormatSeed').VenueFormatSeedPlan>('/api/manage/canonical/venue-format-seed'),
  venueFormatSeedApply: (body: { venueIds?: string[]; cleanupStandaloneSettingLabels?: boolean }) =>
    request<import('../server/canon/venueFormatSeed').VenueFormatSeedResult>('/api/manage/canonical/venue-format-seed', post(body)),
  venueFillApply: (body: { editionIds?: string[]; picks?: Array<{ editionId: string; location: VenueLocation }> }) =>
    request<VenueFillResult>('/api/manage/canonical/venue-fill', post(body)),
  venueMergePlan: () => request<{ groups: import('../server/canon/venueMerge').VenueGroup[] }>('/api/manage/canonical/venue-merges'),
  venueMergeApply: (body: { keepId: string; dropIds: string[] }) =>
    request<import('../server/canon/venueMerge').VenueMergeResult>('/api/manage/canonical/venue-merges', post(body)),
  venueMergeSync: (body: { fromName: string; intoName: string; keepId?: string }) =>
    request<import('../server/canon/venueMerge').VenueMergeSyncResult>('/api/manage/canonical/venue-merges/sync', post(body)),
  venueLocation: (name: string, signal?: AbortSignal) =>
    request<VenueLocationResult>(`/api/canon/venue-location?${new URLSearchParams({ name }).toString()}`, signal ? { signal } : undefined),
  artists: () => request<{ artists: CanonicalArtistSummary[]; portraitHealth?: PortraitHealthCounts }>('/api/manage/canonical/artists'),
  // Find gaps: editions named for a catalog artist who is not on their lineup yet.
  dismissNameMatch: (editionId: string, artistKey: string) =>
    request<{ ok: boolean }>('/api/manage/canonical/name-matches/dismiss', post({ editionId, artistKey })),
  nameMatches: () => request<{ matches: Array<{ editionId: string; editionName: string; artistKey: string; artistName: string }> }>('/api/manage/canonical/name-matches'),
  addLineupAct: (editionId: string, artistKey: string) =>
    request<{ ok: boolean; changeId: string | null }>(`/api/manage/canonical/editions/${encodeURIComponent(editionId)}/lineup`, post({ artistKey })),
  // The ingest queue: canonical lineup jobs with no saved event (excluding dismissed), newest first.
  lookups: () => request<{ jobs: LookupJob[] }>('/api/manage/canonical/lookups').then((r) => r.jobs),
  dismissDoneLookups: (ids?: string[]) =>
    request<{ dismissed: number; ids: string[] }>('/api/manage/canonical/lookups/dismiss-done', post(ids ? { ids } : {})),
  // page is optional: without it the request is the same as before (first 200 rows, recent order).
  editions: (
    query: string,
    status: 'all' | 'verified' | 'provisional' | 'draft',
    signal?: AbortSignal,
    page?: { offset?: number; limit?: number; sort?: 'recent' | 'az' | 'za' },
  ) => {
    const params = new URLSearchParams({ query, status });
    if (page?.offset !== undefined) params.set('offset', String(page.offset));
    if (page?.limit !== undefined) params.set('limit', String(page.limit));
    if (page?.sort !== undefined) params.set('sort', page.sort);
    return request<{ editions: CanonicalEditionSummary[]; total: number; hasMore: boolean; offset?: number }>(
      `/api/manage/canonical/editions?${params.toString()}`,
      signal ? { signal } : undefined,
    );
  },
  edition: (id: string) => request<{ edition: Edition }>(`/api/manage/canonical/editions/${encodeURIComponent(id)}`),
  // Owner only: turn a provisional (member-entered) edition and its candidate acts into verified. Undo with inboxApi.undo(changeId, id).
  verifyEdition: (id: string) =>
    request<{ ok: boolean; changeId: string | null; verifiedActs?: string[]; edition: { id: string; name: string; status: string } }>(
      `/api/manage/canonical/editions/${encodeURIComponent(id)}/verify`,
      post({}),
    ),
  // Owner only: mark an edition as announced but not held (or clear the mark). Logged; undo with inboxApi.undo(changeId, id).
  setEditionCancelled: (id: string, cancelled: boolean) =>
    request<{ ok: boolean; changed: boolean; changeId: string | null; cancelled: boolean }>(
      `/api/manage/canonical/editions/${encodeURIComponent(id)}/cancelled`,
      post({ cancelled }),
    ),
  // Owner only: re-read the archive for the edition's place and dates. Logged in the edition history; undo there.
  refreshWeather: (id: string) =>
    request<{ changed: boolean; weather?: EventWeather; note?: string }>(
      `/api/manage/canonical/editions/${encodeURIComponent(id)}/weather/refresh`,
      post({}),
    ),
  // Edition facts with a required source note; blank facts are sent as null and stay blank.
  editFacts: (
    id: string,
    facts: {
      name: string;
      startDate: string | null;
      endDate: string | null;
      venue: string | null;
      city: string | null;
      region?: string | null;
      country?: string | null;
      seriesSlug?: string | null;
      weekends?: EditionWeekend[];
      sourceNote: string;
    },
  ) =>
    request<{ edition: Edition }>(`/api/manage/canonical/editions/${encodeURIComponent(id)}/facts`, {
      method: 'PATCH',
      body: JSON.stringify(facts),
    }).then((r) => r.edition),
  updateEdition: (
    id: string,
    body: {
      name: string;
      startDate: string | null;
      endDate: string | null;
      venue: string | null;
      city: string | null;
      region?: string | null;
      country?: string | null;
      seriesSlug?: string | null;
      weekends?: EditionWeekend[];
      artistKeys?: string[] | null;
      sourceNote?: string;
      factSourceNote?: string;
    },
  ) =>
    request<{ edition: Edition }>(`/api/manage/canonical/editions/${encodeURIComponent(id)}/facts`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: body.name,
        startDate: body.startDate,
        endDate: body.endDate,
        venue: body.venue,
        city: body.city,
        ...(body.region !== undefined ? { region: body.region } : {}),
        ...(body.country !== undefined ? { country: body.country } : {}),
        ...(body.seriesSlug !== undefined ? { seriesSlug: body.seriesSlug } : {}),
        ...(body.weekends !== undefined ? { weekends: body.weekends } : {}),
        ...(body.artistKeys !== undefined ? { artistKeys: body.artistKeys } : {}),
        sourceNote: body.sourceNote ?? body.factSourceNote ?? '',
      }),
    }).then((r) => r.edition),
  mergeEditions: (
    keepId: string,
    body: {
      dropIds: string[];
      factChoices?: Partial<Pick<Edition, 'name' | 'startDate' | 'endDate' | 'venue' | 'city' | 'region' | 'country' | 'seriesSlug'>>;
      combineAsWeekends?: boolean;
      reason?: string;
    },
  ) =>
    request<{ edition: Edition; merged: MergeSummary[] }>(
      `/api/manage/canonical/editions/${encodeURIComponent(keepId)}/merge`,
      post(body),
    ),
  series: (query?: string, brand?: string, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (query?.trim()) params.set('query', query.trim());
    if (brand?.trim()) params.set('brand', brand.trim());
    const qs = params.toString();
    return request<{ series: SeriesSummary[] }>(
      `/api/manage/canonical/series${qs ? `?${qs}` : ''}`,
      signal ? { signal } : undefined,
    );
  },
  createSeries: (body: {
    name: string;
    slug?: string;
    kind?: SeriesKind;
    brand?: string;
    artistKeys?: string[];
    qualifier?: string;
    city?: string | null;
    region?: string | null;
    country?: string | null;
    aliases?: string[];
    lineupUrl?: string;
    sourcePriority?: SourceType[];
  }) =>
    request<{ series: SeriesRecord }>('/api/manage/canonical/series', post(body)).then((r) => r.series),
  updateSeries: (
    slug: string,
    body: {
      name?: string;
      kind?: SeriesKind;
      brand?: string | null;
      artistKeys?: string[] | null;
      qualifier?: string | null;
      city?: string | null;
      region?: string | null;
      country?: string | null;
      aliases?: string[] | null;
      lineupUrl?: string | null;
      sourcePriority?: SourceType[] | null;
    },
  ) =>
    request<{ series: SeriesRecord }>(`/api/manage/canonical/series/${encodeURIComponent(slug)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }).then((r) => r.series),
  mergeSeries: (keepSlug: string, dropSlug: string) =>
    request<{ series: SeriesRecord | null; merged: { editionsMoved: number } }>(
      `/api/manage/canonical/series/${encodeURIComponent(keepSlug)}/merge`,
      post({ dropSlug }),
    ),
  seriesEditions: (slug: string) =>
    request<{ series: SeriesRecord; editions: CanonicalEditionSummary[] }>(
      `/api/manage/canonical/series/${encodeURIComponent(slug)}/editions`,
    ),
  uploadBrandLogo: (brandId: string, body: { dataUrl?: string; treatment?: import('../server/lineup/types').LogoTreatment }) =>
    request<{ brand: import('./brandsApi').BrandRecord; historyId: string }>(
      `/api/manage/canonical/brands/${encodeURIComponent(brandId)}/logo`,
      post(body),
    ),
  removeBrandLogo: (brandId: string) =>
    request<{ brand: import('./brandsApi').BrandRecord; historyId: string }>(
      `/api/manage/canonical/brands/${encodeURIComponent(brandId)}/logo`,
      { method: 'DELETE' },
    ),
  uploadSeriesLogo: (slug: string, body: { dataUrl?: string; treatment?: import('../server/lineup/types').LogoTreatment }) =>
    request<{ series: SeriesRecord; historyId: string | null }>(
      `/api/manage/canonical/series/${encodeURIComponent(slug)}/logo`,
      post(body),
    ),
  removeSeriesLogo: (slug: string) =>
    request<{ series: SeriesRecord; historyId: string | null }>(
      `/api/manage/canonical/series/${encodeURIComponent(slug)}/logo`,
      { method: 'DELETE' },
    ),
  // Check details for an edition facts draft or stored edition. Owner only.
  researchEdition: (id: string, body?: { name?: string; startDate?: string; endDate?: string; venue?: string; city?: string; useGemini?: boolean }) =>
    request<EventDetails>(`/api/manage/canonical/editions/${encodeURIComponent(id)}/details`, post(body)),
  artist: (key: string) =>
    request<CanonicalArtistDetail>(`/api/manage/canonical/artists/${encodeURIComponent(key)}`),
  // Catalog artists as records (GA3). Each returns the history entry, which Undo (entitiesApi.undo) reverses.
  renameArtist: (key: string, name: string) =>
    request<{ entry: HistoryEntry }>(`/api/manage/canonical/artists/${encodeURIComponent(key)}`, { method: 'PATCH', body: JSON.stringify({ name }) }).then((r) => r.entry),
  mergeArtist: (key: string, into: string) =>
    request<{ entry: HistoryEntry }>(`/api/manage/canonical/artists/${encodeURIComponent(key)}/merge`, post({ into })).then((r) => r.entry),
  addArtistAka: (key: string, name: string) =>
    request<{ entry: HistoryEntry }>(`/api/manage/canonical/artists/${encodeURIComponent(key)}/aliases`, post({ name })).then((r) => r.entry),
  removeArtistAka: (key: string, name: string) =>
    request<{ entry: HistoryEntry }>(
      `/api/manage/canonical/artists/${encodeURIComponent(key)}/aliases?name=${encodeURIComponent(name)}`,
      { method: 'DELETE' },
    ).then((r) => r.entry),
  versions: (name: string, year: number) =>
    request<{ versions: Array<{ slug: string; name: string; startDate?: string; lastEdit?: string; edits?: number; numActs?: number; url: string }> }>(
      `/api/manage/canonical/versions?name=${encodeURIComponent(name)}&year=${year}`,
    ).then((r) => r.versions),
  ingest: (body: { name: string; year: number; startDate?: string; endDate?: string; venue?: string; city?: string; country?: string; lineupUrl?: string }) =>
    request<{ job: LookupJob }>('/api/manage/canonical/ingest', post(body)).then((r) => {
      // A reply without a job must not look like success: the caller shows an error.
      if (!r?.job) throw new Error('The lookup was not started. Try again.');
      return r.job;
    }),
  // Owner only. One page of the Changes list; pass the previous nextCursor to get the next page.
  changes: (cursor?: string) =>
    request<CanonicalChangesPage>(`/api/manage/canonical/changes${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`),
  // Undo one history entry (entity history or a file-store canonical change). A 409 throws UndoConflictError with the server's message.
  undoChange: (id: string) =>
    request<HistoryUndoBody>(`/api/entities/history/${encodeURIComponent(id)}/undo`, post()).catch((err: unknown) => {
      if ((err as { status?: number }).status === 409) throw new UndoConflictError(err instanceof Error ? err.message : 'Undo refused.');
      throw err;
    }),
};

// Owner inbox: the review queue and recent ingest traces. Ids, field names and public edition facts only.
export interface InboxEdition { id: string; name: string; startDate: string | null; endDate: string | null; venue: string | null; city: string | null; country: string | null; status: string }
export interface InboxItem {
  id: string;
  kind: 'override' | 'merge_suggestion' | 'provisional' | 'formatting' | 'failed_lookup' | 'tour_stop' | 'group_project' | 'format_suggestion';
  status: string;
  editionId?: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
  edition: InboxEdition | null;
}
export interface InboxTrace {
  id: string;
  trigger: string;
  eventId: string | null;
  editionId: string | null;
  steps: Array<{ name: string; at: number; detail?: Record<string, string | number | boolean | null> }>;
  subrequests: number | null;
  createdAt: string;
}
export const inboxApi = {
  review: () => request<{ items: InboxItem[] }>('/api/canon/review?status=open').then((r) => r.items),
  traces: (limit = 20) => request<{ traces: InboxTrace[]; tableMissing: boolean }>(`/api/canon/traces?limit=${limit}`),
  promote: (id: string) => request<{ ok: boolean; changeId: string | null }>(`/api/canon/review/${encodeURIComponent(id)}/promote`, post()),
  verify: (id: string) => request<{ ok: boolean; changeId: string | null }>(`/api/canon/review/${encodeURIComponent(id)}/verify`, post()),
  merge: (id: string, keep: string, drop: string) => request<{ ok: boolean }>(`/api/canon/review/${encodeURIComponent(id)}/merge`, post({ keep, drop })),
  dismiss: (id: string) => request<{ ok: boolean }>(`/api/canon/review/${encodeURIComponent(id)}/dismiss`, post()),
  acceptFormat: (id: string) => request<{ ok: boolean; changeId: string | null }>(`/api/canon/review/${encodeURIComponent(id)}/accept-format`, post()),
  // Missing-night report: add the night to its tour, or as its own show (owner only). The name is the night's name.
  addNight: (id: string, mode: 'tour' | 'own', name: string) =>
    request<{ edition: import('../server/lineup/types').Edition }>(`/api/manage/canonical/tours/review/${encodeURIComponent(id)}/add-night`, post({ mode, name })),
  undo: (changeId: string, editionId: string) => request<{ ok: boolean }>(`/api/canon/changes/${encodeURIComponent(changeId)}/undo`, post({ editionId })),
};

export const lineupApi = {
  // Canonical curation (owner only): confirm an edition into the shared catalog.
  canonicalConfirm: (body: CanonicalConfirmInput) =>
    request<{ applied: boolean; diff: CanonicalDiff; edition?: unknown }>('/api/manage/canonical/confirm', post(body)),
  status: () => request<LineupStatus>('/api/lineup/status'),
  // Owner only (Stage 1.2): research finders over the last 30 days.
  finderReadout: () => request<{ days: number; finders: FinderReadoutRow[] }>('/api/lineup/finder-readout'),
  retry: (id: string) => request<{ job: LookupJob }>(`/api/lookups/${id}/run`, post()).then((r) => r.job),
  stop: (id: string) => request<{ job: LookupJob }>(`/api/lookups/${id}/stop`, post()).then((r) => r.job),
  dismiss: (id: string) => request<{ job: LookupJob }>(`/api/lookups/${id}/dismiss`, post()).then((r) => r.job),
  job: (id: string) => request<{ job: LookupJob }>(`/api/lookups/${id}`).then((r) => r.job),
  confirm: (id: string, body: ConfirmRequest) =>
    request<{ edition: Edition; event: LoggedEvent | null }>(`/api/lookups/${id}/confirm`, post(body)),
};

export const SOURCE_LABELS: Record<SourceType, string> = {
  clashfinder: 'Clashfinder',
  promoter: 'Promoter',
  wayback: 'Promoter (archived)',
  ticketmaster: 'Ticketmaster',
  setlistfm: 'setlist.fm',
  musicbrainz: 'MusicBrainz',
  discovered: 'Web page',
  email: 'your email',
  user: 'You',
  'edition name': 'the edition name',
  pasted: 'Pasted page',
};

// Where an event field came from, which also covers the event's venue and a
// canonical edition (a field copied when you tapped an edition suggestion).
export const FIELD_SOURCE_LABELS: Record<SourceType | 'venue' | 'edition', string> = {
  ...SOURCE_LABELS,
  venue: 'its venue',
  edition: 'the canonical edition',
};

export function isActive(status: LookupJob['status'] | undefined): boolean {
  return status === 'queued' || status === 'running';
}

// Member lineup offers: the catalog acts named in linked editions' names that their lineups lack, and the one-tap proposal.
export const memberLineupApi = {
  offers: (editionIds: string[]) =>
    request<{ offers: Array<{ editionId: string; artistKey: string; artistName: string }> }>(
      `/api/canon/lineup-offers?editionIds=${encodeURIComponent(editionIds.join(','))}`,
    ).then((r) => r.offers),
  propose: (editionId: string, artistKey: string) =>
    request<{ ok: boolean; duplicate: boolean; id: string }>('/api/canon/lineup-proposals', post({ editionId, artistKey })),
};

// Tour import (docs/specs/tour-ingestion-v1.md). Owner only. The dry run changes nothing; commit writes one chunk.
export type TourImportBody = {
  csv: string;
  filename?: string;
  seriesSlug: string | null;
  seriesName: string;
  primaryArtists: { name: string; role: 'headliner' | 'co_headliner' | 'leg_partner' }[];
  // A festival upload (docs/specs/festival-import-v1.md). Left out means a tour upload.
  kind?: 'tour' | 'festival';
};
export const tourImportApi = {
  // Open festival placeholders of a tour, and linking one to a festival edition (owner only).
  links: (series: string, opts?: { all?: boolean }) =>
    request<{ links: import('../server/tours/types').TourLinkRow[] }>(
      `/api/manage/canonical/tours/links?series=${encodeURIComponent(series)}${opts?.all ? '&all=1' : ''}`,
    ).then((r) => r.links),
  linkPlaceholder: (linkId: string, editionId: string) =>
    request<{ link: import('../server/tours/types').TourLinkRow }>(
      `/api/manage/canonical/tours/links/${encodeURIComponent(linkId)}/link`,
      post({ editionId }),
    ).then((r) => r.link),
  dryRun: (body: TourImportBody) =>
    request<import('../server/tours/dryRun').DryRunResult & { seriesSlug: string; rowCount: number }>(
      '/api/manage/canonical/tours/import/dry-run',
      post(body),
    ),
  commit: (body: TourImportBody & { batchId: string; lines: number[]; decisions: import('../server/tours/commit').CommitDecisions }) =>
    request<import('../server/tours/commit').CommitSummary>('/api/manage/canonical/tours/import/commit', post(body)),
};

// One-time Muse refresh (docs/specs/muse-free-week.md). Owner only.
export interface ReaderRefreshStatus {
  museLive: boolean;
  museUntil: string;
  remaining: number;
  counts: { reread: number; empty: number; pages: number };
  progress: Record<'reread' | 'empty', Partial<Record<LookupJob['status'], number>>>;
  deepSearches: Array<{ kind: 'edition' | 'event'; id: string; name: string }>;
}
export const readerRefreshApi = {
  status: () => request<ReaderRefreshStatus>('/api/lookups/reader-refresh'),
  queueNext: () => request<{ queued: number; remaining: number }>('/api/lookups/reader-refresh', post({})),
};

import type { DetailsLookupDiagnostics, DetailsPasteDiagnostics, ResolutionOrigin } from '../../server/events/details';
import type { Edition, EditionInference, InferenceField, LookupJob } from '../../server/lineup/types';
import type { InferredField } from '../../server/canon/inferences';
import type { InferredBilling } from '../../server/canon/inferredBilling';
import type { EditionSuggestion } from '../../server/lineup/store/types';
import type { BundleApplyPayload, EventDetails, EventField, LineupSummary, LoggedEvent } from '../../server/events/types';
import type { EventPatch } from '../../server/events/service';
import type { ActivityEntry } from '../../server/events/activityLog';
import type { ArtistSuggestion } from '../../server/events/artists';
import type { LineupFacts } from '../../server/events/scale';
import type { CityPoint, PlaceGuess } from '../../server/events/place';
import { post, request } from './http';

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
    request<{ personal: boolean; edition?: Edition }>(`/api/events/${encodeURIComponent(eventId)}/set`, post(body)),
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
  // "Keep mine": removes the "Did you mean?" near matches and changes nothing else.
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

import type { VenueLocation, VenueLocationResult } from '../../server/canon/venueLocation';
import type { CleanupResult } from '../../server/entities/seriesCleanup';
import type { SeriesHealthIssue } from '../../server/entities/seriesHealth';
import type { VenueFillPlan, VenueFillResult } from '../../server/canon/venueFill';
import type { ArtistCleanupReport, ArtistCleanupRow } from '../../server/entities/artistCleanupCsv';
import type { SameArtistKind, SameArtistRow } from '../../server/entities/sameArtist';
import type {
  ArtistPortrait,
  Edition,
  EditionInference,
  EditionWeekend,
  LookupJob,
  PortraitHealthCounts,
  PortraitSource,
  PortraitStatus,
  SeriesKind,
  SeriesRecord,
  SeriesSummary,
  SourceType,
} from '../../server/lineup/types';
import type { NameIndex } from '../../server/entities/link';
import { norm } from '../listImport';
import type { Entity, EntityAlias, EntityLink, HistoryEntry, LinkRole } from '../../server/entities/types';
import type {
  ArtistAppearance,
  ArtistChangeImpact,
  CanonicalArtistRecord,
  CanonicalEditionSummary,
  CanonicalOperation,
} from '../../server/entities/canonicalManage';
import type { MergeSummary } from '../../server/lineup/store/types';
import type { EventDetails, EventWeather } from '../../server/events/types';
import type { ReviewInference } from './eventsApi';
import { getPeopleHooks, post, registerCacheReset, request } from './http';

// The records behind your events' names (src/server/entities/).
// Manage: the records behind your events' names. Every change returns its
// history entry, which undo takes back.
// Manage with a vault on: a person whose name is encrypted is shown, renamed,
// merged and given AKAs through the people book (the server cannot read the
// name); everything else goes to the server as before.
const TOKEN = /^[0-9a-f]{64}$/;
const vaultPerson = (id: string) => getPeopleHooks()?.book?.get(id);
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
  const book = getPeopleHooks()?.book ?? null;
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
      await getPeopleHooks()!.book!.rename(id, name);
      return noEntry('rename', `Renamed ${person.name} to ${name.trim()}`, id);
    }
    return renameOnServer(id, name);
  },
  updatePerson: async (id: string, details: { first: string; last?: string; note?: string }) => {
    const person = vaultPerson(id);
    if (!person) return updatePersonOnServer(id, details);
    const book = getPeopleHooks()!.book!;
    const name = [details.first, details.last].map((x) => x?.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
    if (name !== person.name) await book.rename(id, name);
    await book.setDetails(id, { first: details.first.trim(), last: details.last?.trim() || undefined, note: details.note?.trim() || undefined });
    return noEntry('details', `Updated ${name}'s details`, id);
  },
  updateAttrs: (id: string, values: Record<string, string>) =>
    request<{ entry: HistoryEntry }>(`/api/entities/${id}/attrs`, { method: 'PATCH', body: JSON.stringify(values) }).then((r) => r.entry),
  merge: async (id: string, into: string) => {
    const book = getPeopleHooks()?.book;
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
    await getPeopleHooks()!.book!.addAlias(id, name);
    return noEntry('alias-add', `Added "${name.trim()}" as an AKA of ${person.name}`, id);
  },
  removeAlias: async (id: string, name: string) => {
    const person = vaultPerson(id);
    if (!person) return request<{ entry: HistoryEntry }>(`/api/entities/${id}/aliases/remove`, post({ name })).then((r) => r.entry);
    await getPeopleHooks()!.book!.removeAlias(id, name);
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
registerCacheReset(() => {
  sharedVenueNames = undefined;
});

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
  setNotes: () => request<{ notes: import('../../server/entities/setHealth').SetNote[] }>('/api/manage/canonical/set-notes'),
  fixSetNote: (body: { editionId: string; artistKey: string; slotId?: string; fix: 'clear' | 'show' }) =>
    request<{ ok: true }>('/api/manage/canonical/set-notes/fix', post(body)),
  editionDuplicates: () => request<{ groups: import('../../server/entities/editionHealth').EditionDuplicateGroup[] }>('/api/manage/canonical/edition-duplicates'),
  // Owner only: shows not tied to their venue record, and the tap that ties those an existing venue matches.
  untiedEditions: () => request<{ editions: import('../../server/entities/editionHealth').UntiedEdition[] }>('/api/manage/canonical/venue-ties'),
  tieVenues: (opts: { create?: boolean; ids?: string[] } = {}) =>
    request<import('../../server/entities/editionHealth').VenueTieResult>('/api/manage/canonical/venue-ties', post(opts)),
  tourNightNames: () => request<import('../../server/entities/tourNames').TourNightPlan>('/api/manage/canonical/tour-night-names'),
  renameTourNights: () => request<import('../../server/entities/tourNames').TourRenameResult>('/api/manage/canonical/tour-night-names', post({})),
  previewTourList: (text: string) => request<import('../../server/entities/tourNamesImport').TourListPreview>('/api/manage/canonical/tour-list', post({ text })),
  applyTourList: (text: string) =>
    request<import('../../server/entities/tourNamesImport').TourListApplyResult>('/api/manage/canonical/tour-list', post({ text, apply: true })),
  fixSeriesIssue: (id: string) => request<{ results: CleanupResult[] }>('/api/manage/canonical/series-health/fix', post({ id })),
  venueFillPlan: () => request<VenueFillPlan>('/api/manage/canonical/venue-fill'),
  formatFillPlan: () => request<import('../../server/events/formatFill').FormatFillPlan>('/api/manage/canonical/format-fill'),
  formatFillApply: (editionIds: string[]) =>
    request<import('../../server/events/formatFill').FormatFillResult>('/api/manage/canonical/format-fill', post({ editionIds })),
  headlinerFillPreview: () =>
    request<import('../../server/entities/headlinerFill').HeadlinerFillPreview>('/api/manage/canonical/headliner-fill'),
  headlinerFillApply: (items: import('../../server/entities/headlinerFill').HeadlinerFillApplyItem[]) =>
    request<import('../../server/entities/headlinerFill').HeadlinerFillApplyResult>('/api/manage/canonical/headliner-fill', post({ items })),
  venueFormatFor: (name: string) =>
    request<{
      venues: import('../../server/lineup/types').CanonicalVenue[];
      editions?: Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; venueId: string; status?: import('../../server/lineup/types').EditionStatus; cancelled?: boolean }>;
    }>(`/api/manage/canonical/venue-format?${new URLSearchParams({ name }).toString()}`),
  entityEditions: (params: { kind: 'venue' | 'place' | 'artist' | 'series'; name?: string; city?: string; region?: string; country?: string }) => {
    const q = new URLSearchParams({ kind: params.kind });
    if (params.name) q.set('name', params.name);
    if (params.city) q.set('city', params.city);
    if (params.region) q.set('region', params.region);
    if (params.country) q.set('country', params.country);
    return request<{
      editions: Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; status?: import('../../server/lineup/types').EditionStatus; cancelled?: boolean }>;
    }>(`/api/manage/canonical/entity-editions?${q.toString()}`);
  },
  placesAndVenues: () =>
    request<{
      places: Array<{ key: string; city: string; region?: string; country?: string; editionCount: number }>;
      venues: Array<{ id: string; name: string; nameNormalized: string; city?: string; region?: string; country?: string; editionCount: number }>;
    }>('/api/manage/canonical/places-and-venues'),
  placeCleanupPlan: () => request<import('../../server/canon/placeCleanup').PlaceCleanupPlan>('/api/manage/canonical/place-cleanup'),
  placeCleanupApply: (editionIds?: string[]) =>
    request<import('../../server/canon/placeCleanup').PlaceCleanupResult>('/api/manage/canonical/place-cleanup', post({ editionIds })),
  placeMergeApply: (
    from: import('../../server/canon/placeCleanup').PlacePartsKey,
    into: import('../../server/canon/placeCleanup').PlacePartsKey,
  ) => request<import('../../server/canon/placeCleanup').PlaceCleanupResult>('/api/manage/canonical/place-merge', post({ from, into })),
  setVenueFormat: (venueId: string, patch: { defaultFormat?: string | null; setting?: import('../../shared/formats').Setting | null; region?: string | null }) =>
    request<{ venue: import('../../server/lineup/types').CanonicalVenue }>('/api/manage/canonical/venue-format', post({ venueId, ...patch })),
  venueFormatSeedPlan: () => request<import('../../server/canon/venueFormatSeed').VenueFormatSeedPlan>('/api/manage/canonical/venue-format-seed'),
  venueFormatSeedApply: (body: { venueIds?: string[]; cleanupStandaloneSettingLabels?: boolean }) =>
    request<import('../../server/canon/venueFormatSeed').VenueFormatSeedResult>('/api/manage/canonical/venue-format-seed', post(body)),
  venueFillApply: (body: { editionIds?: string[]; picks?: Array<{ editionId: string; location: VenueLocation }> }) =>
    request<VenueFillResult>('/api/manage/canonical/venue-fill', post(body)),
  venueMergePlan: () => request<{ groups: import('../../server/canon/venueMerge').VenueGroup[] }>('/api/manage/canonical/venue-merges'),
  venueMergeApply: (body: { keepId: string; dropIds: string[] }) =>
    request<import('../../server/canon/venueMerge').VenueMergeResult>('/api/manage/canonical/venue-merges', post(body)),
  venueMergeSync: (body: { fromName: string; intoName: string; keepId?: string }) =>
    request<import('../../server/canon/venueMerge').VenueMergeSyncResult>('/api/manage/canonical/venue-merges/sync', post(body)),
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
  uploadBrandLogo: (brandId: string, body: { dataUrl?: string; treatment?: import('../../server/lineup/types').LogoTreatment }) =>
    request<{ brand: import('../brandsApi').BrandRecord; historyId: string }>(
      `/api/manage/canonical/brands/${encodeURIComponent(brandId)}/logo`,
      post(body),
    ),
  removeBrandLogo: (brandId: string) =>
    request<{ brand: import('../brandsApi').BrandRecord; historyId: string }>(
      `/api/manage/canonical/brands/${encodeURIComponent(brandId)}/logo`,
      { method: 'DELETE' },
    ),
  uploadSeriesLogo: (slug: string, body: { dataUrl?: string; treatment?: import('../../server/lineup/types').LogoTreatment }) =>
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
    request<{ links: import('../../server/tours/types').TourLinkRow[] }>(
      `/api/manage/canonical/tours/links?series=${encodeURIComponent(series)}${opts?.all ? '&all=1' : ''}`,
    ).then((r) => r.links),
  linkPlaceholder: (linkId: string, editionId: string) =>
    request<{ link: import('../../server/tours/types').TourLinkRow }>(
      `/api/manage/canonical/tours/links/${encodeURIComponent(linkId)}/link`,
      post({ editionId }),
    ).then((r) => r.link),
  dryRun: (body: TourImportBody) =>
    request<import('../../server/tours/dryRun').DryRunResult & { seriesSlug: string; rowCount: number }>(
      '/api/manage/canonical/tours/import/dry-run',
      post(body),
    ),
  commit: (body: TourImportBody & { batchId: string; lines: number[]; decisions: import('../../server/tours/commit').CommitDecisions }) =>
    request<import('../../server/tours/commit').CommitSummary>('/api/manage/canonical/tours/import/commit', post(body)),
};

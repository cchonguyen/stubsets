import type { Edition, LookupJob, SourceType } from '../../server/lineup/types';
import type { ConfirmRequest } from '../../server/lineup/learning';
import type { CanonicalConfirmInput, CanonicalDiff } from '../../server/lineup/canonicalIngest';
import type { LoggedEvent } from '../../server/events/types';
import { post, request } from './http';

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
    request<{ edition: Edition }>(`/api/manage/canonical/tours/review/${encodeURIComponent(id)}/add-night`, post({ mode, name })),
  undo: (changeId: string, editionId: string) => request<{ ok: boolean }>(`/api/canon/changes/${encodeURIComponent(changeId)}/undo`, post({ editionId })),
};

export const lineupApi = {
  // Canonical curation (owner only): confirm an edition into the shared catalog.
  canonicalConfirm: (body: CanonicalConfirmInput) =>
    request<{ applied: boolean; diff: CanonicalDiff; edition?: unknown }>('/api/manage/canonical/confirm', post(body)),
  status: () => request<LineupStatus>('/api/lineup/status'),
  // Owner only: research finders over the last 30 days.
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

import type { ArtistPortrait, PortraitHealthCounts } from '../../server/lineup/types';
import type { ShareSettings } from '../../server/share/types';
import type { EmailImport, MergeField } from '../../server/events/email/types';
import type { TicketFacts } from '../../server/events/email/ticketFacts';
import type { LoggedEvent } from '../../server/events/types';
import type { MilestoneSaved, Prefs, TipsSaved } from '../../server/auth/prefs';
import type { MemberPortraitsResponse } from '../../server/portraits/memberRoutes';
import type { PeopleServer } from '../vaultPeople';
import type { VaultMaterial } from '../vault';
import { post, request } from './http';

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

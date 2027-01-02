import type {
  ArtistPortrait,
  Edition,
  EditionWeekend,
  LookupJob,
  PortraitHealthCounts,
  PortraitSource,
  PortraitStatus,
  SeriesKind,
  SeriesRecord,
  SeriesSummary,
} from '../../server/lineup/types';
import type { Entity, EntityAlias, EntityLink, HistoryEntry } from '../../server/entities/types';
import type { ConfirmRequest } from '../../server/lineup/learning';
import type { CanonicalEditionSummary } from '../../server/entities/canonicalManage';
import type { EditionSuggestion, MergeSummary } from '../../server/lineup/store/types';
import type { DetailCandidate, EventDetails, EventField, LineupSummary, LoggedEvent } from '../../server/events/types';
import type { EventPatch } from '../../server/events/service';
import type { EmailImport } from '../../server/events/email/types';
import type { ArtistSuggestion } from '../../server/events/artists';
import type { LineupFacts } from '../../server/events/scale';
import type { PlaceGuess } from '../../server/events/place';
import type { ArtistPortraitView, MemberPortraitsResponse } from '../../server/portraits/memberRoutes';
import { dehydrateBody, hydrateEvent, type PeopleBook } from '../vaultPeople';
import { allowedInSample, reportBlockedWrite, sampleSource, SAMPLE_WRITE_MESSAGE, SampleRefused, type SampleSource } from '../sampleMode';
import { applyEventMutationToCache, clientApiCache, invalidatedPrefixesFor, persistentTtlFor } from '../clientCache';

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

// With a vault on, the people who went travel as encrypted records. While the
// page has the vault, names in outgoing events become person ids and incoming
// events get their names back; without the keys the people are left out and
// the event is marked (see services/vaultPeople.ts). Set by VaultProvider.
let peopleHooks: { book: PeopleBook | null } | null = null;
export const setPeopleHooks = (hooks: { book: PeopleBook | null } | null): void => {
  peopleHooks = hooks;
};
export const getPeopleHooks = (): { book: PeopleBook | null } | null => peopleHooks;

export async function outgoing(init?: RequestInit): Promise<RequestInit | undefined> {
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
const cacheResetHooks: Array<() => void> = [];

export function registerCacheReset(fn: () => void): void {
  cacheResetHooks.push(fn);
}

export function clearApiCache(): void {
  clientApiCache.clear();
  inFlightGets.clear();
  for (const fn of cacheResetHooks) fn();
}

export function setApiCacheUserScope(scope: string | null): void {
  clientApiCache.setUserScope(scope);
  inFlightGets.clear();
  for (const fn of cacheResetHooks) fn();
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

export async function request<T>(url: string, rawInit?: RequestInit): Promise<T> {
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

export const post = (body?: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body ?? {}) });

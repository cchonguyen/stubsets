// Lightweight, user-scoped persistent read cache for GET /api/* responses.
//
// Invariants:
// - Stores RAW server JSON BEFORE vault companion hydration (`incoming()` in lineupApi.ts),
//   so decrypted vault companion names are NEVER written to browser storage.
// - Keyed by authenticated user scope (set only after `/api/me` settles in Boot.tsx).
//   Switching users, signing out, or entering sample mode wipes persisted entries for other users.
// - `/api/me`, `/api/vault`, polling routes, and non-GET calls are never persisted.
// - Falls back silently to memory-only when storage is unavailable or over quota.

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const STORAGE_PREFIX = 'stubsets:api:v1:';
const MAX_PERSIST_CHARS = 1_500_000;

export const PERSISTENT_CACHE_TTLS: ReadonlyArray<[string, number]> = [
  ['/api/portraits', 30 * 60_000],
  ['/api/canon/venues/suggest', 30 * 60_000],
  ['/api/canon/artists/suggest', 30 * 60_000],
  ['/api/me/prefs', 30 * 60_000],
  ['/api/artist-genres', 20 * 60_000],
  ['/api/events', 15 * 60_000],
  ['/api/entities', 15 * 60_000],
  ['/api/collaborations', 15 * 60_000],
  ['/api/manage/canonical/artists', 15 * 60_000],
  ['/api/manage/canonical/places-and-venues', 15 * 60_000],
  ['/api/entities/history', 10 * 60_000],
  ['/api/imports', 10 * 60_000],
  ['/api/manage/needs-you', 2 * 60_000],
];

export function persistentTtlFor(url: string): number {
  const parsed = new URL(url, 'http://localhost');
  if (parsed.pathname === '/api/portraits') return 30 * 60_000;
  if (parsed.search) return 0;
  for (const [path, ttl] of PERSISTENT_CACHE_TTLS) {
    if (parsed.pathname === path) return ttl;
  }
  return 0;
}

/**
 * Returns the list of cached URL path prefixes invalidated by a mutation to `url`,
 * or `null` when the whole cache should be cleared.
 */
export function invalidatedPrefixesFor(url: string): string[] | null {
  const pathname = new URL(url, 'http://localhost').pathname;
  if (/^\/api\/manage\/canonical\/artists\/[^/]+\/portrait\//.test(pathname)) {
    return ['/api/portraits', '/api/manage/canonical/portraits/health'];
  }
  if (pathname === '/api/manage/canonical/place-cleanup' || pathname === '/api/manage/canonical/place-merge') {
    return ['/api/manage/canonical/places-and-venues', '/api/manage/canonical/place-cleanup'];
  }
  if (
    pathname === '/api/manage/canonical/venue-format' ||
    pathname === '/api/manage/canonical/venue-ties' ||
    pathname === '/api/manage/canonical/venue-merges' ||
    pathname === '/api/manage/canonical/venue-merges/sync'
  ) {
    return ['/api/manage/canonical/places-and-venues', '/api/manage/canonical/venue-format', '/api/manage/canonical/venue-merges'];
  }
  if (pathname === '/api/events' || pathname.startsWith('/api/events/')) {
    return ['/api/events', '/api/portraits', '/api/entities', '/api/manage/needs-you'];
  }
  if (pathname === '/api/artist-genres' || pathname.startsWith('/api/artist-genres/') || pathname.startsWith('/api/artist-orbits')) {
    return ['/api/artist-genres', '/api/artist-orbits'];
  }
  if (pathname === '/api/me/prefs' || pathname.startsWith('/api/me/prefs/')) {
    return ['/api/me/prefs'];
  }
  if (pathname === '/api/imports' || pathname.startsWith('/api/imports/')) {
    return ['/api/imports', '/api/events'];
  }
  if (
    pathname === '/api/entities' ||
    /^\/api\/entities\/[^/]+\/(attrs|aliases|aliases\/remove|links\/remove)$/.test(pathname)
  ) {
    // Non-event entity edits (create, attrs/notes, AKAs, removing a link) never rewrite logged_events.
    return ['/api/entities', '/api/manage/needs-you'];
  }
  if (pathname.startsWith('/api/entities/')) {
    return ['/api/entities', '/api/events', '/api/manage/needs-you'];
  }
  if (pathname === '/api/collaborations' || pathname.startsWith('/api/collaborations/')) {
    return ['/api/collaborations', '/api/entities'];
  }
  return null;
}

interface StoredEntry {
  data: unknown;
  expiresAt: number;
  savedAt: number;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    // Ignore restricted/private storage environments.
  }
  return null;
}

export class ClientApiCache {
  private readonly mem = new Map<string, { data: unknown; expiresAt: number }>();
  private scope: string | null = null;

  constructor(
    private readonly getStorage: () => StorageLike | null = defaultStorage,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private scopePrefix(scope: string): string {
    return `${STORAGE_PREFIX}${encodeURIComponent(scope)}:`;
  }

  private storageKey(url: string): string | null {
    if (!this.scope) return null;
    return `${this.scopePrefix(this.scope)}${url}`;
  }

  setUserScope(nextScope: string | null): void {
    const normalized = nextScope?.trim() || null;
    if (normalized === this.scope) return;
    this.scope = normalized;
    this.mem.clear();
    const storage = this.getStorage();
    if (!storage) return;
    try {
      const keepPrefix = normalized ? this.scopePrefix(normalized) : null;
      const toRemove: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (!k || !k.startsWith(STORAGE_PREFIX)) continue;
        if (!keepPrefix || !k.startsWith(keepPrefix)) toRemove.push(k);
      }
      for (const k of toRemove) storage.removeItem(k);
    } catch {
      // Ignore storage errors.
    }
  }

  getUserScope(): string | null {
    return this.scope;
  }

  get(url: string): unknown | undefined {
    const t = this.now();
    const hit = this.mem.get(url);
    if (hit) {
      if (hit.expiresAt > t) return hit.data;
      this.mem.delete(url);
    }
    const key = this.storageKey(url);
    if (!key) return undefined;
    const storage = this.getStorage();
    if (!storage) return undefined;
    try {
      const raw = storage.getItem(key);
      if (!raw) return undefined;
      const parsed = JSON.parse(raw) as Partial<StoredEntry>;
      if (typeof parsed.expiresAt === 'number' && parsed.expiresAt > t && 'data' in parsed) {
        this.mem.set(url, { data: parsed.data, expiresAt: parsed.expiresAt });
        return parsed.data;
      }
      storage.removeItem(key);
    } catch {
      try {
        storage.removeItem(key);
      } catch {
        // Ignore storage errors.
      }
    }
    return undefined;
  }

  set(url: string, rawData: unknown, memTtlMs: number, persistTtlMs = persistentTtlFor(url)): void {
    const t = this.now();
    const ttl = Math.max(memTtlMs, persistTtlMs);
    if (ttl > 0) {
      this.mem.set(url, { data: rawData, expiresAt: t + ttl });
    }
    if (persistTtlMs <= 0) return;
    const key = this.storageKey(url);
    if (!key) return;
    const storage = this.getStorage();
    if (!storage) return;
    let serialized: string;
    try {
      serialized = JSON.stringify({ data: rawData, expiresAt: t + persistTtlMs, savedAt: t } satisfies StoredEntry);
    } catch {
      return;
    }
    if (serialized.length > MAX_PERSIST_CHARS) return;
    try {
      storage.setItem(key, serialized);
    } catch {
      // On QuotaExceededError, evict oldest entries for this prefix and retry once.
      this.evictOldest(storage, 4);
      try {
        storage.setItem(key, serialized);
      } catch {
        // Stay memory-only if storage remains full.
      }
    }
  }

  invalidate(prefixes: string[] | null): void {
    if (prefixes === null) {
      this.clear();
      return;
    }
    const matches = (url: string): boolean => {
      const pathname = new URL(url, 'http://localhost').pathname;
      return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
    };
    for (const url of [...this.mem.keys()]) {
      if (matches(url)) this.mem.delete(url);
    }
    const storage = this.getStorage();
    if (!storage || !this.scope) return;
    const prefix = this.scopePrefix(this.scope);
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (!k || !k.startsWith(prefix)) continue;
        const url = k.slice(prefix.length);
        if (matches(url)) toRemove.push(k);
      }
      for (const k of toRemove) storage.removeItem(k);
    } catch {
      // Ignore storage errors.
    }
  }

  clear(): void {
    this.mem.clear();
    const storage = this.getStorage();
    if (!storage) return;
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith(STORAGE_PREFIX)) toRemove.push(k);
      }
      for (const k of toRemove) storage.removeItem(k);
    } catch {
      // Ignore storage errors.
    }
  }

  private evictOldest(storage: StorageLike, count: number): void {
    try {
      const entries: Array<{ key: string; savedAt: number }> = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (!k || !k.startsWith(STORAGE_PREFIX)) continue;
        let savedAt = 0;
        try {
          const parsed = JSON.parse(storage.getItem(k) ?? '{}') as { savedAt?: number };
          if (typeof parsed.savedAt === 'number') savedAt = parsed.savedAt;
        } catch {
          // Malformed entry: evict first.
        }
        entries.push({ key: k, savedAt });
      }
      entries.sort((a, b) => a.savedAt - b.savedAt);
      for (const e of entries.slice(0, count)) storage.removeItem(e.key);
    } catch {
      // Ignore storage errors.
    }
  }
}

export const clientApiCache = new ClientApiCache();

const ENTITY_LINKED_EVENT_FIELDS = new Set(['venue', 'city', 'region', 'country', 'series', 'companions', 'personIds']);

function seenArtistKeys(event: unknown): Set<string> {
  const keys = new Set<string>();
  const seen = (event as { seen?: Array<{ key?: string; name?: string; guests?: Array<{ key?: string; name?: string }> }> } | null)?.seen;
  if (!Array.isArray(seen)) return keys;
  for (const act of seen) {
    const k = (act?.key ?? act?.name ?? '').trim().toLowerCase();
    if (k) keys.add(k);
    if (Array.isArray(act?.guests)) {
      for (const g of act.guests) {
        const gk = (g?.key ?? g?.name ?? '').trim().toLowerCase();
        if (gk) keys.add(gk);
      }
    }
  }
  return keys;
}

/**
 * Handles clientApiCache updates after a single-event mutation (`PATCH /api/events/:id`,
 * `DELETE /api/events/:id`, or `POST /api/events/:id/format`) using the RAW server response
 * (before vault companion hydration, so decrypted vault names are never persisted).
 *
 * Returns `true` when handled selectively so the caller skips broad `invalidatedPrefixesFor(url)`.
 */
export function applyEventMutationToCache(
  cache: ClientApiCache,
  url: string,
  method: string,
  rawBody: BodyInit | null | undefined,
  rawResponse: unknown,
): boolean {
  const pathname = new URL(url, 'http://localhost').pathname;

  // PATCH /api/events/:id
  const patchMatch = method === 'PATCH' ? /^\/api\/events\/([^/]+)$/.exec(pathname) : null;
  if (patchMatch) {
    const nextEvent = (rawResponse as { event?: { id?: string } } | null)?.event;
    if (!nextEvent || typeof nextEvent.id !== 'string') return false;

    let patchObj: Record<string, unknown> | null = null;
    if (typeof rawBody === 'string') {
      try {
        const parsed = JSON.parse(rawBody);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) patchObj = parsed as Record<string, unknown>;
      } catch {
        // Fall back to conservative invalidation below if body isn't JSON.
      }
    }

    const cached = cache.get('/api/events') as { events?: Array<{ id?: string }> } | undefined;
    const prevEvent = Array.isArray(cached?.events) ? cached.events.find((e) => e?.id === nextEvent.id) : undefined;
    const toInvalidate = new Set<string>();

    if (cached && Array.isArray(cached.events) && prevEvent) {
      const nextEvents = cached.events.map((e) => (e?.id === nextEvent.id ? nextEvent : e));
      cache.set('/api/events', { ...cached, events: nextEvents }, 15_000);
    } else {
      toInvalidate.add('/api/events');
    }

    if (!patchObj) {
      toInvalidate.add('/api/portraits');
      toInvalidate.add('/api/entities');
      toInvalidate.add('/api/manage/needs-you');
    } else {
      const keys = Object.keys(patchObj);
      const touchedEntityField = keys.some((k) => ENTITY_LINKED_EVENT_FIELDS.has(k));
      if (touchedEntityField) toInvalidate.add('/api/entities');
      if (keys.includes('editionId') || keys.includes('venue') || keys.includes('city')) {
        toInvalidate.add('/api/manage/needs-you');
      }
      if (keys.includes('seen')) {
        let addedNewAct = !prevEvent;
        if (prevEvent) {
          const prevKeys = seenArtistKeys(prevEvent);
          for (const k of seenArtistKeys(nextEvent)) {
            if (!prevKeys.has(k)) {
              addedNewAct = true;
              break;
            }
          }
        }
        if (addedNewAct) {
          toInvalidate.add('/api/portraits');
          toInvalidate.add('/api/entities');
          toInvalidate.add('/api/manage/needs-you');
        }
      }
    }

    if (toInvalidate.size > 0) cache.invalidate([...toInvalidate]);
    return true;
  }

  // DELETE /api/events/:id
  const deleteMatch = method === 'DELETE' ? /^\/api\/events\/([^/]+)$/.exec(pathname) : null;
  if (deleteMatch) {
    const id = decodeURIComponent(deleteMatch[1]);
    const cached = cache.get('/api/events') as { events?: Array<{ id?: string }> } | undefined;
    if (cached && Array.isArray(cached.events)) {
      const nextEvents = cached.events.filter((e) => e?.id !== id);
      cache.set('/api/events', { ...cached, events: nextEvents }, 15_000);
      cache.invalidate(['/api/entities', '/api/manage/needs-you']);
      return true;
    }
    return false;
  }

  // POST /api/events/:id/format
  if (method === 'POST' && /^\/api\/events\/[^/]+\/format$/.test(pathname)) {
    const resObj = rawResponse as { proposed?: boolean; event?: { id?: string } } | null;
    const nextEvent = resObj?.event;
    if (nextEvent && typeof nextEvent.id === 'string') {
      const cached = cache.get('/api/events') as { events?: Array<{ id?: string }> } | undefined;
      if (cached && Array.isArray(cached.events) && cached.events.some((e) => e?.id === nextEvent.id)) {
        const nextEvents = cached.events.map((e) => (e?.id === nextEvent.id ? nextEvent : e));
        cache.set('/api/events', { ...cached, events: nextEvents }, 15_000);
        if (resObj?.proposed) cache.invalidate(['/api/manage/needs-you']);
        return true;
      }
    }
    return false;
  }

  return false;
}

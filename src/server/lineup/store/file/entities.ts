import { createHash } from 'node:crypto';
import type { ArtistIdentity, ArtistPortrait, EditionPerformance, PerformanceGuest } from '../../types';
import type { LoggedEvent } from '../../../events/types';
import type { ArtistGenres, GenreChange } from '../../../events/genres';
import { ArtistAliasRow, CANONICAL_OPERATIONS, Entity, EntityAlias, EntityKind, EntityLink, HistoryEntry } from '../../../entities/types';
import {
  pickMergedPortrait,
  portraitsForCanonicalApply,
  portraitsForCanonicalUndo,
  type SqlActivityRow,
  type SqlArtistImage,
  type SqlCanonicalEntry,
  type SqlEntityImage,
  type SqlEventSeenImage,
  type SqlOwnerAliasImage,
  type SqlOwnerLinkImage,
  type SqlPerformanceImage,
} from '../../../entities/canonicalManage';
import { checkAliases, checkEntities, checkLinks } from '../../../entities/integrity';
import type { ArtistCleanupReport, ArtistCleanupRow } from '../../../entities/artistCleanupCsv';
import { emptyStatusCounts } from '../../../entities/artistCleanupCsv';
import {
  CanonicalApplyResult,
  CanonicalHistoryEntry,
  CanonicalHistoryPage,
  CanonicalHistoryPageOptions,
  CanonicalStoreError,
  CanonicalUndoResult,
  decodeCanonicalHistoryCursor,
  encodeCanonicalHistoryCursor,
  isCanonicalOperation,
  isOlderThanCursor,
  normalizeCanonicalHistoryLimit,
} from '../types';
import { clone, FileRepoBase, type FileState, has, lookup } from './shared';

// ---------------------------------------------------------------------------
// Canonical artist change helpers (migration 0037, file store). "Images" are the same rows the SQL functions
// compare: normalized so that the planner's images and the stored rows line up. Performance rows have no ID
// here (EditionPerformance has none), so they match by edition and artist key, and no ID is made up.
// ---------------------------------------------------------------------------

type Side = 'before' | 'after';
type ImageSection = 'artists' | 'performances' | 'aliases' | 'owner' | 'ownerAliases' | 'ownerLinks' | 'events';
type Images = Record<ImageSection, unknown[]>;
type Canonical = SqlCanonicalEntry['canonical'];

const OPERATIONS: readonly string[] = CANONICAL_OPERATIONS;

function assertCanonicalEntry(entry: SqlCanonicalEntry): void {
  const c = entry?.canonical;
  const sides = c ? [c.artists, c.performances, c.aliases, c.owner, c.ownerAliases, c.ownerLinks, c.events] : [];
  const ok =
    Boolean(entry?.id) &&
    OPERATIONS.includes(entry.operation) &&
    Boolean(c) &&
    typeof c.key === 'string' &&
    Array.isArray(c.ownerTouched) &&
    Array.isArray(c.activity) &&
    sides.every((s) => Array.isArray(s.before) && Array.isArray(s.after));
  if (!ok) throw new CanonicalStoreError('generic', 'The change has no id, a known operation, or a canonical block.');
}

// Stable JSON: keys sorted, undefined read as null, so equal rows give equal text.
export function stableJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, sortKeys(obj[k])]));
  }
  return value === undefined ? null : value;
}

const nArtist = (a: SqlArtistImage) => ({
  key: a.key,
  name: a.name,
  mbid: a.mbid ?? null,
  resolved_at: a.resolved_at ?? null,
  alter_ego_of: a.alter_ego_of ?? null,
});
const nPerf = (p: SqlPerformanceImage) => ({
  id: p.id ?? null,
  edition_id: p.edition_id,
  artist_key: p.artist_key,
  name: p.name,
  days: p.days ?? [],
  stages: p.stages ?? [],
  status: p.status,
  billing: p.billing ?? null,
  confidence: Number(p.confidence),
  sources: p.sources ?? [],
  slot_id: p.slot_id ?? null,
  alias: p.alias ?? null,
  b2b: p.b2b?.length ? p.b2b : null,
  set: p.set ?? null,
  verification: p.verification ?? 'verified',
});
const nAlias = (a: ArtistAliasRow) => ({ alias: a.alias, name: a.name });
const nEntity = (e: SqlEntityImage) => ({
  id: e.id,
  kind: e.kind,
  name: e.name,
  name_normalized: e.name_normalized,
  attrs: e.attrs ?? {},
  merged_into_id: e.merged_into_id ?? null,
});
const nOwnerAlias = (a: SqlOwnerAliasImage) => ({ entity_id: a.entity_id, kind: a.kind, alias: a.alias });
// created_at is left out, as in the SQL state comparison.
const nOwnerLink = (l: SqlOwnerLinkImage) => ({ from_id: l.from_id, to_id: l.to_id, role: l.role });
const nEvent = (e: SqlEventSeenImage) => ({ id: e.id, seen: e.seen ?? null });

function planImages(entry: SqlCanonicalEntry, side: Side): Images {
  const c = entry.canonical;
  return {
    artists: c.artists[side].map(nArtist),
    performances: c.performances[side].map(nPerf),
    aliases: c.aliases[side].map(nAlias),
    owner: c.owner[side].map(nEntity),
    ownerAliases: c.ownerAliases[side].map(nOwnerAlias),
    ownerLinks: c.ownerLinks[side].map(nOwnerLink),
    events: c.events[side].map(nEvent),
  };
}

// The current rows of everything the change touches (the SQL "db" state).
function currentImages(state: FileState, entry: SqlCanonicalEntry): Images {
  const c = entry.canonical;
  const keys = new Set<string>([c.key, ...c.artists.before.map((a) => a.key), ...c.artists.after.map((a) => a.key)]);
  const ownerIds = new Set<string>([...c.owner.before, ...c.owner.after].map((e) => e.id));
  const touched = new Set<string>(c.ownerTouched);
  const aliasKeys = [...c.aliases.before, ...c.aliases.after].map((a) => a.alias);
  const eventIds = [...c.events.before, ...c.events.after].map((e) => e.id);
  const editions = Object.values(state.editions);
  return {
    artists: Object.values(state.artists)
      .filter((a) => keys.has(a.key))
      .map((a) => nArtist({ key: a.key, name: a.name, mbid: a.mbid ?? null, resolved_at: a.resolvedAt ?? null, alter_ego_of: a.alterEgoOf ?? null })),
    performances: editions.flatMap((ed) =>
      ed.performances.filter((p) => keys.has(p.artistKey)).map((p) => nPerf(performanceImage(ed.id, p))),
    ),
    aliases: aliasKeys.flatMap((alias) => (has(state.aliases, alias) ? [nAlias({ alias, name: state.aliases[alias] })] : [])),
    owner: Object.values(state.entities ?? {})
      .filter((e) => e.kind === 'artist' && (ownerIds.has(e.id) || keys.has(e.nameNormalized)))
      .map((e) => nEntity(entityImage(e))),
    ownerAliases: (state.entityAliases ?? [])
      .filter((a) => touched.has(a.entityId))
      .map((a) => nOwnerAlias({ entity_id: a.entityId, kind: a.kind, alias: a.aliasNormalized })),
    ownerLinks: (state.entityLinks ?? [])
      .filter((l) => touched.has(l.fromId) || touched.has(l.toId))
      .map((l) => nOwnerLink({ from_id: l.fromId, to_id: l.toId, role: l.role, created_at: l.createdAt })),
    events: eventIds.flatMap((id) => (lookup(state.events, id) ? [nEvent({ id, seen: state.events[id].seen })] : [])),
  };
}

// The comparison text: each section as sorted row texts, so row order does not matter.
function keyOf(images: Images): string {
  return stableJson(Object.fromEntries(Object.entries(images).map(([section, rows]) => [section, (rows as unknown[]).map(stableJson).sort()])));
}

function fingerprintOf(images: Images): string {
  return createHash('md5').update(keyOf(images)).digest('hex');
}

function performanceImage(editionId: string, p: EditionPerformance): SqlPerformanceImage {
  return {
    id: null,
    edition_id: editionId,
    artist_key: p.artistKey,
    name: p.name,
    days: p.days,
    stages: p.stages,
    status: p.status,
    billing: p.billing ?? null,
    confidence: p.confidence,
    sources: p.sources,
    slot_id: p.slotId ?? null,
    alias: p.alias ?? null,
    b2b: p.b2b ?? null,
    set: p.set ?? null,
    guests: p.guests ?? [],
    verification: p.verification ?? 'verified',
    schedule: p.schedule ?? [],
  };
}

function entityImage(e: Entity): SqlEntityImage {
  return { id: e.id, kind: e.kind, name: e.name, name_normalized: e.nameNormalized, attrs: e.attrs, merged_into_id: e.mergedIntoId ?? null };
}

// Refuses the write before anything changes: the "to" side must point at rows that exist.
function checkWritable(state: FileState, c: Canonical, to: Side): void {
  if (c.owner[to].some((e) => !lookup(state.entities, e.id)) || c.events[to].some((e) => !lookup(state.events, e.id))) {
    throw new CanonicalStoreError('stale', 'Preview is out of date; review it again');
  }
  if (c.performances[to].some((p) => !lookup(state.editions, p.edition_id))) {
    throw new CanonicalStoreError('generic', 'A performance points at an edition that does not exist.');
  }
}

// Writes the "to" side over the "from" side, in the SQL order: remove the from rows, insert the to rows,
// update owner records in place, replace the touched owner aliases and links, then rewrite the seen text.
function writeSide(state: FileState, c: Canonical, from: Side, to: Side, at: string): void {
  for (const a of c.artists[from]) delete state.artists[a.key];
  for (const a of c.artists[to]) {
    state.artists[a.key] = {
      key: a.key,
      name: a.name,
      ...(a.mbid != null ? { mbid: a.mbid } : {}),
      ...(a.resolved_at != null ? { resolvedAt: a.resolved_at } : {}),
      ...(a.alter_ego_of != null ? { alterEgoOf: a.alter_ego_of } : {}),
    };
  }

  // A row keeps the fields the image does not carry (mbid, oneAct) when a row in the same edition is replaced.
  const removed: Array<{ editionId: string; row: EditionPerformance; used: boolean }> = [];
  for (const p of c.performances[from]) {
    const edition = lookup(state.editions, p.edition_id);
    const at = edition ? edition.performances.findIndex((x) => x.artistKey === p.artist_key) : -1;
    if (edition && at >= 0) removed.push({ editionId: p.edition_id, row: edition.performances.splice(at, 1)[0], used: false });
  }
  for (const p of c.performances[to]) {
    const pick =
      removed.find((r) => !r.used && r.editionId === p.edition_id && r.row.artistKey === p.artist_key) ??
      removed.find((r) => !r.used && r.editionId === p.edition_id);
    if (pick) pick.used = true;
    state.editions[p.edition_id].performances.push({ ...(pick?.row ?? {}), ...performanceOf(p) } as EditionPerformance);
  }

  for (const a of c.aliases[from]) delete state.aliases[a.alias];
  for (const a of c.aliases[to]) state.aliases[a.alias] = a.name;

  for (const e of c.owner[to]) {
    const cur = state.entities![e.id];
    cur.kind = e.kind as Entity['kind'];
    cur.name = e.name;
    cur.nameNormalized = e.name_normalized;
    cur.attrs = e.attrs;
    if (e.merged_into_id) cur.mergedIntoId = e.merged_into_id;
    else delete cur.mergedIntoId;
  }

  const touched = new Set<string>(c.ownerTouched);
  state.entityAliases = [
    ...(state.entityAliases ?? []).filter((a) => !touched.has(a.entityId)),
    ...c.ownerAliases[to].map((a) => ({ entityId: a.entity_id, kind: a.kind as EntityAlias['kind'], aliasNormalized: a.alias })),
  ];
  state.entityLinks = [
    ...(state.entityLinks ?? []).filter((l) => !touched.has(l.fromId) && !touched.has(l.toId)),
    ...c.ownerLinks[to].map((l) => ({
      fromId: l.from_id,
      toId: l.to_id,
      role: l.role as EntityLink['role'],
      createdAt: l.created_at ?? at,
    })),
  ];

  for (const ev of c.events[to]) state.events[ev.id].seen = ev.seen as LoggedEvent['seen'];
}

function performanceOf(p: SqlPerformanceImage): EditionPerformance {
  return {
    artistKey: p.artist_key,
    name: p.name,
    days: p.days,
    stages: p.stages,
    status: p.status,
    billing: (p.billing ?? undefined) as EditionPerformance['billing'],
    confidence: p.confidence,
    sources: p.sources as EditionPerformance['sources'],
    slotId: p.slot_id ?? undefined,
    alias: p.alias ?? undefined,
    b2b: p.b2b?.length ? p.b2b : undefined,
    set: p.set ?? undefined,
    guests: p.guests?.length ? (p.guests as PerformanceGuest[]) : undefined,
  };
}

// Seen-text activity for an Undo: the text before the Undo ("after" side) and the restored text, per changed event.
function undoActivity(c: Canonical): SqlActivityRow[] {
  const before = new Map(c.events.before.map((e) => [e.id, e.seen] as const));
  return c.events.after.flatMap((a) => {
    if (!before.has(a.id)) return [];
    const restored = before.get(a.id);
    if (stableJson(a.seen) === stableJson(restored)) return [];
    return [{ event_id: a.id, action: 'update' as const, field: 'seen', before: a.seen, after: restored, sensitive: false }];
  });
}

function pushActivity(state: FileState, rows: SqlActivityRow[], at: string): void {
  const log = (state.activity ??= []);
  rows.forEach((row, i) =>
    log.push({
      id: `${at}-${log.length}-${i}`,
      eventId: row.event_id,
      action: row.action,
      field: row.field,
      before: row.before,
      after: row.after,
      sensitive: row.sensitive,
      at,
      userId: null,
    }),
  );
}

export class FileEntitiesRepo extends FileRepoBase {
  // Canonical artist change, migration 0037 in the file store. Same checks as the SQL functions: the current
  // rows must equal the plan's "before" side (apply) or "after" side (Undo), and the fingerprint must match.
  // Every check runs before the first write. Owner only (scopedFileStore refuses other members).
  async canonicalArtistFingerprint(entry: SqlCanonicalEntry): Promise<string> {
    assertCanonicalEntry(entry);
    return fingerprintOf(currentImages(await this.load(), entry));
  }

  async applyCanonicalArtistChange(entry: SqlCanonicalEntry, fingerprint: string): Promise<CanonicalApplyResult> {
    assertCanonicalEntry(entry);
    return this.serializeCanonical(async () => {
      const state = await this.load();
      const current = currentImages(state, entry);
      if (keyOf(current) !== keyOf(planImages(entry, 'before')) || fingerprintOf(current) !== fingerprint) {
        throw new CanonicalStoreError('stale', 'Preview is out of date; review it again');
      }
      if (lookup(state.canonicalChanges, entry.id)) throw new CanonicalStoreError('generic', 'That change is already recorded.');
      const c = entry.canonical;
      const beforeKeys = c.artists.before.map((a) => a.key);
      const afterKeys = c.artists.after.map((a) => a.key);
      const portraitTouched = [...new Set([c.key, ...beforeKeys, ...afterKeys])];
      const beforePortraits = portraitTouched
        .map((k) => lookup(state.artistPortraits, k))
        .filter((p): p is ArtistPortrait => Boolean(p))
        .map((p) => clone(p));
      await this.mutateCanonical(state, () => {
        checkWritable(state, c, 'after');
        writeSide(state, c, 'before', 'after', entry.createdAt);
        // Mirror Postgres 0037 ON DELETE CASCADE on deleted before keys, then restore/re-key per §6.3.
        if (state.artistPortraits) {
          for (const k of beforeKeys) delete state.artistPortraits[k];
        }
        if (beforePortraits.length > 0) {
          const restored = portraitsForCanonicalApply({
            operation: entry.operation,
            key: c.key,
            beforeKeys,
            afterKeys,
            beforePortraits,
          });
          state.artistPortraits ??= {};
          for (const p of restored) state.artistPortraits[p.artistKey] = clone(p);
        }
        pushActivity(state, c.activity, entry.createdAt);
        state.canonicalChanges = {
          ...state.canonicalChanges,
          [entry.id]: {
            entry: clone(entry),
            ...(beforePortraits.length > 0 ? { beforePortraits: clone(beforePortraits) } : {}),
          },
        };
      });
      return { id: entry.id, operation: entry.operation };
    });
  }

  async undoCanonicalArtistChange(historyId: string): Promise<CanonicalUndoResult> {
    return this.serializeCanonical(async () => {
      const state = await this.load();
      const stored = lookup(state.canonicalChanges, historyId);
      if (!stored) throw new CanonicalStoreError('generic', 'No such change.');
      if (stored.undoneAt) throw new CanonicalStoreError('stale', 'That change was already undone.');
      const entry = stored.entry;
      const c = entry.canonical;
      if (keyOf(currentImages(state, entry)) !== keyOf(planImages(entry, 'after'))) {
        throw new CanonicalStoreError('stale', 'Those records changed after this. Undo the later change first.');
      }
      const beforeKeys = c.artists.before.map((a) => a.key);
      const afterKeys = c.artists.after.map((a) => a.key);
      const portraitTouched = [...new Set([c.key, ...beforeKeys, ...afterKeys])];
      const currentPortraits = portraitTouched
        .map((k) => lookup(state.artistPortraits, k))
        .filter((p): p is ArtistPortrait => Boolean(p))
        .map((p) => clone(p));
      const now = new Date().toISOString();
      await this.mutateCanonical(state, () => {
        checkWritable(state, c, 'before');
        writeSide(state, c, 'after', 'before', now);
        // Mirror Postgres 0037 ON DELETE CASCADE on deleted after keys, then restore pre-change portraits per §6.3.
        if (state.artistPortraits) {
          for (const k of afterKeys) delete state.artistPortraits[k];
        }
        const restored = portraitsForCanonicalUndo({
          operation: entry.operation,
          key: c.key,
          beforeKeys,
          afterKeys,
          currentPortraits,
          savedBeforePortraits: stored.beforePortraits ? clone(stored.beforePortraits) : undefined,
        });
        if (restored.length > 0) {
          state.artistPortraits ??= {};
          for (const p of restored) state.artistPortraits[p.artistKey] = clone(p);
        }
        pushActivity(state, undoActivity(c), now);
        stored.undoneAt = now;
      });
      return { id: historyId, undone: true };
    });
  }

  // canonical_artist_cleanup() (0060): single-transaction parity for tests and local store.
  async runArtistCleanup(
    rows: ArtistCleanupRow[],
    opts: { dryRun: boolean; actor: string; reason: string },
    ownerUserId?: string,
  ): Promise<ArtistCleanupReport> {
    const state = await this.load();
    const snapshot = clone(state);
    try {
      state.artists ??= {};
      state.aliases ??= {};
      state.blocklist ??= [];
      state.artistGenres ??= {};
      state.genreChanges ??= [];
      state.owners ??= {};

      const counts = emptyStatusCounts();
      const failedResolutions: ArtistCleanupReport['failedResolutions'] = [];
      let performancesMigrated = 0;
      let performancesDeduped = 0;
      let newArtistsInserted = 0;
      let parentStubsInserted = 0;
      let ownerEventsUpdated = 0;
      const deprecatedKeys: string[] = [];
      const invalidNorms = new Set<string>();

      // Pre-rename snapshot so artist:<Original> targets resolve pre-rename names.
      const origByName = new Map<string, ArtistIdentity>();
      for (const a of Object.values(state.artists)) {
        if (!origByName.has(a.name)) origByName.set(a.name, clone(a));
      }

      // Universe fallback: acts in seen_act_names(), artist_genres, or owner entities without a canonical_artists row.
      const universeByKey = new Map<string, string>();
      for (const ev of Object.values(state.events)) {
        if (ev.deletedAt || !Array.isArray(ev.seen)) continue;
        for (const a of ev.seen) {
          const k = typeof a?.key === 'string' ? a.key.trim() : '';
          const n = typeof a?.name === 'string' ? a.name.trim() : '';
          if (k && n && !a.name.startsWith('v1:') && !universeByKey.has(k)) universeByKey.set(k, n);
        }
      }
      for (const g of Object.values(state.artistGenres)) {
        if (g.key && g.name?.trim() && !universeByKey.has(g.key)) universeByKey.set(g.key, g.name.trim());
      }
      const entHolder = this.holder(state, ownerUserId);
      for (const e of Object.values(entHolder.entities ?? {})) {
        if (e.kind === 'artist' && !e.mergedIntoId && e.nameNormalized && e.name && !universeByKey.has(e.nameNormalized)) {
          universeByKey.set(e.nameNormalized, e.name);
        }
      }
      const findUniverse = (name: string, key: string): { key: string; name: string } | undefined => {
        for (const [k, n] of universeByKey) {
          if (n === name || (key && k === key)) return { key: k, name: n };
        }
        return undefined;
      };

      const findSource = (mbid: string, artist: string, artistKey: string): ArtistIdentity | undefined => {
        if (mbid) {
          const byMbid = Object.values(state.artists).find((a) => a.mbid === mbid);
          if (byMbid) return byMbid;
        }
        const byName = Object.values(state.artists).find((a) => a.name === artist);
        if (byName) return byName;
        if (artistKey) return state.artists[artistKey];
        return undefined;
      };

      const findTarget = (rawKey: string, normKey: string, allowUniverse = false): ArtistIdentity | undefined => {
        if (rawKey.startsWith('mbid:')) {
          const mbid = rawKey.slice('mbid:'.length);
          return Object.values(state.artists).find((a) => a.mbid === mbid);
        }
        if (rawKey.startsWith('artist:')) {
          const rawName = rawKey.slice('artist:'.length);
          const orig = origByName.get(rawName);
          if (orig && state.artists[orig.key]) return state.artists[orig.key];
          if (normKey && state.artists[normKey]) return state.artists[normKey];
          if (allowUniverse) {
            const u = findUniverse(rawName, normKey);
            if (u) {
              const promoted: ArtistIdentity = { key: u.key, name: u.name };
              state.artists[u.key] = promoted;
              return promoted;
            }
          }
        }
        return undefined;
      };

      const isOwnerEvent = (eventId: string): boolean => {
        if (!ownerUserId) return true;
        const owner = state.owners?.[`event:${eventId}`];
        return owner === undefined || owner === ownerUserId;
      };

      const recordGenreDelete = (artistKey: string, tag: string) => {
        for (const [id, g] of Object.entries(state.artistGenres ?? {})) {
          if (g.key !== artistKey) continue;
          state.genreChanges!.push({
            id: crypto.randomUUID(),
            key: g.key,
            source: g.source,
            at: new Date().toISOString(),
            actor: opts.actor as GenreChange['actor'],
            reason: `${opts.reason} (${tag})`,
            before: clone(g),
            after: null,
          });
          delete state.artistGenres![id];
        }
      };

      const order = ['invalid_non_artist', 'merge_duplicate', 'remap_set', 'split_multi_artist', 'rename', 'link_alter_ego'] as const;
      const sorted = [...rows].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.line - b.line);

      for (const r of sorted) {
        counts[r.status] = (counts[r.status] ?? 0) + 1;
        const src = findSource(r.mbid, r.artist, r.artistKey);

        if (r.status === 'invalid_non_artist') {
          const norm = r.artistKey || r.artist.trim().toLowerCase();
          invalidNorms.add(norm);
          const existingBl = state.blocklist.find((b) => b.domain === '*' && b.normalized === norm);
          if (existingBl) {
            existingBl.rejections += 1;
            if (r.invalidReason) existingBl.reason = r.invalidReason;
          } else {
            state.blocklist.push({ domain: '*', normalized: norm, rejections: 1, ...(r.invalidReason ? { reason: r.invalidReason } : {}) });
          }
          if (src) {
            deprecatedKeys.push(src.key);
            for (const ed of Object.values(state.editions)) {
              ed.performances = ed.performances.filter((p) => p.artistKey !== src.key);
            }
            recordGenreDelete(src.key, 'invalid_non_artist');
            for (const a of Object.values(state.artists)) {
              if (a.alterEgoOf === src.key) delete a.alterEgoOf;
            }
            if (state.artistPortraits) delete state.artistPortraits[src.key];
            delete state.artists[src.key];
          }
          for (const ev of Object.values(state.events)) {
            if (ev.deletedAt || !Array.isArray(ev.seen) || !isOwnerEvent(ev.id)) continue;
            const next = ev.seen.filter((s) => !((src && s.key === src.key) || (r.artistKey && s.key === r.artistKey) || s.name === r.artist));
            if (next.length !== ev.seen.length) {
              ev.seen = next;
              ownerEventsUpdated += 1;
            }
          }
        } else if (r.status === 'merge_duplicate' || r.status === 'remap_set') {
          const tgt = findTarget(r.canonicalKey, r.canonicalTargetKey, true);
          if (!tgt) {
            failedResolutions.push({ line: r.line, artist: r.artist, status: r.status, targetKey: r.canonicalKey, reason: 'Target artist not found' });
            continue;
          }
          if (r.artistKey && r.artistKey !== tgt.key) {
            state.aliases[r.artistKey] = tgt.name;
          }
          if (src && src.key !== tgt.key) {
            deprecatedKeys.push(src.key);
            if (r.status === 'merge_duplicate' && src.mbid && !tgt.mbid) {
              tgt.mbid = src.mbid;
            }
            for (const ed of Object.values(state.editions)) {
              const moved: EditionPerformance[] = [];
              for (const p of ed.performances) {
                if (p.artistKey !== src.key) {
                  moved.push(p);
                  continue;
                }
                const existing = ed.performances.find((x) => x !== p && x.artistKey === tgt.key && (x.slotId ?? '') === (p.slotId ?? ''));
                if (existing) {
                  existing.days = [...new Set([...existing.days, ...p.days])].sort();
                  existing.stages = [...new Set([...existing.stages, ...p.stages])];
                  existing.billing = existing.billing ?? p.billing;
                  existing.sources = [...existing.sources, ...p.sources];
                  if (r.status === 'remap_set' && !existing.set) existing.set = r.setQualifier || p.set;
                  performancesDeduped += 1;
                } else {
                  moved.push({
                    ...p,
                    artistKey: tgt.key,
                    name: tgt.name,
                    ...(r.status === 'remap_set' && r.setQualifier ? { set: r.setQualifier } : {}),
                  });
                  performancesMigrated += 1;
                }
              }
              ed.performances = moved;
            }
            if (r.status === 'merge_duplicate') {
              for (const g of Object.values(state.artistGenres)) {
                if (g.key !== src.key) continue;
                const tgtId = `${g.source}|${tgt.key}`;
                if (!state.artistGenres[tgtId]) {
                  const copied: ArtistGenres = { ...clone(g), key: tgt.key, name: tgt.name, ...(tgt.mbid ? { mbid: tgt.mbid } : {}) };
                  state.artistGenres[tgtId] = copied;
                  state.genreChanges.push({
                    id: crypto.randomUUID(),
                    key: tgt.key,
                    source: g.source,
                    at: new Date().toISOString(),
                    actor: opts.actor as GenreChange['actor'],
                    reason: `${opts.reason} (merge_duplicate copy)`,
                    before: null,
                    after: clone(copied),
                  });
                }
              }
            }
            recordGenreDelete(src.key, r.status);
            for (const [ak, av] of Object.entries(state.aliases)) {
              if (av === src.name) state.aliases[ak] = tgt.name;
            }
            for (const a of Object.values(state.artists)) {
              if (a.alterEgoOf === src.key) a.alterEgoOf = tgt.key;
            }
            if (state.artistPortraits) {
              const chosen = pickMergedPortrait(tgt.key, lookup(state.artistPortraits, src.key), lookup(state.artistPortraits, tgt.key));
              delete state.artistPortraits[src.key];
              if (chosen) state.artistPortraits[tgt.key] = clone(chosen);
            }
            delete state.artists[src.key];
          }
          for (const ev of Object.values(state.events)) {
            if (ev.deletedAt || !Array.isArray(ev.seen) || !isOwnerEvent(ev.id)) continue;
            let changed = false;
            for (const s of ev.seen) {
              if ((src && s.key === src.key) || (r.artistKey && s.key === r.artistKey) || s.name === r.artist) {
                changed = true;
                s.key = tgt.key;
                s.name = tgt.name;
                if (r.status === 'remap_set' && r.setQualifier && !s.set) s.set = r.setQualifier;
              }
            }
            if (changed) ownerEventsUpdated += 1;
          }
        } else if (r.status === 'split_multi_artist') {
          const resolved: ArtistIdentity[] = [];
          for (const item of r.splitItems) {
            let t = findTarget(item.key, item.normalizedKey);
            if (!t && item.key === 'NEW' && item.normalizedKey) {
              t = state.artists[item.normalizedKey];
              if (!t) {
                t = { key: item.normalizedKey, name: item.name };
                state.artists[t.key] = t;
                newArtistsInserted += 1;
              }
            }
            if (!t) {
              failedResolutions.push({ line: r.line, artist: r.artist, status: r.status, targetKey: item.key, reason: `Split constituent not found: ${item.name}` });
            } else {
              resolved.push(t);
            }
          }
          if (resolved.length < 2) continue;

          if (src) {
            deprecatedKeys.push(src.key);
            for (const ed of Object.values(state.editions)) {
              const nextPerfs: EditionPerformance[] = [];
              for (const p of ed.performances) {
                if (p.artistKey !== src.key) {
                  nextPerfs.push(p);
                  continue;
                }
                const slotId = p.slotId || crypto.randomUUID();
                for (let i = 0; i < resolved.length; i++) {
                  const c = resolved[i];
                  const b2b = resolved.filter((_, idx) => idx !== i).map((x) => x.key);
                  const existing = ed.performances.find((x) => x.artistKey === c.key && (x.slotId ?? '') === slotId);
                  if (existing) {
                    if (r.comboAlias && !existing.alias) existing.alias = r.comboAlias;
                    if ((r.setQualifier || p.set) && !existing.set) existing.set = r.setQualifier || p.set;
                    performancesDeduped += 1;
                  } else {
                    nextPerfs.push({
                      ...clone(p),
                      artistKey: c.key,
                      name: c.name,
                      slotId,
                      b2b,
                      ...(r.comboAlias ? { alias: r.comboAlias } : {}),
                      ...(r.setQualifier || p.set ? { set: r.setQualifier || p.set } : {}),
                    });
                    performancesMigrated += 1;
                  }
                }
              }
              ed.performances = nextPerfs;
            }
            recordGenreDelete(src.key, 'split_multi_artist');
            for (const a of Object.values(state.artists)) {
              if (a.alterEgoOf === src.key) delete a.alterEgoOf;
            }
            if (state.artistPortraits) delete state.artistPortraits[src.key];
            delete state.artists[src.key];
          }
          for (const ev of Object.values(state.events)) {
            if (ev.deletedAt || !Array.isArray(ev.seen) || !isOwnerEvent(ev.id)) continue;
            let changed = false;
            const nextSeen: typeof ev.seen = [];
            for (const s of ev.seen) {
              if ((src && s.key === src.key) || (r.artistKey && s.key === r.artistKey) || s.name === r.artist) {
                changed = true;
                const slotId = s.slotId || crypto.randomUUID();
                for (let i = 0; i < resolved.length; i++) {
                  const c = resolved[i];
                  const b2b = resolved.filter((_, idx) => idx !== i).map((x) => x.key);
                  nextSeen.push({
                    ...clone(s),
                    key: c.key,
                    name: c.name,
                    slotId,
                    b2b,
                    ...(r.comboAlias ? { alias: r.comboAlias } : {}),
                    ...(r.setQualifier ? { set: r.setQualifier } : {}),
                  });
                }
              } else {
                nextSeen.push(s);
              }
            }
            if (changed) {
              ev.seen = nextSeen;
              ownerEventsUpdated += 1;
            }
          }
        } else if (r.status === 'rename') {
          let effectiveSrc = src;
          if (!effectiveSrc) {
            const univ = findUniverse(r.artist, r.artistKey);
            if (!univ) {
              failedResolutions.push({ line: r.line, artist: r.artist, status: r.status, targetKey: r.canonicalArtist, reason: 'Source artist not found' });
              continue;
            }
            const nextKey = r.canonicalNewKey || univ.key;
            if (nextKey !== univ.key) {
              for (const g of Object.values(state.artistGenres)) {
                if (g.key !== univ.key) continue;
                const tgtId = `${g.source}|${nextKey}`;
                if (!state.artistGenres[tgtId]) {
                  const moved: ArtistGenres = { ...clone(g), key: nextKey, name: r.canonicalArtist };
                  state.artistGenres[tgtId] = moved;
                  state.genreChanges.push({
                    id: crypto.randomUUID(),
                    key: nextKey,
                    source: g.source,
                    at: new Date().toISOString(),
                    actor: opts.actor as GenreChange['actor'],
                    reason: `${opts.reason} (rename move)`,
                    before: null,
                    after: clone(moved),
                  });
                }
              }
              recordGenreDelete(univ.key, 'rename');
            }
            if (r.artistKey && r.artistKey !== nextKey) state.aliases[r.artistKey] = r.canonicalArtist;
            for (const [ak, av] of Object.entries(state.aliases)) {
              if (av === r.artist) state.aliases[ak] = r.canonicalArtist;
            }
            for (const ev of Object.values(state.events)) {
              if (ev.deletedAt || !Array.isArray(ev.seen) || !isOwnerEvent(ev.id)) continue;
              let changed = false;
              for (const s of ev.seen) {
                if (s.key === univ.key || (r.artistKey && s.key === r.artistKey) || s.name === r.artist) {
                  changed = true;
                  s.key = nextKey;
                  s.name = r.canonicalArtist;
                  if (r.setQualifier && !s.set) s.set = r.setQualifier;
                }
              }
              if (changed) ownerEventsUpdated += 1;
            }
            if (!r.alterEgoOf) continue;
            effectiveSrc = state.artists[nextKey] ?? (state.artists[nextKey] = { key: nextKey, name: r.canonicalArtist });
          }
          let finalArtist = effectiveSrc;
          if (!r.canonicalNewKey || r.canonicalNewKey === effectiveSrc.key) {
            effectiveSrc.name = r.canonicalArtist;
            if (r.setQualifier) {
              for (const ed of Object.values(state.editions)) {
                for (const p of ed.performances) {
                  if (p.artistKey === effectiveSrc.key && !p.set) p.set = r.setQualifier;
                }
              }
            }
          } else {
            let tgt = state.artists[r.canonicalNewKey];
            if (!tgt) {
              tgt = { ...clone(effectiveSrc), key: r.canonicalNewKey, name: r.canonicalArtist };
              state.artists[tgt.key] = tgt;
            } else if (effectiveSrc.mbid && !tgt.mbid) {
              tgt.mbid = effectiveSrc.mbid;
            }
            for (const ed of Object.values(state.editions)) {
              const nextPerfs: EditionPerformance[] = [];
              for (const p of ed.performances) {
                if (p.artistKey !== effectiveSrc.key) {
                  nextPerfs.push(p);
                  continue;
                }
                const existing = ed.performances.find((x) => x !== p && x.artistKey === tgt.key && (x.slotId ?? '') === (p.slotId ?? ''));
                if (existing) {
                  existing.days = [...new Set([...existing.days, ...p.days])].sort();
                  existing.stages = [...new Set([...existing.stages, ...p.stages])];
                  existing.sources = [...existing.sources, ...p.sources];
                  if (r.setQualifier && !existing.set) existing.set = r.setQualifier;
                  performancesDeduped += 1;
                } else {
                  nextPerfs.push({ ...p, artistKey: tgt.key, name: r.canonicalArtist, ...(r.setQualifier && !p.set ? { set: r.setQualifier } : {}) });
                  performancesMigrated += 1;
                }
              }
              ed.performances = nextPerfs;
            }
            for (const g of Object.values(state.artistGenres)) {
              if (g.key !== effectiveSrc.key) continue;
              const tgtId = `${g.source}|${tgt.key}`;
              if (!state.artistGenres[tgtId]) {
                const moved: ArtistGenres = { ...clone(g), key: tgt.key, name: r.canonicalArtist };
                state.artistGenres[tgtId] = moved;
                state.genreChanges.push({
                  id: crypto.randomUUID(),
                  key: tgt.key,
                  source: g.source,
                  at: new Date().toISOString(),
                  actor: opts.actor as GenreChange['actor'],
                  reason: `${opts.reason} (rename move)`,
                  before: null,
                  after: clone(moved),
                });
              }
            }
            recordGenreDelete(effectiveSrc.key, 'rename');
            for (const a of Object.values(state.artists)) {
              if (a.alterEgoOf === effectiveSrc.key) a.alterEgoOf = tgt.key;
            }
            if (state.artistPortraits) {
              const chosen = pickMergedPortrait(tgt.key, lookup(state.artistPortraits, effectiveSrc.key), lookup(state.artistPortraits, tgt.key));
              delete state.artistPortraits[effectiveSrc.key];
              if (chosen) state.artistPortraits[tgt.key] = clone(chosen);
            }
            delete state.artists[effectiveSrc.key];
            finalArtist = tgt;
          }
          if (r.artistKey && r.artistKey !== finalArtist.key) state.aliases[r.artistKey] = r.canonicalArtist;
          for (const [ak, av] of Object.entries(state.aliases)) {
            if (av === r.artist) state.aliases[ak] = r.canonicalArtist;
          }
          for (const ev of Object.values(state.events)) {
            if (ev.deletedAt || !Array.isArray(ev.seen) || !isOwnerEvent(ev.id)) continue;
            let changed = false;
            for (const s of ev.seen) {
              if ((r.artistKey && s.key === r.artistKey) || s.name === r.artist) {
                changed = true;
                s.key = finalArtist.key;
                s.name = r.canonicalArtist;
                if (r.setQualifier && !s.set) s.set = r.setQualifier;
              }
            }
            if (changed) ownerEventsUpdated += 1;
          }
          if (r.alterEgoOf) {
            let parent = findTarget(r.alterEgoOfKey, r.alterEgoTargetKey);
            if (!parent && r.alterEgoOfKey === 'NEW' && r.alterEgoTargetKey) {
              parent = state.artists[r.alterEgoTargetKey];
              if (!parent) {
                parent = { key: r.alterEgoTargetKey, name: r.alterEgoOf };
                state.artists[parent.key] = parent;
                parentStubsInserted += 1;
              }
            }
            if (!parent) {
              failedResolutions.push({ line: r.line, artist: r.artist, status: r.status, targetKey: r.alterEgoOfKey, reason: `Alter-ego parent not found: ${r.alterEgoOf}` });
            } else {
              finalArtist.alterEgoOf = parent.key;
            }
          }
        } else if (r.status === 'link_alter_ego') {
          let effectiveSrc = src;
          if (!effectiveSrc) {
            const univ = findUniverse(r.artist, r.artistKey);
            if (univ) {
              effectiveSrc = state.artists[univ.key] ?? (state.artists[univ.key] = { key: univ.key, name: univ.name });
            }
          }
          if (!effectiveSrc) {
            failedResolutions.push({ line: r.line, artist: r.artist, status: r.status, targetKey: r.artist, reason: 'Alter-ego artist not found' });
            continue;
          }
          let parent = findTarget(r.alterEgoOfKey, r.alterEgoTargetKey);
          if (!parent && r.alterEgoOfKey === 'NEW' && r.alterEgoTargetKey) {
            parent = state.artists[r.alterEgoTargetKey];
            if (!parent) {
              parent = { key: r.alterEgoTargetKey, name: r.alterEgoOf };
              state.artists[parent.key] = parent;
              parentStubsInserted += 1;
            }
          }
          if (!parent) {
            failedResolutions.push({ line: r.line, artist: r.artist, status: r.status, targetKey: r.alterEgoOfKey, reason: `Alter-ego parent not found: ${r.alterEgoOf}` });
          } else {
            effectiveSrc.alterEgoOf = parent.key;
          }
        }
      }

      const remainingDeprecatedActive = deprecatedKeys.filter((k) => Boolean(state.artists[k])).length;
      const orphanedPerformances = Object.values(state.editions)
        .flatMap((e) => e.performances)
        .filter((p) => !state.artists[p.artistKey]).length;
      const missingBlocklistEntries = [...invalidNorms].filter((n) => !state.blocklist.some((b) => b.domain === '*' && b.normalized === n)).length;

      const report: ArtistCleanupReport = {
        dryRun: opts.dryRun,
        counts,
        totalRows: sorted.length,
        performancesMigrated,
        performancesDeduped,
        newArtistsInserted,
        parentStubsInserted,
        ownerEventsUpdated,
        failedResolutions,
        assertions: {
          remainingDeprecatedActive,
          orphanedPerformances,
          missingBlocklistEntries,
        },
      };

      if (opts.dryRun) {
        this.state = snapshot;
      } else {
        await this.save();
      }
      return report;
    } catch (err) {
      this.state = snapshot;
      throw err;
    }
  }

  // Personal & canonical entity tables ------------------------------------

  async listEntitiesFor(uid: string | undefined) {
    const state = await this.load();
    return clone(Object.values(this.holder(state, uid).entities ?? {}));
  }

  async addEntitiesFor(uid: string | undefined, entities: Entity[]) {
    const state = await this.load();
    const h = this.holder(state, uid);
    const all = new Map(Object.entries(h.entities ?? {}));
    const fresh = [...new Map(entities.filter((e) => !all.has(e.id)).map((e) => [e.id, e])).values()];
    checkEntities(all, fresh);
    h.entities = { ...h.entities };
    for (const e of fresh) h.entities[e.id] = clone(e);
    await this.save();
  }

  async listEntityAliasesFor(uid: string | undefined) {
    const state = await this.load();
    return clone(this.holder(state, uid).entityAliases ?? []);
  }

  async addEntityAliasesFor(uid: string | undefined, aliases: EntityAlias[]) {
    const state = await this.load();
    const h = this.holder(state, uid);
    const existing = h.entityAliases ?? [];
    const held = new Set(existing.map((a) => `${a.kind}\u0000${a.aliasNormalized}\u0000${a.entityId}`));
    const fresh = aliases.filter((a) => !held.has(`${a.kind}\u0000${a.aliasNormalized}\u0000${a.entityId}`));
    checkAliases(new Map(Object.entries(h.entities ?? {})), existing, fresh);
    const seen = new Set<string>();
    h.entityAliases = [
      ...existing,
      ...fresh.filter((a) => {
        const k = `${a.kind}\u0000${a.aliasNormalized}`;
        return !seen.has(k) && seen.add(k);
      }).map(clone),
    ];
    await this.save();
  }

  async listEntityLinksFor(uid: string | undefined) {
    const state = await this.load();
    return clone(this.holder(state, uid).entityLinks ?? []);
  }

  async addEntityLinksFor(uid: string | undefined, links: EntityLink[]) {
    const state = await this.load();
    const h = this.holder(state, uid);
    const existing = h.entityLinks ?? [];
    const pk = (l: EntityLink) => `${l.fromId}\u0000${l.toId}\u0000${l.role}`;
    const have = new Set(existing.map(pk));
    const fresh = [...new Map(links.filter((l) => !have.has(pk(l))).map((l) => [pk(l), l])).values()];
    checkLinks(new Map(Object.entries(h.entities ?? {})), fresh);
    h.entityLinks = [...existing, ...fresh.map(clone)];
    await this.save();
  }

  async putEntitiesFor(uid: string | undefined, entities: Entity[]) {
    const state = await this.load();
    const h = this.holder(state, uid);
    checkEntities(new Map(Object.entries(h.entities ?? {})), entities);
    h.entities = { ...h.entities };
    for (const e of entities) h.entities[e.id] = clone(e);
    await this.save();
  }

  async replaceEntityAliasesFor(uid: string | undefined, entityIds: string[], aliases: EntityAlias[]) {
    const state = await this.load();
    const h = this.holder(state, uid);
    const ids = new Set(entityIds);
    const kept = (h.entityAliases ?? []).filter((a) => !ids.has(a.entityId));
    checkAliases(new Map(Object.entries(h.entities ?? {})), kept, aliases);
    const seen = new Set<string>();
    const fresh = aliases.filter((a) => {
      const k = `${a.kind}\u0000${a.aliasNormalized}`;
      return !seen.has(k) && Boolean(seen.add(k));
    });
    h.entityAliases = [...kept, ...fresh.map(clone)];
    await this.save();
  }

  async replaceEntityLinksFor(uid: string | undefined, entityIds: string[], links: EntityLink[]) {
    const state = await this.load();
    const h = this.holder(state, uid);
    const ids = new Set(entityIds);
    const kept = (h.entityLinks ?? []).filter((l) => !ids.has(l.fromId) && !ids.has(l.toId));
    checkLinks(new Map(Object.entries(h.entities ?? {})), links);
    const pk = (l: EntityLink) => `${l.fromId}\u0000${l.toId}\u0000${l.role}`;
    const have = new Set(kept.map(pk));
    h.entityLinks = [...kept, ...links.filter((l) => !have.has(pk(l)) && Boolean(have.add(pk(l)))).map(clone)];
    await this.save();
  }

  async deleteEntitiesFor(uid: string | undefined, ids: string[]) {
    if (!uid) throw new Error('Records are only deleted from a member\'s own tables.');
    const state = await this.load();
    const h = this.holder(state, uid);
    const gone = new Set(ids);
    for (const id of gone) delete h.entities?.[id];
    h.entityAliases = (h.entityAliases ?? []).filter((a) => !gone.has(a.entityId));
    h.entityLinks = (h.entityLinks ?? []).filter((l) => !gone.has(l.fromId) && !gone.has(l.toId));
    await this.save();
  }

  async deleteEntityHistoryFor(uid: string | undefined, ids: string[]) {
    const state = await this.load();
    const h = this.holder(state, uid);
    for (const id of ids) delete h.entityHistory?.[id];
    await this.save();
  }

  async putEntityHistoryFor(uid: string | undefined, entry: HistoryEntry) {
    const state = await this.load();
    const h = this.holder(state, uid);
    h.entityHistory = { ...h.entityHistory, [entry.id]: clone(entry) };
    await this.save();
  }

  async getEntityHistoryFor(uid: string | undefined, id: string) {
    const state = await this.load();
    const found = this.holder(state, uid).entityHistory?.[id];
    return found ? clone(found) : null;
  }

  async listEntityHistoryFor(uid: string | undefined, limit: number) {
    const state = await this.load();
    const all = Object.values(this.holder(state, uid).entityHistory ?? {});
    return clone(all.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit));
  }

  // Owner's canonical history. Two sources, merged by id: entityHistory rows with a canonical operation,
  // and canonicalChanges, where applyCanonicalArtistChange (the 8.6 apply path) keeps its changes. The filter
  // runs on the full set before the cursor and the limit, so an older canonical entry is never skipped.
  async listCanonicalHistoryPage(options: CanonicalHistoryPageOptions = {}): Promise<CanonicalHistoryPage> {
    const limit = normalizeCanonicalHistoryLimit(options.limit);
    const cursor = options.cursor == null ? null : decodeCanonicalHistoryCursor(options.cursor);
    const state = await this.load();
    const byId = new Map<string, CanonicalHistoryEntry>();
    for (const h of Object.values(this.holder(state, undefined).entityHistory ?? {})) {
      if (!isCanonicalOperation(h.operation)) continue;
      byId.set(h.id, {
        id: h.id,
        operation: h.operation,
        createdAt: h.createdAt,
        ...(h.undoneAt ? { undoneAt: h.undoneAt } : {}),
        manifest: clone(h),
      });
    }
    for (const [id, stored] of Object.entries(state.canonicalChanges ?? {})) {
      const entry = stored.entry;
      byId.set(id, {
        id,
        operation: entry.operation,
        createdAt: entry.createdAt,
        ...(stored.undoneAt ? { undoneAt: stored.undoneAt } : {}),
        manifest: clone(entry),
      });
    }
    const rows = [...byId.values()]
      .filter((e) => cursor === null || isOlderThanCursor(e, cursor))
      .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.createdAt < b.createdAt ? 1 : -1));
    const entries = rows.slice(0, limit);
    const last = entries[entries.length - 1];
    return {
      entries,
      nextCursor: rows.length > limit && last ? encodeCanonicalHistoryCursor(last) : null,
    };
  }

  async listEntities(opts: { kind?: EntityKind } = {}) {
    const all = await this.listEntitiesFor(undefined);
    return opts.kind ? all.filter((e) => e.kind === opts.kind) : all;
  }

  async addEntities(entities: Entity[]) {
    return this.addEntitiesFor(undefined, entities);
  }

  async listEntityAliases(opts: { kind?: EntityKind } = {}) {
    const all = await this.listEntityAliasesFor(undefined);
    return opts.kind ? all.filter((a) => a.kind === opts.kind) : all;
  }

  async addEntityAliases(aliases: EntityAlias[]) {
    return this.addEntityAliasesFor(undefined, aliases);
  }

  async listEntityLinks() {
    return this.listEntityLinksFor(undefined);
  }

  async addEntityLinks(links: EntityLink[]) {
    return this.addEntityLinksFor(undefined, links);
  }

  async putEntities(entities: Entity[]) {
    return this.putEntitiesFor(undefined, entities);
  }

  async replaceEntityAliases(entityIds: string[], aliases: EntityAlias[]) {
    return this.replaceEntityAliasesFor(undefined, entityIds, aliases);
  }

  async replaceEntityLinks(entityIds: string[], links: EntityLink[]) {
    return this.replaceEntityLinksFor(undefined, entityIds, links);
  }

  async deleteEntities(ids: string[]) {
    return this.deleteEntitiesFor(undefined, ids);
  }

  async deleteEntityHistory(ids: string[]) {
    return this.deleteEntityHistoryFor(undefined, ids);
  }

  async putEntityHistory(entry: HistoryEntry) {
    return this.putEntityHistoryFor(undefined, entry);
  }

  async getEntityHistory(id: string) {
    return this.getEntityHistoryFor(undefined, id);
  }

  async listEntityHistory(limit: number) {
    return this.listEntityHistoryFor(undefined, limit);
  }
}

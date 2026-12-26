import type { AcceptedBundleField, LoggedEvent } from './types';

// The activity log's rules, kept pure so they can be tested without a database.
// Undo writes a value back only if the field still holds the value the change wrote.
// That is the same rule as the sync rule: never overwrite a newer edit with an older copy.

export type ActivityAction = 'create' | 'update' | 'delete' | 'restore' | 'undo';
export type ResolutionOrigin = 'catalog_tier0' | 'structured' | 'fallback' | 'deep_page' | 'snippet' | 'pasted' | 'manual';

export const ACCEPTED_BUNDLE_FIELDS: ReadonlySet<AcceptedBundleField> = new Set([
  'date',
  'endDate',
  'venue',
  'region',
  'format',
  'series',
  'performers',
]);

export interface ResolutionTelemetry {
  resolutionOrigin: ResolutionOrigin;
  acceptedFields?: AcceptedBundleField[];
  performersAddedCount?: number;
}

const pendingResolutionTelemetry = new Map<string, ResolutionTelemetry>();

export function tagNextResolutionTelemetry(eventId: string, telemetry: ResolutionTelemetry): void {
  const acceptedFields = telemetry.acceptedFields?.filter((f) => ACCEPTED_BUNDLE_FIELDS.has(f));
  pendingResolutionTelemetry.set(eventId, {
    resolutionOrigin: telemetry.resolutionOrigin,
    ...(acceptedFields?.length ? { acceptedFields: [...new Set(acceptedFields)] } : {}),
    ...(typeof telemetry.performersAddedCount === 'number' && Number.isFinite(telemetry.performersAddedCount)
      ? { performersAddedCount: Math.max(0, Math.floor(telemetry.performersAddedCount)) }
      : {}),
  });
}

export function tagNextResolutionOrigin(eventId: string, origin: ResolutionOrigin): void {
  tagNextResolutionTelemetry(eventId, { resolutionOrigin: origin });
}

export function clearPendingResolutionOrigin(eventId: string): void {
  pendingResolutionTelemetry.delete(eventId);
}

export interface ActivityEntry {
  id: string;
  eventId: string | null;
  action: ActivityAction;
  field: string | null;
  before: unknown;
  after: unknown;
  sensitive: boolean; // notes, companions and people: stored as ciphertext or ids, never printed
  at: string;
}

// Fields whose text is private. The log says that they changed, not what they say.
// `personIds` are the ids of the people you went with (vault on): opaque, but still who you went with.
export const SENSITIVE_FIELDS = new Set(['notes', 'companions', 'personIds']);

export function isSensitiveField(field: string): boolean {
  return SENSITIVE_FIELDS.has(field);
}

// Fixed wording for a row. Sensitive rows never include before or after.
export function describeEntry(entry: ActivityEntry, eventName: string): string {
  if (entry.action === 'delete') return `You deleted ${eventName}`;
  if (entry.action === 'restore') return `You restored ${eventName}`;
  if (entry.action === 'create') return `You added ${eventName}`;
  if (entry.action === 'undo') return `You undid a change to ${eventName}`;
  if (entry.field === 'notes') return `You updated the notes of ${eventName}`;
  if (entry.field === 'companions' || entry.field === 'personIds') return `You updated who you went with at ${eventName}`;
  if (entry.field === 'resolutionOrigin') return `You applied details to ${eventName}`;
  return `You changed ${entry.field ?? 'a field'} of ${eventName}`;
}

export type UndoCheck = { ok: true } | { ok: false; reason: 'vault-locked' | 'value-changed' | 'not-undoable' };

// Compact symmetric delta for `field = 'seen'`:
// `before` holds `{ _delta: 1, items: removed, patched: beforePatches }`
// `after`  holds `{ _delta: 1, items: added,   patched: afterPatches }`
// Each patch entry identifies the act by `match` (its stable `id`, or composite key)
// and stores only the fields that changed (`fields`).
export interface SeenDeltaPatch {
  match: string;
  fields: Record<string, unknown>;
}

export interface SeenDelta {
  _delta: 1;
  items: Record<string, unknown>[];
  patched: SeenDeltaPatch[];
}

export function isSeenDelta(v: unknown): v is SeenDelta {
  return Boolean(
    v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      (v as Record<string, unknown>)._delta === 1 &&
      Array.isArray((v as Record<string, unknown>).items) &&
      Array.isArray((v as Record<string, unknown>).patched),
  );
}

function seenMatchKey(item: Record<string, unknown>): string {
  if (typeof item.id === 'string' && item.id) return `id:${item.id}`;
  return `k:${String(item.key ?? '')}\u0000${String(item.slotId ?? '')}\u0000${String(item.set ?? '')}\u0000${String(item.name ?? '')}`;
}

function indexSeen(list: unknown[]): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    let key = seenMatchKey(obj);
    if (map.has(key)) {
      let n = 1;
      while (map.has(`${key}#${n}`)) n += 1;
      key = `${key}#${n}`;
    }
    map.set(key, obj);
  }
  return map;
}

function seenFieldMatches(item: Record<string, unknown>, fields: Record<string, unknown>): boolean {
  for (const [k, expected] of Object.entries(fields)) {
    if (!sameValue(item[k] ?? null, expected ?? null)) return false;
  }
  return true;
}

// Compute a compact symmetric delta between two `seen` arrays. Returns null when nothing changed.
// Matches acts by `id` when present on both sides, falling back to composite key.
export function diffSeen(beforeList: unknown[], afterList: unknown[]): { before: SeenDelta; after: SeenDelta } | null {
  const beforeMap = indexSeen(beforeList);
  const afterMap = indexSeen(afterList);
  const removed: Record<string, unknown>[] = [];
  const added: Record<string, unknown>[] = [];
  const beforePatches: SeenDeltaPatch[] = [];
  const afterPatches: SeenDeltaPatch[] = [];

  for (const [mk, bObj] of beforeMap) {
    const aObj = afterMap.get(mk);
    if (!aObj) {
      removed.push(bObj);
      continue;
    }
    const keys = new Set([...Object.keys(bObj), ...Object.keys(aObj)]);
    const bFields: Record<string, unknown> = {};
    const aFields: Record<string, unknown> = {};
    let changed = false;
    for (const k of [...keys].sort()) {
      const bv = bObj[k] === undefined ? null : bObj[k];
      const av = aObj[k] === undefined ? null : aObj[k];
      if (!sameValue(bv, av)) {
        bFields[k] = bv;
        aFields[k] = av;
        changed = true;
      }
    }
    if (changed) {
      beforePatches.push({ match: mk, fields: bFields });
      afterPatches.push({ match: mk, fields: aFields });
    }
  }
  for (const [mk, aObj] of afterMap) {
    if (!beforeMap.has(mk)) added.push(aObj);
  }
  if (!removed.length && !added.length && !beforePatches.length) return null;
  return {
    before: { _delta: 1, items: removed, patched: beforePatches },
    after: { _delta: 1, items: added, patched: afterPatches },
  };
}

// Verify that a `_delta: 1` `seen` entry can be cleanly undone against the current `seen` array.
// Untouched acts may have changed concurrently without blocking undo of this delta.
export function checkSeenDeltaUndo(current: unknown, beforeDelta: SeenDelta, afterDelta: SeenDelta): UndoCheck {
  if (!Array.isArray(current)) return { ok: false, reason: 'value-changed' };
  const currentMap = indexSeen(current);
  // Every item added by this change must still exist and match what was added.
  for (const raw of afterDelta.items) {
    const mk = seenMatchKey(raw);
    const cur = currentMap.get(mk);
    if (!cur || !sameValue(cur, raw)) return { ok: false, reason: 'value-changed' };
  }
  // Every item removed by this change must still be absent.
  for (const raw of beforeDelta.items) {
    const mk = seenMatchKey(raw);
    if (currentMap.has(mk)) return { ok: false, reason: 'value-changed' };
  }
  // Every patched act must still hold the logged `after` values for the changed fields.
  for (const p of afterDelta.patched) {
    const cur = currentMap.get(p.match);
    if (!cur || !seenFieldMatches(cur, p.fields)) return { ok: false, reason: 'value-changed' };
  }
  return { ok: true };
}

// Apply the inverse of a `_delta: 1` `seen` entry to the current `seen` array.
export function applySeenDeltaUndo<T>(current: T[], beforeDelta: SeenDelta, afterDelta: SeenDelta): T[] {
  const dropKeys = new Set(afterDelta.items.map((item) => seenMatchKey(item)));
  const patchByKey = new Map(beforeDelta.patched.map((p) => [p.match, p.fields]));
  const next: Record<string, unknown>[] = [];
  for (const raw of current) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const mk = seenMatchKey(obj);
    if (dropKeys.has(mk)) {
      dropKeys.delete(mk);
      continue;
    }
    const restoreFields = patchByKey.get(mk);
    if (restoreFields) {
      const updated: Record<string, unknown> = { ...obj };
      for (const [k, v] of Object.entries(restoreFields)) {
        if (v === null || v === undefined) delete updated[k];
        else updated[k] = v;
      }
      next.push(updated);
    } else {
      next.push(obj);
    }
  }
  for (const removed of beforeDelta.items) {
    next.push(removed);
  }
  return next as T[];
}

// Decide whether an undo may write back. A sensitive field needs the vault unlocked, and a sensitive
// row that stored no ciphertext (plaintext notes, or rows from before the vault) has nothing to write back.
// A note whose earlier value is not stored is never written back as empty: that would erase it.
// Any field changed since the logged write is left alone.
// Both compact `_delta: 1` `seen` rows and legacy/SQL full-array `seen` rows are supported.
export function checkUndo(entry: ActivityEntry, current: unknown, vaultLocked: boolean): UndoCheck {
  if (entry.sensitive && vaultLocked) return { ok: false, reason: 'vault-locked' };
  if (entry.sensitive && entry.before === null && entry.after === null) return { ok: false, reason: 'not-undoable' };
  if (entry.field === 'notes' && entry.before === null) return { ok: false, reason: 'not-undoable' };
  if (entry.field === 'seen' && isSeenDelta(entry.before) && isSeenDelta(entry.after)) {
    return checkSeenDeltaUndo(current, entry.before, entry.after);
  }
  if (entry.field === 'overrides') {
    if (!sameValue(canonicalOverrides(current), canonicalOverrides(entry.after))) return { ok: false, reason: 'value-changed' };
    return { ok: true };
  }
  if (!sameValue(current, entry.after)) return { ok: false, reason: 'value-changed' };
  return { ok: true };
}

// Person ids as the log and the event hold them: an empty list and no list are the same thing.
export function canonicalIds(v: unknown): string[] | null {
  return Array.isArray(v) && v.length ? (v as string[]) : null;
}

// Overrides as the log and the event hold them: an empty object and null/undefined are equivalent.
export function canonicalOverrides(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  return Object.keys(v as Record<string, unknown>).length ? (v as Record<string, unknown>) : null;
}

// Private text that is not ciphertext (plaintext notes, names in companions) is never kept.
function hasText(v: unknown): boolean {
  return v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0);
}

function sameValue(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

// One row the store writes. A sensitive field keeps its value only when it is ciphertext (the vault is on),
// so undo can write the exact stored text back without the Log ever holding readable text.
export interface ActivityDraft {
  eventId: string;
  action: ActivityAction;
  field: string | null;
  before: unknown;
  after: unknown;
  sensitive: boolean;
}

// Fields that are bookkeeping or derived/system state, not something you chose. They never make a log row.
// `refs` is derived from venue/city/series/companions and previously leaked companionIds UUIDs with sensitive=false.
// `overrides` is a bookkeeping mirror of linked field edits; undoing a linked field edit syncs overrides automatically.
const IGNORED_FIELDS = new Set(['id', 'createdAt', 'updatedAt', 'deletedAt', 'details', 'sources', 'refs', 'weather', 'lineupJobId', 'overrides']);

// Work out what changed between the stored event and the one being saved.
// A new event gives one 'create' row; an edit gives one 'update' row per changed field.
// `isCipher` says whether a value is vault ciphertext (the server passes its check; the pure rules do not import it).
export function diffEvent(before: LoggedEvent | null, after: LoggedEvent, isCipher: (v: unknown) => boolean = () => false): ActivityDraft[] {
  if (!before) return [{ eventId: after.id, action: 'create', field: null, before: null, after: null, sensitive: false }];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const drafts: ActivityDraft[] = [];
  for (const key of [...keys].sort()) {
    if (IGNORED_FIELDS.has(key)) continue;
    const b = (before as unknown as Record<string, unknown>)[key];
    const a = (after as unknown as Record<string, unknown>)[key];
    if (stableJson(b) === stableJson(a)) continue;
    if (key === 'seen' && Array.isArray(b) && Array.isArray(a)) {
      const delta = diffSeen(b, a);
      if (delta) {
        drafts.push({ eventId: after.id, action: 'update', field: key, before: delta.before, after: delta.after, sensitive: false });
      }
      continue;
    }
    const sensitive = isSensitiveField(key);
    if (key === 'personIds') {
      drafts.push({ eventId: after.id, action: 'update', field: key, before: canonicalIds(b), after: canonicalIds(a), sensitive });
      continue;
    }
    // Plaintext private text is never kept in the Log. When the change drops such text, the row keeps neither side:
    // undoing it would write back nothing, and writing null over the text would lose it.
    const lost = sensitive && hasText(b) && !isCipher(b);
    const kept = (v: unknown) => (sensitive && !isCipher(v) ? null : v ?? null);
    drafts.push({ eventId: after.id, action: 'update', field: key, before: lost ? null : kept(b), after: lost ? null : kept(a), sensitive });
  }
  const telemetry = pendingResolutionTelemetry.get(after.id);
  if (telemetry) {
    pendingResolutionTelemetry.delete(after.id);
    drafts.push({
      eventId: after.id,
      action: 'update',
      field: 'resolutionOrigin',
      before: null,
      after: {
        resolutionOrigin: telemetry.resolutionOrigin,
        ...(telemetry.acceptedFields?.length ? { acceptedFields: telemetry.acceptedFields } : {}),
        ...(typeof telemetry.performersAddedCount === 'number'
          ? { performersAddedCount: telemetry.performersAddedCount }
          : {}),
      },
      sensitive: false,
    });
  }
  return drafts;
}

// Key order must not matter: a row read back from the database can list keys in another order.
export function stableJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map((v) => stableJson(v)).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([x], [y]) => x.localeCompare(y))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

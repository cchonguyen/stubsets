import type { ManageData } from '../components/ManageView';
import { normalizeName } from '../server/lineup/normalizeName';
import type { Entity, HistoryEntry } from '../server/entities/types';

// Browser-safe mirror of possibleDuplicates() in src/server/entities/link.ts.
// Kept pure (no node:crypto) so ManageView can update duplicate badges locally
// without re-downloading GET /api/entities after every single-record mutation.
export function computeDuplicates(entities: readonly Entity[]): string[][] {
  const groups = new Map<string, string[]>();
  for (const e of entities) {
    if (e.mergedIntoId) continue;
    const base = e.kind === 'place' ? normalizeName(String(e.attrs.city ?? e.name)) : e.nameNormalized;
    const loose = base.replace(/^the /, '').replace(/\band\b/g, '').replace(/\s+/g, '');
    if (!loose) continue;
    const key = `${e.kind}\u0000${loose}`;
    const list = groups.get(key);
    if (list) list.push(e.id);
    else groups.set(key, [e.id]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

// Synthetic vault-only entries (id === '') and canonical archive entries do not
// carry full personal entity deltas, so those fall back to a normal reload.
export function canPatchManageData(entry: HistoryEntry): boolean {
  return Boolean(entry.id) && !entry.canonical && !entry.series;
}

const NAME_INVARIANT_OPS = new Set<HistoryEntry['operation']>(['details', 'alias-add', 'alias-remove', 'link-add', 'link-remove']);

/**
 * Applies or reverts a server HistoryEntry directly onto ManageView's local
 * ManageData state, avoiding a full GET /api/entities refetch on single-record edits.
 */
export function patchManageData(data: ManageData, entry: HistoryEntry, direction: 'apply' | 'undo'): ManageData {
  const incoming = direction === 'apply' ? entry.entities.after : entry.entities.before;
  const outgoing = direction === 'apply' ? entry.entities.before : entry.entities.after;
  const incomingById = new Map(incoming.map((e) => [e.id, e]));
  const removedIds = new Set(outgoing.filter((e) => !incomingById.has(e.id)).map((e) => e.id));

  const seenIds = new Set<string>();
  const nextEntities: Entity[] = [];
  for (const e of data.entities) {
    if (removedIds.has(e.id)) continue;
    const replacement = incomingById.get(e.id);
    if (replacement) {
      nextEntities.push(replacement);
      seenIds.add(e.id);
    } else {
      nextEntities.push(e);
      seenIds.add(e.id);
    }
  }
  for (const e of incoming) {
    if (!seenIds.has(e.id)) {
      nextEntities.push(e);
      seenIds.add(e.id);
    }
  }

  const touched = new Set(entry.touched);
  const nextAliases = [
    ...data.aliases.filter((a) => !touched.has(a.entityId)),
    ...(direction === 'apply' ? entry.aliases.after : entry.aliases.before),
  ];
  const nextLinks = [
    ...data.links.filter((l) => !touched.has(l.fromId) && !touched.has(l.toId)),
    ...(direction === 'apply' ? entry.links.after : entry.links.before),
  ];
  const duplicates = NAME_INVARIANT_OPS.has(entry.operation) ? data.duplicates : computeDuplicates(nextEntities);

  return {
    entities: nextEntities,
    aliases: nextAliases,
    links: nextLinks,
    duplicates,
  };
}

/**
 * Updates ManageView's local history list in place on apply/undo so single-record
 * edits never need to refetch GET /api/entities/history.
 */
export function patchManageHistory(
  history: HistoryEntry[] | null,
  entry: HistoryEntry,
  direction: 'apply' | 'undo',
): HistoryEntry[] | null {
  if (!entry.id || !history) return history;
  if (direction === 'apply') {
    return [entry, ...history.filter((h) => h.id !== entry.id)];
  }
  return history.map((h) => (h.id === entry.id ? entry : h));
}

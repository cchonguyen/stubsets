// "Undo this import" (docs/specs/festivals-import.md, "Undo this import"). The owner only. Takes back what one
// festivals file did, newest change first, at most 10 changes per call: the client sends the returned cursor back
// until it is null. Undo never overwrites a later change: a field changed since, or a record that others now use,
// is kept and listed. Re-running is safe. The batch is marked undone only when every change is.
// Organizers the file created stay (shared organizer records are never deleted) and are listed for rename or merge.
import type { LineupStore } from '../lineup/store/types';
import type { BrandStore } from '../brands/store';
import { organizersOf } from '../brands/plan';
import { undoEditionChange, writeEdition } from '../canon/editions';
import { normalizeName } from '../lineup/normalizeName';
import type { FestivalImportStore, ImportChange } from './store';

export const UNDO_ROUND = 10;

export type UndoKept = { table: ImportChange['tableName']; key: string; reason: string };

export type FestivalUndoResult = {
  batchId: string;
  undone: number;
  kept: UndoKept[];
  // Organizers the file created. Shared organizer records are never deleted, so they stay; rename or merge them.
  organizersLeft: string[];
  // Send back as `after` for the next round; null when this round reached the oldest change.
  next: string | null;
  // Changes still not undone (kept ones included).
  remaining: number;
  batchUndone: boolean;
};

export class FestivalUndoError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export type FestivalUndoInput = {
  store: LineupStore;
  brands: BrandStore;
  log: FestivalImportStore;
  actor: string;
  batchId: string;
  // The cursor from the last round: the id of the last change it looked at.
  after?: string | null;
  now: string;
  max?: number;
};

const keyOf = (c: ImportChange) =>
  String((c.rowKey as Record<string, unknown>).id ?? (c.rowKey as Record<string, unknown>).slug ?? (c.rowKey as Record<string, unknown>).key ?? '');

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

export async function undoFestivalsBatch(input: FestivalUndoInput): Promise<FestivalUndoResult> {
  const { store, brands, log, actor, batchId, now } = input;
  const max = Math.max(1, Math.min(UNDO_ROUND, input.max ?? UNDO_ROUND));
  const batch = await log.getBatch(batchId);
  if (!batch) throw new FestivalUndoError('That import was not found.', 404);
  const all = await log.listChanges(batchId);
  if (batch.undoneAt) return { batchId, undone: 0, kept: [], organizersLeft: [], next: null, remaining: 0, batchUndone: true };

  const start = input.after ? all.findIndex((c) => c.id === input.after) + 1 : 0;
  const rest = all.slice(Math.max(0, start)).filter((c) => !c.undoneAt);
  const round = rest.slice(0, max);
  // Edition changes this file made, and the undo records that point at them, are not "changed since".
  const ownChangeIds = new Set(all.map((c) => c.editionChangeId).filter((id): id is string => !!id));
  const kept: UndoKept[] = [];
  const organizersLeft: string[] = [];
  let undone = 0;
  let artistRefs: Set<string> | null = null;

  const done = async (c: ImportChange) => {
    await log.markChangeUndone(c.id, now);
    c.undoneAt = now;
    undone++;
  };
  const keep = (c: ImportChange, reason: string) => kept.push({ table: c.tableName, key: keyOf(c), reason });

  for (const c of round) {
    const key = keyOf(c);
    if (c.tableName === 'event_editions') {
      if (c.action === 'created') {
        const edition = await store.getEdition(key);
        if (!edition) {
          await done(c);
          continue;
        }
        if (await store.editionInUse(key)) {
          keep(c, 'An event or tour now points at this edition, kept.');
          continue;
        }
        const later = (await store.listEditionChanges(key)).filter(
          (ch) => !ch.undoneAt && !ownChangeIds.has(ch.id) && !/^undo of /.test(ch.reason ?? ''),
        );
        if (later.length > 0) {
          keep(c, 'Changed since the import, kept.');
          continue;
        }
        try {
          await store.deleteEdition(key);
        } catch {
          keep(c, 'Something else still uses this edition, kept.');
          continue;
        }
        await done(c);
        continue;
      }
      if (!c.editionChangeId) {
        await done(c);
        continue;
      }
      const r = await undoEditionChange(store, key, c.editionChangeId, actor);
      if (r.ok || r.reason === 'already_undone' || r.reason === 'unknown') {
        // Acts the import added are not part of the field undo, so they are taken off here.
        const acts = new Set(((obj(c.newValue).addedActs as string[] | undefined) ?? []));
        const current = acts.size > 0 ? await store.getEdition(key) : null;
        if (current && current.performances.some((p) => acts.has(p.artistKey))) {
          await writeEdition(store, {
            edition: { ...current, performances: current.performances.filter((p) => !acts.has(p.artistKey)), updatedAt: now },
            actor,
            reason: `undo of ${c.editionChangeId}`,
            before: current,
          });
        }
        await done(c);
      } else if (r.reason === 'stale') {
        keep(c, 'Changed since the import, kept.');
      } else {
        keep(c, 'This change cannot be taken back here.');
      }
      continue;
    }

    if (c.tableName === 'event_series') {
      if (c.action === 'created') {
        if (!(await store.getSeries(key))) {
          await done(c);
          continue;
        }
        if (await store.seriesInUse(key)) {
          keep(c, 'Other editions or events use this series, kept.');
          continue;
        }
        try {
          await brands.moveSeries([key], null);
          await store.deleteSeries(key);
        } catch {
          keep(c, 'Something else still uses this series, kept.');
          continue;
        }
        await done(c);
        continue;
      }
      const after = obj(c.newValue);
      const before = obj(c.oldValue);
      if ('brandId' in after) {
        const link = (await brands.listSeriesLinks()).find((l) => l.slug === key);
        if ((link?.brandId ?? null) !== after.brandId) {
          keep(c, 'Brand changed since the import, kept.');
          continue;
        }
        await brands.moveSeries([key], (before.brandId as string | null | undefined) ?? null);
        await done(c);
        continue;
      }
      const series = await store.getSeries(key);
      if (!series) {
        await done(c);
        continue;
      }
      if ('aliases' in after) {
        const added = (after.aliases as string[]).filter(
          (a) => !((before.aliases as string[] | undefined) ?? []).some((b) => normalizeName(b) === normalizeName(a)),
        );
        const drop = new Set(added.map((a) => normalizeName(a)));
        await store.upsertSeries({ ...series, aliases: (series.aliases ?? []).filter((a) => !drop.has(normalizeName(a))) });
        await done(c);
        continue;
      }
      const field = Object.keys(after).find((f) => f === 'city' || f === 'region' || f === 'country') as 'city' | 'region' | 'country' | undefined;
      if (!field) {
        await done(c);
        continue;
      }
      if (series[field] !== after[field]) {
        keep(c, `Series ${field} changed since the import, kept.`);
        continue;
      }
      const next = { ...series };
      delete next[field];
      await store.upsertSeries(next);
      await done(c);
      continue;
    }

    if (c.tableName === 'brands') {
      const brand = await brands.getBrand(key);
      if (!brand) {
        await done(c);
        continue;
      }
      if (c.action === 'created') {
        if ((await brands.listSeriesLinks()).some((l) => l.brandId === key)) {
          keep(c, 'Series still belong to this brand, kept.');
          continue;
        }
        await brands.removeBrand(key);
        await done(c);
        continue;
      }
      // Change rows written before migration 0080 hold one organizationId; organizersOf reads both shapes.
      const after = organizersOf({ name: '', aliases: [], ...obj(c.newValue) });
      if (brand.organizationIds.length !== after.length || brand.organizationIds.some((id, i) => id !== after[i])) {
        keep(c, 'Organizers changed since the import, kept.');
        continue;
      }
      await brands.saveBrand({ ...brand, organizationIds: organizersOf({ name: '', aliases: [], ...obj(c.oldValue) }) });
      await done(c);
      continue;
    }

    if (c.tableName === 'entities' || c.tableName === 'organizations') {
      const exists = (await store.listEntities({ kind: 'organization' })).some((e) => e.id === key);
      if (!exists) {
        await done(c);
        continue;
      }
      // Shared organizer records are never deleted (see LineupStore.deleteEntities). It stays and is listed.
      organizersLeft.push(String(obj(c.newValue).name ?? key));
      await done(c);
      continue;
    }

    // canonical_artists: removed only when no performance anywhere and no alias points at the artist.
    if (!artistRefs) {
      const refs = await store.listEditionArtistRefs();
      const aliases = await store.getAliases();
      artistRefs = new Set([...refs.map((r) => r.artistKey), ...Object.values(aliases)]);
    }
    if (artistRefs.has(key)) {
      keep(c, 'Other editions use this artist, kept.');
      continue;
    }
    try {
      await store.deleteArtists([key]);
    } catch {
      keep(c, 'Something else still uses this artist, kept.');
      continue;
    }
    await done(c);
  }

  const lastLooked = round.length > 0 ? round[round.length - 1].id : null;
  const more = rest.length > round.length;
  const remaining = all.filter((c) => !c.undoneAt).length;
  let batchUndone = false;
  if (!more && remaining === 0) {
    await log.markBatchUndone(batchId, now);
    batchUndone = true;
  }
  return { batchId, undone, kept, organizersLeft, next: more ? lastLooked : null, remaining, batchUndone };
}

// The festivals import log: one batch per uploaded file and an append-only list of what it
// created, filled or ticked (migration 0078). Undo reads the list newest first.
// Batches keep counts only, never row text or any personal field.
import { dbError } from '../lineup/budget';
import type { SupabaseClient } from '@supabase/supabase-js';

export type ImportTable = 'event_series' | 'brands' | 'entities' | 'organizations' | 'event_editions' | 'canonical_artists';
export type ImportAction = 'created' | 'filled' | 'ticked';

export interface ImportBatch {
  id: string;
  actor: string;
  filename: string | null;
  rowCount: number;
  summary: Record<string, number>;
  createdAt: string;
  undoneAt: string | null;
}

export interface ImportChange {
  id: string;
  batchId: string;
  tableName: ImportTable;
  rowKey: Record<string, unknown>;
  action: ImportAction;
  oldValue: unknown;
  newValue: unknown;
  editionChangeId: string | null;
  createdAt: string;
  undoneAt: string | null;
}

export type NewImportChange = Omit<ImportChange, 'id' | 'batchId' | 'createdAt' | 'undoneAt'>;

export interface FestivalImportStore {
  createBatch(input: { actor: string; filename: string | null; rowCount: number }): Promise<ImportBatch>;
  getBatch(id: string): Promise<ImportBatch | null>;
  // Newest first.
  listBatches(limit?: number): Promise<ImportBatch[]>;
  // Adds counts to the batch summary (counts only).
  addToSummary(id: string, counts: Record<string, number>): Promise<void>;
  appendChanges(batchId: string, changes: readonly NewImportChange[]): Promise<ImportChange[]>;
  // Newest first. Undone changes are included; callers skip them.
  listChanges(batchId: string): Promise<ImportChange[]>;
  markChangeUndone(id: string, at: string): Promise<void>;
  markBatchUndone(id: string, at: string): Promise<void>;
}

const nowIso = () => new Date().toISOString();

function addCounts(summary: Record<string, number>, counts: Record<string, number>): Record<string, number> {
  const out = { ...summary };
  for (const [k, v] of Object.entries(counts)) {
    if (!Number.isFinite(v)) continue;
    out[k] = (out[k] ?? 0) + v;
  }
  return out;
}

// Sort newest first; ties keep the later-appended row first.
function newestFirst<T extends { createdAt: string }>(rows: T[]): T[] {
  return rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => (a.row.createdAt === b.row.createdAt ? b.i - a.i : a.row.createdAt < b.row.createdAt ? 1 : -1))
    .map((x) => x.row);
}

export function createMemoryFestivalImportStore(opts: { newId?: () => string; now?: () => string } = {}): FestivalImportStore & {
  batches: ImportBatch[];
  changes: ImportChange[];
} {
  let n = 0;
  const newId = opts.newId ?? (() => `fi-${++n}`);
  const now = opts.now ?? nowIso;
  const batches: ImportBatch[] = [];
  const changes: ImportChange[] = [];
  return {
    batches,
    changes,
    async createBatch(input) {
      const batch: ImportBatch = {
        id: newId(),
        actor: input.actor,
        filename: input.filename,
        rowCount: Math.max(0, Math.floor(input.rowCount)),
        summary: {},
        createdAt: now(),
        undoneAt: null,
      };
      batches.push(batch);
      return { ...batch };
    },
    async getBatch(id) {
      const b = batches.find((x) => x.id === id);
      return b ? { ...b, summary: { ...b.summary } } : null;
    },
    async listBatches(limit = 50) {
      return newestFirst([...batches]).slice(0, limit).map((b) => ({ ...b, summary: { ...b.summary } }));
    },
    async addToSummary(id, counts) {
      const b = batches.find((x) => x.id === id);
      if (!b) throw new Error('addToSummary: batch not found');
      b.summary = addCounts(b.summary, counts);
    },
    async appendChanges(batchId, list) {
      if (!batches.some((b) => b.id === batchId)) throw new Error('appendChanges: batch not found');
      const added = list.map((c) => ({ ...c, id: newId(), batchId, createdAt: now(), undoneAt: null }));
      changes.push(...added);
      return added.map((c) => ({ ...c }));
    },
    async listChanges(batchId) {
      return newestFirst(changes.filter((c) => c.batchId === batchId)).map((c) => ({ ...c }));
    },
    async markChangeUndone(id, at) {
      const c = changes.find((x) => x.id === id);
      if (!c) throw new Error('markChangeUndone: change not found');
      if (c.undoneAt) throw new Error('markChangeUndone: already undone');
      c.undoneAt = at;
    },
    async markBatchUndone(id, at) {
      const b = batches.find((x) => x.id === id);
      if (!b) throw new Error('markBatchUndone: batch not found');
      if (!b.undoneAt) b.undoneAt = at;
    },
  };
}

const BATCH_COLS = 'id, actor, filename, row_count, summary, created_at, undone_at';
const CHANGE_COLS = 'id, batch_id, table_name, row_key, action, old_value, new_value, edition_change_id, created_at, undone_at';

function toBatch(r: any): ImportBatch {
  return {
    id: r.id,
    actor: r.actor,
    filename: r.filename ?? null,
    rowCount: r.row_count ?? 0,
    summary: r.summary ?? {},
    createdAt: r.created_at,
    undoneAt: r.undone_at ?? null,
  };
}

function toChange(r: any): ImportChange {
  return {
    id: r.id,
    batchId: r.batch_id,
    tableName: r.table_name,
    rowKey: r.row_key ?? {},
    action: r.action,
    oldValue: r.old_value ?? null,
    newValue: r.new_value ?? null,
    editionChangeId: r.edition_change_id ?? null,
    createdAt: r.created_at,
    undoneAt: r.undone_at ?? null,
  };
}

export function createSupabaseFestivalImportStore(db: SupabaseClient): FestivalImportStore {
  const fail = (what: string, error: { message: string } | null) => {
    if (error) throw dbError(error, `${what}: ${error.message}`);
  };
  return {
    async createBatch(input) {
      const res = await db
        .from('festival_import_batches')
        .insert({ actor: input.actor, filename: input.filename, row_count: Math.max(0, Math.floor(input.rowCount)) })
        .select(BATCH_COLS)
        .single();
      fail('createBatch', res.error);
      return toBatch(res.data);
    },
    async getBatch(id) {
      const res = await db.from('festival_import_batches').select(BATCH_COLS).eq('id', id).maybeSingle();
      fail('getBatch', res.error);
      return res.data ? toBatch(res.data) : null;
    },
    async listBatches(limit = 50) {
      const res = await db
        .from('festival_import_batches')
        .select(BATCH_COLS)
        .order('created_at', { ascending: false })
        .limit(limit);
      fail('listBatches', res.error);
      return (res.data ?? []).map(toBatch);
    },
    async addToSummary(id, counts) {
      const cur = await db.from('festival_import_batches').select('summary').eq('id', id).maybeSingle();
      fail('addToSummary', cur.error);
      if (!cur.data) throw new Error('addToSummary: batch not found');
      const res = await db
        .from('festival_import_batches')
        .update({ summary: addCounts((cur.data as any).summary ?? {}, counts) })
        .eq('id', id);
      fail('addToSummary', res.error);
    },
    async appendChanges(batchId, list) {
      if (list.length === 0) return [];
      // created_at is set here, one millisecond apart, so newest-first keeps the append order.
      const base = Date.now();
      const rows = list.map((c, i) => ({
        batch_id: batchId,
        table_name: c.tableName,
        row_key: c.rowKey,
        action: c.action,
        old_value: c.oldValue ?? null,
        new_value: c.newValue ?? null,
        edition_change_id: c.editionChangeId,
        created_at: new Date(base + i).toISOString(),
      }));
      const res = await db.from('festival_import_changes').insert(rows).select(CHANGE_COLS);
      fail('appendChanges', res.error);
      return (res.data ?? []).map(toChange);
    },
    async listChanges(batchId) {
      const out: ImportChange[] = [];
      for (let from = 0; ; from += 1000) {
        const res = await db
          .from('festival_import_changes')
          .select(CHANGE_COLS)
          .eq('batch_id', batchId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, from + 999);
        fail('listChanges', res.error);
        const page = res.data ?? [];
        out.push(...page.map(toChange));
        if (page.length < 1000) break;
      }
      return out;
    },
    async markChangeUndone(id, at) {
      const res = await db.from('festival_import_changes').update({ undone_at: at }).eq('id', id).is('undone_at', null);
      fail('markChangeUndone', res.error);
    },
    async markBatchUndone(id, at) {
      const res = await db.from('festival_import_batches').update({ undone_at: at }).eq('id', id).is('undone_at', null);
      fail('markBatchUndone', res.error);
    },
  };
}

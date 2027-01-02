// A Supabase client stand-in for production-sized budget tests (docs/specs/import-request-budget.md).
// Every awaited query or rpc takes one subrequest from the current budget, exactly as countingFetch does in
// production (src/server/lineup/budget.ts), so the real SupabaseLineupStore runs against Workers Free limits.
// Tables hold plain rows; filters cover what the stores use (eq, neq, in, is, not, lt, gt, like, contains, or,
// filter, order, range, limit). An embedded select such as "*, performances(*)" leaves the embed out; an rpc
// answers from `rpc` or returns null. It is a counter with enough data to drive real code paths, not a database.
import { BudgetExhausted, currentBudget } from '../../src/server/lineup/budget.ts';

type Row = Record<string, any>;
type Op = [string, ...any[]];

export interface FakeSupabase {
  db: any;
  tables: Map<string, Row[]>;
  calls: string[];
  // Rows handed back by selects, a stand-in for the JSON the Worker parses (its CPU cost).
  rowsRead: { n: number };
  // Approximate JSON bytes handed back by selects (respecting column projections), for egress regression tests.
  bytesRead: { n: number };
  seed(table: string, rows: Row[]): void;
}

function likeToRegex(pattern: string, flags = ''): RegExp {
  const esc = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
  return new RegExp(`^${esc}$`, flags);
}

function cmp(op: string, a: any, b: any): boolean {
  switch (op) {
    case 'eq': return a === b || (a != null && b != null && String(a) === String(b));
    case 'neq': return !cmp('eq', a, b);
    case 'gt': return a != null && a > b;
    case 'gte': return a != null && a >= b;
    case 'lt': return a != null && a < b;
    case 'lte': return a != null && a <= b;
    case 'like': return typeof a === 'string' && likeToRegex(String(b)).test(a);
    case 'ilike': return typeof a === 'string' && likeToRegex(String(b), 'i').test(a);
    case 'is': return b === null ? a == null : a === b;
    case 'in': {
      const list = Array.isArray(b) ? b : String(b).replace(/^\(|\)$/g, '').split(',');
      return list.some((x: any) => cmp('eq', a, x));
    }
    case 'cs':
    case 'contains': {
      if (Array.isArray(a)) return (Array.isArray(b) ? b : [b]).every((x: any) => a.includes(x));
      if (a && typeof a === 'object' && b && typeof b === 'object') return Object.entries(b).every(([k, v]) => a[k] === v);
      return false;
    }
    case 'ov':
    case 'overlaps': return Array.isArray(a) && (Array.isArray(b) ? b : [b]).some((x: any) => a.includes(x));
    default: return true; // fts and the like: let the row through
  }
}

const col = (row: Row, name: string) => {
  const [base, ...path] = name.split(/->>?/);
  let v = row[base];
  for (const p of path) v = v == null ? undefined : v[p.replace(/'/g, '')];
  return v;
};

function orMatch(row: Row, expr: string): boolean {
  // "a.eq.1,b.is.null" (no nested and/or groups; the stores do not nest them).
  return expr.split(',').some((part) => {
    const [name, op, ...rest] = part.split('.');
    const raw = rest.join('.');
    const v = raw === 'null' ? null : raw;
    return op === 'not' ? !cmp(rest[0], col(row, name), rest.slice(1).join('.')) : cmp(op, col(row, name), v);
  });
}

function applyFilters(rows: Row[], ops: Op[]): Row[] {
  return rows.filter((row) =>
    ops.every(([op, a, b, c]) => {
      if (op === 'or') return orMatch(row, a);
      if (op === 'not') return !cmp(b, col(row, a), c);
      if (op === 'filter') return cmp(b, col(row, a), typeof c === 'string' && /^\(.*\)$/.test(c) ? c : c);
      if (op === 'match') return Object.entries(a).every(([k, v]) => cmp('eq', row[k], v));
      if (['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains', 'overlaps'].includes(op)) return cmp(op, col(row, a), b);
      return true;
    }),
  );
}

export function fakeSupabase(opts: { rpc?: Record<string, (args: any) => any> } = {}): FakeSupabase {
  const tables = new Map<string, Row[]>();
  const calls: string[] = [];
  const rowsRead = { n: 0 };
  const bytesRead = { n: 0 };
  const rows = (t: string) => {
    if (!tables.has(t)) tables.set(t, []);
    return tables.get(t)!;
  };

  const charge = (what: string) => {
    calls.push(what);
    try {
      currentBudget()?.take(1);
    } catch (err) {
      // supabase-js turns a thrown fetch into { error: { message: `${name}: ${message}` } }.
      if (err instanceof BudgetExhausted) return { message: `BudgetExhausted: ${err.message}` };
      throw err;
    }
    return null;
  };

  const setRowsToSeenJson = (eventId: string): Row[] => {
    const sets = (tables.get('logged_event_sets') ?? [])
      .filter((s) => s.logged_event_id === eventId)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.id).localeCompare(String(b.id)));
    return sets.map((s) => {
      const out: Row = {
        id: s.id,
        key: s.artist_key,
        name: s.custom_artist_name,
        from: s.source ?? 'you',
      };
      if (s.billed_alias) out.alias = s.billed_alias;
      if (s.role) out.role = s.role;
      if (s.role_source) out.roleFrom = s.role_source;
      if (s.favourite) out.favourite = true;
      if (s.set_qualifier) out.set = s.set_qualifier;
      if (Array.isArray(s.b2b) && s.b2b.length) out.b2b = s.b2b;
      if (s.slot_id) out.slotId = s.slot_id;
      if (s.solo) out.solo = true;
      if (s.solo_set) out.soloSet = s.solo_set;
      if (s.artist_id) out.artistId = s.artist_id;
      if (Array.isArray(s.guests) && s.guests.length) out.guests = s.guests;
      return out;
    });
  };

  function run(table: string, ops: Op[]) {
    const kind = (ops.find(([o]) => ['insert', 'upsert', 'update', 'delete'].includes(o))?.[0] ?? 'select') as string;
    const err = charge(`${kind} ${table}`);
    if (err) return { data: null, error: err, count: null };
    const all =
      kind === 'select' && table === 'logged_events_full' && !tables.has('logged_events_full')
        ? (tables.get('logged_events') ?? []).map((r) => {
            if (tables.has('logged_event_sets')) {
              const sets = setRowsToSeenJson(r.id);
              if (sets.length > 0 || r.seen === undefined) return { ...r, seen: sets };
            }
            return r;
          })
        : kind === 'select' && table === 'logged_events_slim' && tables.has('logged_events_slim')
          ? (tables.get('logged_events_slim') ?? []).map((r) => {
              if (tables.has('logged_event_sets') && r.seen === undefined) {
                return { ...r, seen: setRowsToSeenJson(r.id) };
              }
              return r;
            })
          : rows(table);
    const filters = ops.filter(([o]) => !['select', 'order', 'range', 'limit', 'single', 'maybeSingle', 'insert', 'upsert', 'update', 'delete'].includes(o));
    const wantsRows = ops.some(([o]) => o === 'select');
    let data: any = null;
    if (kind === 'insert' || kind === 'upsert') {
      const payload = ops.find(([o]) => o === kind)![1];
      const list = (Array.isArray(payload) ? payload : [payload]).map((r: Row) => ({ ...r }));
      const conflict = String(ops.find(([o]) => o === kind)![2]?.onConflict ?? 'id').split(',');
      for (const r of list) {
        const at = kind === 'upsert' ? all.findIndex((x) => conflict.every((k) => x[k] === r[k])) : -1;
        if (at >= 0) all[at] = { ...all[at], ...r };
        else all.push(r);
      }
      data = wantsRows ? list : null;
    } else if (kind === 'update') {
      const patch = ops.find(([o]) => o === 'update')![1];
      const hit = applyFilters(all, filters);
      for (const r of hit) Object.assign(r, patch);
      data = wantsRows ? hit : null;
    } else if (kind === 'delete') {
      const hit = new Set(applyFilters(all, filters));
      tables.set(table, all.filter((r) => !hit.has(r)));
      data = wantsRows ? [...hit] : null;
    } else {
      let out = applyFilters(all, filters);
      for (const [, name, o] of ops.filter(([x]) => x === 'order').reverse()) {
        const asc = o?.ascending !== false;
        out = [...out].sort((a, b) => (a[name] === b[name] ? 0 : (a[name] ?? '') < (b[name] ?? '') ? (asc ? -1 : 1) : asc ? 1 : -1));
      }
      const count = out.length;
      const range = ops.find(([o]) => o === 'range');
      const limit = ops.find(([o]) => o === 'limit');
      const isSingle = ops.some(([o]) => o === 'single' || o === 'maybeSingle');
      if (range) out = out.slice(range[1], range[2] + 1);
      else if (limit) out = out.slice(0, limit[1]);
      else if (!isSingle && out.length > 1000) out = out.slice(0, 1000);
      const selectOp = ops.find(([o]) => o === 'select');
      const head = selectOp?.[2]?.head;
      if (head) return { data: null, error: null, count };
      data = out;
      rowsRead.n += out.length;
      const spec = typeof selectOp?.[1] === 'string' ? selectOp[1] : '*';
      bytesRead.n += projectedBytes(out, spec);
      if (ops.some(([o]) => o === 'maybeSingle')) data = out[0] ?? null;
      if (ops.some(([o]) => o === 'single')) {
        if (!out[0]) return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned' }, count: null };
        data = out[0];
      }
      return { data, error: null, count };
    }
    if (ops.some(([o]) => o === 'maybeSingle' || o === 'single')) data = Array.isArray(data) ? data[0] ?? null : data;
    return { data, error: null, count: null };
  }

  function builder(table: string, ops: Op[]): any {
    return new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === 'then') return (res: any, rej: any) => Promise.resolve().then(() => run(table, ops)).then(res, rej);
          return (...args: any[]) => builder(table, [...ops, [prop, ...args]]);
        },
      },
    );
  }

  const db = {
    from: (table: string) => builder(table, []),
    schema: () => db,
    rpc(fn: string, args: any) {
      const ops: Op[] = [];
      const exec = () => {
        const err = charge(`rpc ${fn}`);
        if (err) return { data: null, error: err };
        let data = opts.rpc?.[fn] ? opts.rpc[fn](args) : null;
        const range = ops.find(([o]) => o === 'range');
        if (Array.isArray(data) && range) data = data.slice(range[1], range[2] + 1);
        if (ops.some(([o]) => o === 'maybeSingle' || o === 'single') && Array.isArray(data)) data = data[0] ?? null;
        return { data, error: null };
      };
      const p: any = new Proxy(
        {},
        {
          get(_t, prop: string) {
            if (prop === 'then') return (res: any, rej: any) => Promise.resolve().then(exec).then(res, rej);
            return (...a: any[]) => (ops.push([prop, ...a]), p);
          },
        },
      );
      return p;
    },
  };

  return { db, tables, calls, rowsRead, bytesRead, seed: (t, r) => rows(t).push(...r) };
}

function projectedBytes(rows: Row[], spec: string): number {
  const trimmed = spec.trim();
  if (!trimmed || trimmed === '*' || /(^|,|\s)\*(\s|,|$)/.test(trimmed)) {
    return Buffer.byteLength(JSON.stringify(rows));
  }
  const cols = trimmed
    .replace(/\([^)]*\)/g, '')
    .split(',')
    .map((c) => c.trim().split(':').pop()!.split('->>')[0].split('->')[0].trim())
    .filter(Boolean);
  const projected = rows.map((r) => {
    const obj: Row = {};
    for (const c of cols) if (c in r) obj[c] = r[c];
    return obj;
  });
  return Buffer.byteLength(JSON.stringify(projected));
}

// Runs fn inside a Workers Free sized budget (SUBREQUEST_LIMIT 45) and reports what it spent.
export async function inWorkerBudget<T>(
  fn: () => Promise<T>,
  limit = 45,
): Promise<{ value?: T; error?: unknown; used: number; cpuMs: number }> {
  const { makeBudget, runWithBudget } = await import('../../src/server/lineup/budget.ts');
  const budget = makeBudget();
  budget.limit = limit;
  const start = process.cpuUsage();
  try {
    const value = await runWithBudget(budget, fn);
    const c = process.cpuUsage(start);
    return { value, used: budget.used, cpuMs: (c.user + c.system) / 1000 };
  } catch (error) {
    const c = process.cpuUsage(start);
    return { error, used: budget.used, cpuMs: (c.user + c.system) / 1000 };
  }
}

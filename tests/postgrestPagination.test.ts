import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { fetchAllPages, POSTGREST_PAGE_SIZE } from '../src/server/supabasePagination.ts';
import { createSupabaseBrandStore } from '../src/server/brands/store.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { BudgetExhausted } from '../src/server/lineup/budget.ts';

const NOW = '2026-12-01T00:00:00.000Z';

test('fakeSupabase enforces the 1,000-row PostgREST default cap on unpaginated selects', async () => {
  const fake = fakeSupabase();
  fake.seed(
    'event_series',
    Array.from({ length: 1250 }, (_, i) => ({
      slug: `series-${String(i).padStart(4, '0')}`,
      name: `Series ${i}`,
      brand_id: null,
    })),
  );

  const unpaginated = await fake.db.from('event_series').select('slug, name');
  assert.equal(unpaginated.error, null);
  assert.equal(unpaginated.data.length, POSTGREST_PAGE_SIZE, 'unpaginated select must cap at 1,000 rows');
  assert.equal(unpaginated.count, 1250);

  const limited = await fake.db.from('event_series').select('slug').limit(250);
  assert.equal(limited.data.length, 250);

  const all = await fetchAllPages<{ slug: string }>(
    (from, to) => fake.db.from('event_series').select('slug').order('slug').range(from, to),
  );
  assert.equal(all.length, 1250);
  assert.equal(all[0].slug, 'series-0000');
  assert.equal(all[1249].slug, 'series-1249');
});

test('fetchAllPages respects maxPages and forwards errors through onError', async () => {
  let pages = 0;
  const capped = await fetchAllPages<number>(
    async (from, to) => {
      pages += 1;
      const size = to - from + 1;
      return { data: Array.from({ length: size }, (_, i) => from + i), error: null };
    },
    { pageSize: 100, maxPages: 3 },
  );
  assert.equal(pages, 3);
  assert.equal(capped.length, 300);

  await assert.rejects(
    () =>
      fetchAllPages(
        async () => ({ data: null, error: { message: 'Subrequest budget exhausted: 41 of 45 used.' } }),
        {
          onError: () => {
            throw new BudgetExhausted(41, 45);
          },
        },
      ),
    BudgetExhausted,
  );
});

test('Supabase stores paginate past 1,000 rows for brands, series links, aliases, events, and venues', async () => {
  const fake = fakeSupabase();
  fake.seed(
    'brands',
    Array.from({ length: 1250 }, (_, i) => ({
      id: `brand-${String(i).padStart(4, '0')}`,
      name: `Brand ${i}`,
      name_key: `brand ${i}`,
      aliases: [],
      organization_id: null,
      organization_ids: [],
      artist_keys: [],
    })),
  );
  fake.seed(
    'event_series',
    Array.from({ length: 1250 }, (_, i) => ({
      slug: `series-${String(i).padStart(4, '0')}`,
      name: `Series ${i}`,
      brand_id: null,
    })),
  );
  fake.seed(
    'artist_aliases',
    Array.from({ length: 1250 }, (_, i) => ({
      alias_normalized: `alias-${String(i).padStart(4, '0')}`,
      canonical_name: `Artist ${i}`,
    })),
  );
  fake.seed(
    'logged_events_full',
    Array.from({ length: 1250 }, (_, i) => ({
      id: `ev-${String(i).padStart(4, '0')}`,
      name: `Event ${i}`,
      raw: `Event ${i}`,
      seen: [],
      companions: [],
      sources: {},
      details: { status: 'matched', candidates: [] },
      created_at: NOW,
      updated_at: NOW,
      deleted_at: null,
    })),
  );
  fake.seed(
    'canonical_venues',
    Array.from({ length: 1250 }, (_, i) => ({
      id: `ven-${String(i).padStart(4, '0')}`,
      name: `Venue ${i}`,
      city: 'Los Angeles',
      region: 'CA',
      country: 'US',
    })),
  );

  const brandStore = createSupabaseBrandStore(fake.db as any);
  const lineupStore = new SupabaseLineupStore(fake.db as any);

  assert.equal((await brandStore.listBrands()).length, 1250);
  assert.equal((await brandStore.listSeriesLinks()).length, 1250);
  assert.equal(Object.keys(await lineupStore.getAliases()).length, 1250);
  assert.equal((await lineupStore.listEvents()).length, 1250);
  assert.equal((await lineupStore.listCanonicalVenues()).length, 1250);
});

function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let inStr: string | null = null;
  while (i < src.length) {
    const ch = src[i];
    if (inStr) {
      if (ch === '\\') {
        out += src.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === inStr) inStr = null;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      out += '  ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < src.length) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') inStr = ch;
    out += ch;
    i += 1;
  }
  return out;
}

const PK_IN_BOUNDED_TABLES = new Set([
  'canonical_artists',
  'canonical_venues',
  'canonical_artist_portraits',
  'event_editions',
  'event_series',
  'logged_events',
  'logged_events_full',
  'lookup_jobs',
  'organizations',
  'entities',
  'artist_genres',
  'user_artist_genres',
]);

async function walkTs(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkTs(full)));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

test('guardrail: every PostgREST select query in src/server/ is bounded or paginated', async () => {
  const files = await walkTs(path.resolve('src/server'));
  const offenders: string[] = [];

  for (const file of files) {
    const rel = path.relative(path.resolve('.'), file).replace(/\\/g, '/');
    const txt = stripComments(await readFile(file, 'utf8'));
    const re = /(?<!Array|Buffer)\.(from|own|ent)\(\s*['"]([a-z0-9_]+)['"]\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(txt)) !== null) {
      const table = m[2];
      const line = txt.slice(0, m.index).split('\n').length;

      // Scan the full enclosing statement (until `;` at paren depth 0), keeping track
      // of wrapper calls like `this.mine(this.own(...))` or `this.applyOwner(this.ent(...))`
      // that open one parenthesis before `m.index` and close it before `.order().range()`.
      const prefix = txt.slice(Math.max(0, m.index - 40), m.index);
      const wrappedCall = /\bthis\.(?:mine|applyOwner)\(\s*this\s*$/.exec(prefix);
      let end = m.index + m[0].length;
      let depth = wrappedCall ? 1 : 0;
      let inStr: string | null = null;
      while (end < txt.length) {
        const ch = txt[end];
        if (inStr) {
          if (ch === '\\') {
            end += 2;
            continue;
          }
          if (ch === inStr) inStr = null;
        } else {
          if (ch === '"' || ch === "'" || ch === '`') inStr = ch;
          else if (ch === '(' || ch === '[' || ch === '{') depth += 1;
          else if (ch === ')' || ch === ']' || ch === '}') {
            if (depth === 0) break;
            depth -= 1;
          } else if ((ch === ';' || ch === ',') && depth === 0) break;
        }
        end += 1;
      }

      const stmt = txt.slice(m.index, end).replace(/\s+/g, ' ');
      const selIdx = stmt.indexOf('.select(');
      if (selIdx < 0) continue;
      // Ignore mutation-returning `.select()` (e.g. `.insert(...).select(...)`).
      if (/\.(insert|update|upsert|delete)\(/.test(stmt.slice(0, selIdx))) continue;
      // Ignore `head: true` count-only queries.
      if (/head:\s*true/.test(stmt)) continue;

      // Flag hard-coded limits above PostgREST's 1,000-row cap.
      const literalLimit = /\.limit\(\s*(\d+)\s*\)/.exec(stmt);
      if (literalLimit && Number(literalLimit[1]) > POSTGREST_PAGE_SIZE) {
        offenders.push(`${rel}:${line} (${table}): .limit(${literalLimit[1]}) exceeds ${POSTGREST_PAGE_SIZE}`);
        continue;
      }

      const boundedDirectly =
        /\.(single|maybeSingle)\(/.test(stmt) ||
        /\.range\(/.test(stmt) ||
        /\.limit\(/.test(stmt) ||
        (PK_IN_BOUNDED_TABLES.has(table) && /\.in\(/.test(stmt));
      if (boundedDirectly) continue;

      // Also handle query builders assigned to a local variable or helper arrow
      // (e.g. `let query = ...; ... query.order(...).range(...)`, `const makeQuery = () => ...; makeQuery().range(...)`).
      const before = txt.slice(Math.max(0, m.index - 120), m.index);
      const after = txt.slice(end, Math.min(txt.length, end + 1500)).replace(/\s+/g, ' ');
      const assignsVar = /(?:let|const)\s+(\w+)\s*(?::[^=]+)?=\s*(?:this\.(?:mine|applyOwner)\(\s*)?this(?:\.db)?\s*$/.exec(before);
      const varName = assignsVar?.[1];
      const varBounded =
        Boolean(
          varName &&
            new RegExp(`(?:\\b${varName}\\b|\\(${varName}\\s+as\\s+any\\))\\.(?:order|eq|in|ilike|or|neq|not|is)\\b[\\s\\S]{0,240}\\.(range|limit|single|maybeSingle)\\(`).test(after),
        ) ||
        Boolean(
          varName &&
            new RegExp(`(?:\\b${varName}\\b|\\(${varName}\\s+as\\s+any\\))\\s*\\.[\\s\\S]{0,120}\\b(?:range|limit)\\(`).test(after),
        ) ||
        Boolean(
          varName &&
            new RegExp(`const\\s+ordered\\s*=[\\s\\S]{0,200}\\b${varName}\\.order\\([\\s\\S]{0,400}\\bordered\\.range\\(`).test(after),
        );
      if (varBounded) continue;

      offenders.push(`${rel}:${line} (${table}): unbounded select -> ${stmt.slice(0, 110)}`);
    }
  }

  assert.deepEqual(offenders, [], `Found unbounded or >1000-limit PostgREST selects:\n${offenders.join('\n')}`);
});

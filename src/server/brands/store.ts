// Applies and undoes brand changes through a small store (Global Editions).
// The plans come from plan.ts; this file loads the rows, writes them and records history.
// Owner-only callers use these; nothing here writes a personal field.
import { dbError } from '../lineup/budget';
import { fetchAllPages } from '../supabasePagination';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  BrandError,
  artistsOf,
  brandKey,
  logoOf,
  normalizeBrandName,
  organizersOf,
  planArtists,
  planLogo,
  planMerge,
  planOrganization,
  planRename,
  planUndo,
  type BrandChangeRecord,
  type BrandRow,
  type EditionBrief,
  type LogoMeta,
  type LogoTreatment,
  type SeriesLink,
} from './plan';

export interface BrandHistoryRow {
  id: string;
  change: BrandChangeRecord;
  undoneAt: string | null;
}

export interface BrandStore {
  listBrands(): Promise<BrandRow[]>;
  getBrand(id: string): Promise<BrandRow | null>;
  listBrandsByArtistKey?(artistKey: string): Promise<BrandRow[]>;
  listSeriesLinks(): Promise<SeriesLink[]>;
  // Every edition that belongs to a series (id, series slug, name, year, start date, status).
  listSeriesEditions(): Promise<EditionBrief[]>;
  saveBrand(row: BrandRow): Promise<void>;
  removeBrand(id: string): Promise<void>;
  // brandId null takes the series out of any brand (festivals import undo).
  moveSeries(slugs: readonly string[], brandId: string | null): Promise<void>;
  // Keeps event_series.brand text aligned with brands.name on rename/merge/undo.
  syncSeriesBrandName?(brandId: string, name: string): Promise<void>;
  writeHistory(row: BrandHistoryRow): Promise<void>;
  getHistory(id: string): Promise<BrandHistoryRow | null>;
  markUndone(id: string, at: string): Promise<void>;
}

export interface ApplyDeps {
  store: BrandStore;
  newId: () => string;
  at?: () => string;
}

const nowIso = () => new Date().toISOString();

async function requireBrand(store: BrandStore, id: string): Promise<BrandRow> {
  const brand = await store.getBrand(id);
  if (!brand) throw new BrandError('That brand was not found.', 404);
  return brand;
}

// Writes the rows for a change and records its history. The row changes are written before
// the history row, so a failed history write leaves a change without undo (logged by the caller).
async function commit(deps: ApplyDeps, change: BrandChangeRecord): Promise<BrandHistoryRow> {
  const { store } = deps;
  const after: BrandRow = {
    id: change.brandId,
    name: change.after.name,
    aliases: [...change.after.aliases],
    organizationIds: organizersOf(change.after),
    artistKeys: artistsOf(change.after),
    ...logoOf(change.after),
  };
  if (change.operation === 'merge') {
    await store.moveSeries(change.seriesMoved.map((s) => s.slug), change.brandId);
    await store.saveBrand(after);
    if (change.mergedFromId) await store.removeBrand(change.mergedFromId);
    if (store.syncSeriesBrandName) await store.syncSeriesBrandName(change.brandId, after.name);
  } else {
    await store.saveBrand(after);
    if (change.operation === 'rename' && store.syncSeriesBrandName) {
      await store.syncSeriesBrandName(change.brandId, after.name);
    }
  }
  const row: BrandHistoryRow = { id: deps.newId(), change, undoneAt: null };
  await store.writeHistory(row);
  return row;
}

export async function renameBrand(deps: ApplyDeps, brandId: string, name: unknown): Promise<BrandHistoryRow> {
  const brand = await requireBrand(deps.store, brandId);
  const others = await deps.store.listBrands();
  const change = planRename(brand, name, others, (deps.at ?? nowIso)());
  return commit(deps, change);
}

export async function setBrandOrganizations(
  deps: ApplyDeps,
  brandId: string,
  organizationIds: readonly string[],
): Promise<BrandHistoryRow> {
  const brand = await requireBrand(deps.store, brandId);
  return commit(deps, planOrganization(brand, organizationIds, (deps.at ?? nowIso)()));
}

export async function setBrandArtists(
  deps: ApplyDeps,
  brandId: string,
  artistKeys: readonly string[],
): Promise<BrandHistoryRow> {
  const brand = await requireBrand(deps.store, brandId);
  return commit(deps, planArtists(brand, artistKeys, (deps.at ?? nowIso)()));
}

export async function setBrandLogo(
  deps: ApplyDeps,
  brandId: string,
  logo: LogoMeta,
): Promise<BrandHistoryRow> {
  const brand = await requireBrand(deps.store, brandId);
  return commit(deps, planLogo(brand, logo, (deps.at ?? nowIso)()));
}

export async function mergeBrands(deps: ApplyDeps, sourceId: string, targetId: string): Promise<BrandHistoryRow> {
  const source = await requireBrand(deps.store, sourceId);
  const target = await requireBrand(deps.store, targetId);
  const series = await deps.store.listSeriesLinks();
  return commit(deps, planMerge(source, target, series, (deps.at ?? nowIso)()));
}

export async function undoBrandChange(deps: ApplyDeps, historyId: string): Promise<BrandHistoryRow> {
  const { store } = deps;
  const history = await store.getHistory(historyId);
  if (!history) throw new BrandError('That change was not found.', 404);
  const current = await store.getBrand(history.change.brandId);
  const series = await store.listSeriesLinks();
  const undo = planUndo(history.change, current, series, history.undoneAt !== null);

  if (undo.restoreBrand) {
    await store.saveBrand({ ...undo.restoreBrand });
    const back = new Map<string, string[]>();
    for (const r of undo.relinkSeries) back.set(r.brandId, [...(back.get(r.brandId) ?? []), r.slug]);
    for (const [brandId, slugs] of back) await store.moveSeries(slugs, brandId);
    if (store.syncSeriesBrandName) await store.syncSeriesBrandName(undo.restoreBrand.id, undo.restoreBrand.name);
  }
  await store.saveBrand({ ...undo.restoreTarget });
  if (history.change.operation === 'rename' && store.syncSeriesBrandName) {
    await store.syncSeriesBrandName(undo.restoreTarget.id, undo.restoreTarget.name);
  }
  const at = (deps.at ?? nowIso)();
  await store.markUndone(historyId, at);
  return { ...history, undoneAt: at };
}

// In-memory store for tests and local use. Names are checked for uniqueness by the plans, not here.
export function createMemoryBrandStore(
  brands: BrandRow[] = [],
  series: SeriesLink[] = [],
  editions: EditionBrief[] = [],
): BrandStore & { brands: Map<string, BrandRow>; series: Map<string, SeriesLink>; history: Map<string, BrandHistoryRow> } {
  const copy = (b: BrandRow): BrandRow => ({
    ...b,
    aliases: [...b.aliases],
    organizationIds: [...b.organizationIds],
    artistKeys: artistsOf(b),
    ...logoOf(b),
  });
  const brandMap = new Map(brands.map((b) => [b.id, copy(b)]));
  const seriesMap = new Map(series.map((s) => [s.slug, { ...s }]));
  const history = new Map<string, BrandHistoryRow>();
  return {
    brands: brandMap,
    series: seriesMap,
    history,
    async listBrands() {
      return [...brandMap.values()].map(copy);
    },
    async getBrand(id) {
      const b = brandMap.get(id);
      return b ? copy(b) : null;
    },
    async listBrandsByArtistKey(artistKey) {
      return [...brandMap.values()].filter((b) => artistsOf(b).includes(artistKey)).map(copy);
    },
    async listSeriesLinks() {
      return [...seriesMap.values()].map((s) => ({ ...s }));
    },
    async listSeriesEditions() {
      return editions.map((e) => ({ ...e }));
    },
    async saveBrand(row) {
      brandMap.set(row.id, copy(row));
    },
    async removeBrand(id) {
      brandMap.delete(id);
      for (const s of seriesMap.values()) if (s.brandId === id) s.brandId = null;
    },
    async moveSeries(slugs, brandId) {
      for (const slug of slugs) {
        const s = seriesMap.get(slug);
        if (s) s.brandId = brandId;
      }
    },
    async writeHistory(row) {
      history.set(row.id, { ...row, change: { ...row.change } });
    },
    async getHistory(id) {
      const h = history.get(id);
      return h ? { ...h } : null;
    },
    async markUndone(id, at) {
      const h = history.get(id);
      if (h) h.undoneAt = at;
    },
  };
}

// Returns the id of the brands row with this name (case-insensitive, trimmed), creating it when none
// exists. Used when a series is saved with brand text, so the Brands tab lists that brand.
// Throws on a database error or a name the plans would reject; the caller saves nothing.
export async function findOrCreateBrandId(db: SupabaseClient, rawName: string): Promise<string> {
  const name = normalizeBrandName(rawName);
  const key = brandKey(name);
  const lookup = async () => {
    const res = await db.from('brands').select('id').eq('name_key', key).maybeSingle();
    if (res.error) throw dbError(res.error, `findOrCreateBrandId: ${res.error.message}`);
    return (res.data as { id: string } | null)?.id ?? null;
  };
  const existing = await lookup();
  if (existing) return existing;
  const id = crypto.randomUUID();
  const ins = await db.from('brands').insert({ id, name, name_key: key });
  if (!ins.error) return id;
  // Another save may have created the same brand between the lookup and the insert.
  const again = await lookup();
  if (again) return again;
  throw dbError(ins.error, `findOrCreateBrandId: ${ins.error.message}`);
}

// Supabase store. Tables: brands, event_series (brand_id), brand_history (migrations 0047, 0048).
export function createSupabaseBrandStore(db: SupabaseClient): BrandStore {
  const fail = (what: string, error: { message: string } | null) => {
    if (error) throw dbError(error, `${what}: ${error.message}`);
  };
  const isMissingArtistKeys = (err: { message?: string } | null | undefined) =>
    /artist_keys/i.test(err?.message ?? '') && /does not exist|schema cache/i.test(err?.message ?? '');
  const isMissingLogoCols = (err: { message?: string } | null | undefined) =>
    /logo_(?:key|width|height|treatment)/i.test(err?.message ?? '') && /does not exist|schema cache/i.test(err?.message ?? '');
  const validTreatment = (v: unknown): LogoTreatment | null =>
    v === 'full_color' || v === 'mono_dark' || v === 'mono_light' ? v : null;
  // organization_ids (migration 0080) holds every organizer; a row with an empty list and an organization_id
  // reads as that one organizer. artist_keys (migration 0087) holds optional curating/founding artist keys.
  // logo_* (migration 0103) holds optional festival/brand logo metadata.
  interface RawBrandRow {
    id: string;
    name: string;
    aliases?: string[] | null;
    organization_id?: string | null;
    organization_ids?: string[] | null;
    artist_keys?: string[] | null;
    logo_key?: string | null;
    logo_width?: number | null;
    logo_height?: number | null;
    logo_treatment?: string | null;
  }
  interface RawSeriesLinkRow {
    slug: string;
    brand_id?: string | null;
    name?: string | null;
  }
  interface RawSeriesEditionRow {
    id: string;
    series_slug: string;
    name?: string | null;
    year?: number | null;
    start_date?: string | null;
    status?: string | null;
  }
  const toRow = (r: RawBrandRow): BrandRow => ({
    id: r.id,
    name: r.name,
    aliases: r.aliases ?? [],
    organizationIds:
      Array.isArray(r.organization_ids) && r.organization_ids.length > 0
        ? r.organization_ids
        : r.organization_id
          ? [r.organization_id]
          : [],
    artistKeys: Array.isArray(r.artist_keys) ? r.artist_keys : [],
    ...(r.logo_key
      ? {
          logoKey: String(r.logo_key),
          logoWidth: typeof r.logo_width === 'number' ? r.logo_width : null,
          logoHeight: typeof r.logo_height === 'number' ? r.logo_height : null,
          logoTreatment: validTreatment(r.logo_treatment) ?? 'full_color',
        }
      : { logoKey: null, logoWidth: null, logoHeight: null, logoTreatment: null }),
  });
  const COLUMNS = 'id, name, aliases, organization_id, organization_ids, artist_keys, logo_key, logo_width, logo_height, logo_treatment';
  const NO_LOGO_COLUMNS = 'id, name, aliases, organization_id, organization_ids, artist_keys';
  const LEGACY_COLUMNS = 'id, name, aliases, organization_id, organization_ids';
  const selectBrands = async <T extends { error: { code?: string; message: string } | null }>(run: (cols: string) => Promise<T>): Promise<T> => {
    let res = await run(COLUMNS);
    if (isMissingLogoCols(res.error)) res = await run(NO_LOGO_COLUMNS);
    if (isMissingArtistKeys(res.error)) res = await run(LEGACY_COLUMNS);
    return res;
  };
  return {
    async listBrands() {
      const rows = await fetchAllPages<RawBrandRow>(
        async (from, to) =>
          (await selectBrands(async (cols) => await db.from('brands').select(cols).order('id').range(from, to))) as {
            data: RawBrandRow[] | null;
            error: { code?: string; message: string } | null;
          },
        { onError: (error) => { throw dbError(error, `listBrands: ${error.message}`); } },
      );
      return rows.map(toRow);
    },
    async getBrand(id) {
      const res = (await selectBrands(async (cols) => await db.from('brands').select(cols).eq('id', id).maybeSingle())) as {
        data: RawBrandRow | null;
        error: { code?: string; message: string } | null;
      };
      fail('getBrand', res.error);
      return res.data ? toRow(res.data) : null;
    },
    async listBrandsByArtistKey(artistKey) {
      const res = (await selectBrands(async (cols) => await db.from('brands').select(cols).contains('artist_keys', [artistKey]).order('id').limit(200))) as {
        data: RawBrandRow[] | null;
        error: { code?: string; message: string } | null;
      };
      if (isMissingArtistKeys(res.error)) return [];
      fail('listBrandsByArtistKey', res.error);
      return (res.data ?? []).map(toRow);
    },
    async listSeriesLinks() {
      const rows = await fetchAllPages<RawSeriesLinkRow>(
        (from, to) => db.from('event_series').select('slug, brand_id, name').order('slug').range(from, to),
        { onError: (error) => { throw dbError(error, `listSeriesLinks: ${error.message}`); } },
      );
      return rows.map((r) => ({ slug: r.slug, brandId: r.brand_id ?? null, name: r.name ?? undefined }));
    },
    async listSeriesEditions() {
      // Pages of 1000 so a large catalog is read whole. Shared columns only.
      const out: EditionBrief[] = [];
      for (let from = 0; ; from += 1000) {
        const res = await db
          .from('event_editions')
          .select('id, series_slug, name, year, start_date, status')
          .not('series_slug', 'is', null)
          .order('id')
          .range(from, from + 999);
        fail('listSeriesEditions', res.error);
        const rows = (res.data ?? []) as RawSeriesEditionRow[];
        for (const r of rows) {
          out.push({ id: r.id, seriesSlug: r.series_slug, name: r.name ?? '', year: r.year ?? null, startDate: r.start_date ?? null, status: r.status ?? null });
        }
        if (rows.length < 1000) return out;
      }
    },
    async saveBrand(row) {
      const logo = logoOf(row);
      const payload: Record<string, any> = {
        id: row.id,
        name: row.name,
        name_key: brandKey(row.name),
        aliases: row.aliases,
        // organization_id stays equal to the first organizer, for its foreign key and older reads.
        organization_ids: row.organizationIds,
        organization_id: row.organizationIds[0] ?? null,
        artist_keys: artistsOf(row),
        logo_key: logo.logoKey ?? null,
        logo_width: logo.logoWidth ?? null,
        logo_height: logo.logoHeight ?? null,
        logo_treatment: logo.logoTreatment ?? null,
        updated_at: new Date().toISOString(),
      };
      let res = await db.from('brands').upsert(payload);
      if (isMissingLogoCols(res.error)) {
        delete payload.logo_key;
        delete payload.logo_width;
        delete payload.logo_height;
        delete payload.logo_treatment;
        res = await db.from('brands').upsert(payload);
      }
      if (isMissingArtistKeys(res.error)) {
        delete payload.artist_keys;
        res = await db.from('brands').upsert(payload);
      }
      fail('saveBrand', res.error);
    },
    async removeBrand(id) {
      const res = await db.from('brands').delete().eq('id', id);
      fail('removeBrand', res.error);
    },
    async moveSeries(slugs, brandId) {
      if (slugs.length === 0) return;
      const res = await db.from('event_series').update({ brand_id: brandId }).in('slug', [...slugs]);
      fail('moveSeries', res.error);
    },
    async syncSeriesBrandName(brandId, name) {
      const res = await db.from('event_series').update({ brand: name }).eq('brand_id', brandId);
      fail('syncSeriesBrandName', res.error);
    },
    async writeHistory(row) {
      const res = await db.from('brand_history').insert({
        id: row.id,
        operation: row.change.operation,
        brand_id: row.change.brandId,
        merged_from_id: row.change.mergedFromId ?? null,
        manifest: row.change,
      });
      fail('writeHistory', res.error);
    },
    async getHistory(id) {
      const res = await db.from('brand_history').select('id, manifest, undone_at').eq('id', id).maybeSingle();
      fail('getHistory', res.error);
      if (!res.data) return null;
      return { id: res.data.id, change: res.data.manifest as BrandChangeRecord, undoneAt: res.data.undone_at ?? null };
    },
    async markUndone(id, at) {
      const res = await db.from('brand_history').update({ undone_at: at }).eq('id', id);
      fail('markUndone', res.error);
    },
  };
}

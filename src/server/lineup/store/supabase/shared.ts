import type { SupabaseClient } from '@supabase/supabase-js';
import type { ArtistPortrait, Edition, EditionHeader, EditionPerformance, SeriesKind } from '../../types';
import type { UserScope } from '../types';
import { CanonicalStoreError } from '../types';
import { dbError } from '../../budget';
import { normalizeSchedule, scheduleFromSources } from '../../../events/sets';
import { fetchAllPages } from '../../../supabasePagination';

export interface SupabaseSharedCache {
  ownerId: { value: string | null } | null;
  knownSeriesSlugs: Set<string>;
}

export interface SupabaseCapabilities {
  artistKeysSupported: boolean;
  editionArtistKeysSupported: boolean;
  logoColsSupported: boolean;
}

export function createSharedCache(): SupabaseSharedCache {
  return { ownerId: null, knownSeriesSlugs: new Set() };
}

export const EDITION_HEADER_COLUMNS_WITH_LOGOS =
  'id, key, series_slug, year, name, start_date, end_date, venue, city, region, country, weekends, status, venue_id, subject_key, has_lineup, confirmed_at, updated_at, fact_source_note, subtitle, format, format_reason, house_rules, cancelled, artist_keys, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country, artist_keys, logo_key, logo_width, logo_height, logo_treatment, brands(name, artist_keys, logo_key, logo_width, logo_height, logo_treatment))';

export const EDITION_HEADER_COLUMNS =
  'id, key, series_slug, year, name, start_date, end_date, venue, city, region, country, weekends, status, venue_id, subject_key, has_lineup, confirmed_at, updated_at, fact_source_note, subtitle, format, format_reason, house_rules, cancelled, artist_keys, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country, artist_keys, brands(name, artist_keys))';

export const EDITION_HEADER_COLUMNS_NO_EDITION_KEYS =
  'id, key, series_slug, year, name, start_date, end_date, venue, city, region, country, weekends, status, venue_id, subject_key, has_lineup, confirmed_at, updated_at, fact_source_note, subtitle, format, format_reason, house_rules, cancelled, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country, artist_keys, brands(name, artist_keys))';

export const EDITION_HEADER_COLUMNS_LEGACY =
  'id, key, series_slug, year, name, start_date, end_date, venue, city, region, country, weekends, status, venue_id, subject_key, has_lineup, confirmed_at, updated_at, fact_source_note, subtitle, format, format_reason, house_rules, cancelled, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country)';

export const EDITION_SELECT_WITH_SERIES_LOGOS =
  '*, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country, artist_keys, logo_key, logo_width, logo_height, logo_treatment, brands(name, artist_keys, logo_key, logo_width, logo_height, logo_treatment))';

export const EDITION_SELECT_WITH_SERIES =
  '*, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country, artist_keys, brands(name, artist_keys))';

export const EDITION_SELECT_WITH_SERIES_LEGACY =
  '*, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country)';

export function isMissingRelation(error: { code?: string; message?: string } | null | undefined, name: string): boolean {
  if (!error) return false;
  return error.code === '42P01' || error.code === 'PGRST205' || new RegExp(name, 'i').test(error.message ?? '');
}

export function isMissingArtistKeys(err: { message?: string } | null | undefined): boolean {
  return /artist_keys/i.test(err?.message ?? '') && /does not exist|schema cache/i.test(err?.message ?? '');
}

export function isMissingLogoCols(err: { message?: string } | null | undefined): boolean {
  return /logo_(?:key|width|height|treatment)/i.test(err?.message ?? '') && /does not exist|schema cache/i.test(err?.message ?? '');
}

export function validLogoTreatment(v: unknown): 'full_color' | 'mono_dark' | 'mono_light' | undefined {
  return v === 'full_color' || v === 'mono_dark' || v === 'mono_light' ? v : undefined;
}

// Names migration 0065 only when the database says a tour table or function is missing, so other errors read as themselves.
export function tourMigrationHint(message: string): string {
  return /does not exist|could not find the function|schema cache/i.test(message) ? ' (apply 0065_tour_ingestion.sql)' : '';
}

// Names a migration only when the database says something is missing or out of date. A check that fails while
// merging tour-linked editions means 0066 (merge_editions moves tour links) is not applied yet.
export function mergeMigrationHint(message: string): string {
  if (/tour_edition_links_check/.test(message)) return ' (apply 0066_merge_editions_tour_links.sql)';
  if (/could not find the function|schema cache|does not exist/i.test(message)) return ' (apply 0066_merge_editions_tour_links.sql)';
  return '';
}

export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// One performances row as an edition performance (the row carries no edition ID).
export function toPerformance(p: any): EditionPerformance {
  return {
    artistKey: p.artist_key,
    slotId: p.slot_id ?? undefined,
    alias: p.alias ?? undefined,
    set: p.set ?? undefined,
    // Keep the stored value as it is: '{}' (empty) and NULL are different rows to the canonical apply's
    // fingerprint check (canonical_artist_state compares them as jsonb). Collapsing '{}' to undefined made
    // every preview of an artist with such a row fail as "out of date".
    b2b: p.b2b ?? undefined,
    name: p.name,
    days: p.days ?? [],
    stages: p.stages ?? [],
    status: p.status,
    billing: p.billing ?? undefined,
    verification: (p.verification as EditionPerformance['verification']) ?? 'verified',
    confidence: Number(p.confidence),
    sources: p.sources ?? [],
    ...(Array.isArray(p.schedule) && p.schedule.length ? { schedule: p.schedule } : {}),
    ...(Array.isArray(p.guests) && p.guests.length ? { guests: p.guests } : {}),
  };
}

export function performanceRow(editionId: string, p: EditionPerformance) {
  const schedule = p.schedule?.length ? normalizeSchedule(p.schedule) : scheduleFromSources(p.sources ?? []);
  const days = [...new Set([...(p.days ?? []), ...schedule.map((s) => s.day).filter((d): d is string => Boolean(d))])].sort();
  const stages = [...new Set([...(p.stages ?? []), ...schedule.map((s) => s.stage).filter((s): s is string => Boolean(s))])];
  const row: Record<string, any> = {
    edition_id: editionId,
    artist_key: p.artistKey,
    name: p.name,
    days,
    stages,
    status: p.status,
    billing: p.billing ?? null,
    verification: p.verification ?? 'verified',
    confidence: p.confidence,
    sources: p.sources,
  };
  if (p.slotId) row.slot_id = p.slotId;
  if (p.alias) row.alias = p.alias;
  if (p.set) row.set = p.set;
  if (p.b2b?.length) row.b2b = p.b2b;
  if (schedule.length) row.schedule = schedule;
  if (p.guests?.length) row.guests = p.guests;
  return row;
}

export function toEditionHeader(row: any): EditionHeader {
  const series = Array.isArray(row.event_series) ? row.event_series[0] : row.event_series;
  const brandObj = Array.isArray(series?.brands) ? series.brands[0] : series?.brands;
  const seriesBrand = (typeof brandObj?.name === 'string' && brandObj.name.trim()) ? brandObj.name : series?.brand;
  const seriesArtistKeys = Array.isArray(series?.artist_keys) ? series.artist_keys.filter((k: unknown) => typeof k === 'string' && k) : [];
  const seriesBrandArtistKeys = Array.isArray(brandObj?.artist_keys) ? brandObj.artist_keys.filter((k: unknown) => typeof k === 'string' && k) : [];
  const artistKeys = Array.isArray(row.artist_keys) ? row.artist_keys.filter((k: unknown) => typeof k === 'string' && k) : [];
  const seriesKind: SeriesKind | undefined = series?.kind === 'tour' || series?.kind === 'festival' ? series.kind : undefined;
  // Read-time logo inheritance: series override ?? brand default (zero extra queries).
  const logoSource = series?.logo_key ? series : brandObj?.logo_key ? brandObj : null;
  const resolvedLogoKey = typeof logoSource?.logo_key === 'string' && logoSource.logo_key ? logoSource.logo_key : undefined;
  const resolvedLogoTreatment = validLogoTreatment(logoSource?.logo_treatment);
  return {
    id: row.id,
    key: row.key,
    ...(row.series_slug != null ? { seriesSlug: row.series_slug } : {}),
    ...(series?.name != null ? { seriesName: series.name } : {}),
    ...(seriesBrand != null ? { seriesBrand } : {}),
    ...(series?.brand_id != null ? { seriesBrandId: series.brand_id } : {}),
    ...(seriesArtistKeys.length ? { seriesArtistKeys } : {}),
    ...(seriesBrandArtistKeys.length ? { seriesBrandArtistKeys } : {}),
    ...(series?.qualifier ? { seriesQualifier: series.qualifier } : {}),
    ...(Array.isArray(series?.aliases) && series.aliases.length ? { seriesAliases: series.aliases } : {}),
    ...(seriesKind ? { seriesKind } : {}),
    ...(seriesKind !== 'tour' && series?.city != null ? { seriesCity: series.city } : {}),
    ...(seriesKind !== 'tour' && series?.region != null ? { seriesRegion: series.region } : {}),
    ...(seriesKind !== 'tour' && series?.country != null ? { seriesCountry: series.country } : {}),
    year: row.year,
    name: row.name,
    ...(row.subtitle ? { subtitle: row.subtitle } : {}),
    startDate: row.start_date ?? undefined,
    endDate: row.end_date ?? undefined,
    venue: row.venue ?? undefined,
    city: row.city ?? undefined,
    region: row.region ?? undefined,
    country: row.country ?? undefined,
    ...(Array.isArray(row.weekends) && row.weekends.length ? { weekends: row.weekends } : {}),
    ...(row.venue_id != null ? { venueId: row.venue_id } : {}),
    ...(row.subject_key != null ? { subjectKey: row.subject_key } : {}),
    ...(row.has_lineup != null ? { hasLineup: row.has_lineup } : {}),
    status: row.status,
    confirmedAt: row.confirmed_at ?? undefined,
    updatedAt: row.updated_at,
    factSourceNote: row.fact_source_note ?? undefined,
    ...(row.weather != null ? { weather: row.weather } : {}),
    ...(row.format != null ? { format: row.format } : {}),
    ...(row.format_reason != null ? { formatReason: row.format_reason } : {}),
    ...(Array.isArray(row.house_rules) && row.house_rules.length ? { houseRules: row.house_rules } : {}),
    ...(row.cancelled === true ? { cancelled: true } : {}),
    ...(artistKeys.length ? { artistKeys } : {}),
    ...(resolvedLogoKey
      ? {
          logoKey: resolvedLogoKey,
          ...(typeof logoSource.logo_width === 'number' ? { logoWidth: logoSource.logo_width } : {}),
          ...(typeof logoSource.logo_height === 'number' ? { logoHeight: logoSource.logo_height } : {}),
          logoTreatment: resolvedLogoTreatment ?? 'full_color',
        }
      : {}),
  };
}

export function toEdition(row: any, perfs: any[]): Edition {
  return {
    ...toEditionHeader(row),
    performances: perfs.map((p: any) => toPerformance(p)),
  };
}

export class SupabaseStoreContext {
  readonly capabilities: SupabaseCapabilities = {
    artistKeysSupported: true,
    editionArtistKeysSupported: true,
    logoColsSupported: true,
  };
  readonly canonicalPortraitSnapshots = new Map<string, ArtistPortrait[]>();

  constructor(
    readonly db: SupabaseClient,
    readonly scope?: UserScope,
    readonly sharedCache: SupabaseSharedCache = createSharedCache(),
  ) {}

  // The owner's user id from the members table (0017), read once per isolate and
  // shared across forUser() scopes. Only the finished value is kept: a promise
  // shared with a later request can never settle once that request has ended.
  async ownerUserId(): Promise<string | null> {
    if (this.sharedCache.ownerId) return this.sharedCache.ownerId.value;
    const { data, error } = await this.db.from('members').select('user_id').eq('role', 'owner').maybeSingle();
    const value: string | null = error ? null : ((data as { user_id?: string | null } | null)?.user_id ?? null);
    this.sharedCache.ownerId = { value };
    return value;
  }

  own(table: string) {
    return (this.scope?.db ?? this.db).from(table);
  }

  // Supabase's query builder types are too deep to constrain here.
  mine<Q>(q: Q): Q {
    return this.scope ? (q as any).eq('user_id', this.scope.userId) : q;
  }

  stamp<R extends object>(row: R): R {
    return this.scope ? { ...row, user_id: this.scope.userId } : row;
  }

  check<T>(result: { data: T; error: { message: string } | null }, what: string): T {
    if (result.error) throw dbError(result.error, `Supabase ${what} failed: ${result.error.message}`);
    return result.data;
  }

  paginate<T = any>(
    fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string; message: string } | null }>,
    what: string,
    maxPages?: number,
  ): Promise<T[]> {
    return fetchAllPages<T>(fetchPage, {
      maxPages,
      onError: (error) => {
        throw dbError(error, `Supabase ${what} failed: ${error.message}`);
      },
    });
  }

  // Festivals import undo: one row is enough to keep the edition or series.
  async anyRow(table: string, column: string, value: string, label: string): Promise<boolean> {
    const rows = this.check(await this.db.from(table).select(column).eq(column, value).limit(1), label) as any[] | null;
    return (rows ?? []).length > 0;
  }

  async runWithArtistKeysFallback<T extends { error: { message?: string } | null }>(
    withCols: (cols: string) => Promise<T>,
    modern: string,
    legacy: string,
  ): Promise<T> {
    if (!this.capabilities.artistKeysSupported) return withCols(legacy);
    if (this.capabilities.logoColsSupported && modern === EDITION_SELECT_WITH_SERIES) {
      const res = await withCols(EDITION_SELECT_WITH_SERIES_LOGOS);
      if (!isMissingLogoCols(res.error)) {
        if (!isMissingArtistKeys(res.error)) return res;
        this.capabilities.artistKeysSupported = false;
        return withCols(legacy);
      }
      this.capabilities.logoColsSupported = false;
    }
    const res = await withCols(modern);
    if (isMissingArtistKeys(res.error)) {
      this.capabilities.artistKeysSupported = false;
      return withCols(legacy);
    }
    return res;
  }

  async runWithEditionHeaderFallback<T extends { error: { message?: string } | null }>(
    withCols: (cols: string) => Promise<T>,
  ): Promise<T> {
    if (this.capabilities.artistKeysSupported && this.capabilities.editionArtistKeysSupported && this.capabilities.logoColsSupported) {
      const res = await withCols(EDITION_HEADER_COLUMNS_WITH_LOGOS);
      if (!isMissingLogoCols(res.error) && !isMissingArtistKeys(res.error)) return res;
      if (isMissingLogoCols(res.error)) this.capabilities.logoColsSupported = false;
      if (isMissingArtistKeys(res.error)) this.capabilities.editionArtistKeysSupported = false;
    }
    if (this.capabilities.artistKeysSupported && this.capabilities.editionArtistKeysSupported) {
      const res = await withCols(EDITION_HEADER_COLUMNS);
      if (!isMissingArtistKeys(res.error)) return res;
      this.capabilities.editionArtistKeysSupported = false;
    }
    if (this.capabilities.artistKeysSupported) {
      const res = await withCols(EDITION_HEADER_COLUMNS_NO_EDITION_KEYS);
      if (!isMissingArtistKeys(res.error)) return res;
      this.capabilities.artistKeysSupported = false;
    }
    return withCols(EDITION_HEADER_COLUMNS_LEGACY);
  }

  // Every scope reads the shared artist_genres through the service client. A
  // member (not the owner) also gets their own additions from
  // user_artist_genres (0020), as source 'added', and writes only those.
  get memberGenres(): boolean {
    return Boolean(this.scope && this.scope.role !== 'owner');
  }

  // Shared genre writes, the change log and the seen-act list are owner and system only.
  ownerGenres(): void {
    if (this.memberGenres) throw new CanonicalStoreError('forbidden', 'Only the owner can do this.');
  }
}

export abstract class SupabaseRepoBase {
  constructor(protected readonly ctx: SupabaseStoreContext) {}

  protected get db(): SupabaseClient {
    return this.ctx.db;
  }

  protected get scope(): UserScope | undefined {
    return this.ctx.scope;
  }

  protected get sharedCache(): SupabaseSharedCache {
    return this.ctx.sharedCache;
  }

  protected get artistKeysSupported(): boolean {
    return this.ctx.capabilities.artistKeysSupported;
  }

  protected set artistKeysSupported(v: boolean) {
    this.ctx.capabilities.artistKeysSupported = v;
  }

  protected get editionArtistKeysSupported(): boolean {
    return this.ctx.capabilities.editionArtistKeysSupported;
  }

  protected set editionArtistKeysSupported(v: boolean) {
    this.ctx.capabilities.editionArtistKeysSupported = v;
  }

  protected get logoColsSupported(): boolean {
    return this.ctx.capabilities.logoColsSupported;
  }

  protected set logoColsSupported(v: boolean) {
    this.ctx.capabilities.logoColsSupported = v;
  }

  protected own(table: string) {
    return this.ctx.own(table);
  }

  protected mine<Q>(q: Q): Q {
    return this.ctx.mine(q);
  }

  protected stamp<R extends object>(row: R): R {
    return this.ctx.stamp(row);
  }

  protected check<T>(result: { data: T; error: { message: string } | null }, what: string): T {
    return this.ctx.check(result, what);
  }

  protected paginate<T = any>(
    fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string; message: string } | null }>,
    what: string,
    maxPages?: number,
  ): Promise<T[]> {
    return this.ctx.paginate(fetchPage, what, maxPages);
  }

  protected anyRow(table: string, column: string, value: string, label: string): Promise<boolean> {
    return this.ctx.anyRow(table, column, value, label);
  }

  protected runWithArtistKeysFallback<T extends { error: { message?: string } | null }>(
    withCols: (cols: string) => Promise<T>,
    modern: string,
    legacy: string,
  ): Promise<T> {
    return this.ctx.runWithArtistKeysFallback(withCols, modern, legacy);
  }

  protected runWithEditionHeaderFallback<T extends { error: { message?: string } | null }>(
    withCols: (cols: string) => Promise<T>,
  ): Promise<T> {
    return this.ctx.runWithEditionHeaderFallback(withCols);
  }

  protected get memberGenres(): boolean {
    return this.ctx.memberGenres;
  }

  protected ownerGenres(): void {
    this.ctx.ownerGenres();
  }
}

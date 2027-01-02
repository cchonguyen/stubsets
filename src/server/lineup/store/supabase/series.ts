import type { SeriesKind, SeriesRecord, SeriesSummary } from '../../types';
import type { MergeSummary, TaxonomyArtistKeySnapshot, TourStopSibling } from '../types';
import { EditionOccurrenceConflictError } from '../types';
import { dbError } from '../../budget';
import { normalizeName } from '../../normalizeName';
import { seriesSlugFor } from '../../text';
import { cleanSeriesName } from '../../seriesResolve';
import { brandKey } from '../../../brands/plan';
import { findOrCreateBrandId } from '../../../brands/store';
import type { SeriesArtistRow, TourCommitBatch, TourCommitCounts, TourLinkRow } from '../../../tours/types';
import type { TourStopCandidate, TourStopQuery } from '../../../tours/match';
import {
  isMissingArtistKeys,
  isMissingLogoCols,
  SupabaseRepoBase,
  tourMigrationHint,
  validLogoTreatment,
} from './shared';

export class SupabaseSeriesRepo extends SupabaseRepoBase {
  private rowToSeries(r: any): SeriesRecord {
    const kind: SeriesKind | undefined = r.kind === 'tour' || r.kind === 'festival' ? r.kind : undefined;
    const joinedBrand = Array.isArray(r.brands) ? r.brands[0] : r.brands;
    const brandName = (typeof joinedBrand?.name === 'string' && joinedBrand.name.trim()) ? joinedBrand.name : r.brand;
    const artistKeys = Array.isArray(r.artist_keys) ? r.artist_keys.filter((k: unknown) => typeof k === 'string' && k) : [];
    const logoKey = typeof r.logo_key === 'string' && r.logo_key ? r.logo_key : undefined;
    const logoTreatment = validLogoTreatment(r.logo_treatment);
    const brandLogoKey = typeof joinedBrand?.logo_key === 'string' && joinedBrand.logo_key ? joinedBrand.logo_key : undefined;
    const brandLogoTreatment = validLogoTreatment(joinedBrand?.logo_treatment);
    return {
      slug: r.slug,
      name: r.name,
      ...(kind ? { kind } : {}),
      ...(brandName != null ? { brand: brandName } : {}),
      ...(r.brand_id != null ? { brandId: r.brand_id } : {}),
      ...(artistKeys.length ? { artistKeys } : {}),
      ...(logoKey
        ? {
            logoKey,
            ...(typeof r.logo_width === 'number' ? { logoWidth: r.logo_width } : {}),
            ...(typeof r.logo_height === 'number' ? { logoHeight: r.logo_height } : {}),
            logoTreatment: logoTreatment ?? 'full_color',
          }
        : {}),
      ...(brandLogoKey
        ? {
            brandLogoKey,
            ...(typeof joinedBrand.logo_width === 'number' ? { brandLogoWidth: joinedBrand.logo_width } : {}),
            ...(typeof joinedBrand.logo_height === 'number' ? { brandLogoHeight: joinedBrand.logo_height } : {}),
            brandLogoTreatment: brandLogoTreatment ?? 'full_color',
          }
        : {}),
      ...(r.qualifier ? { qualifier: r.qualifier } : {}),
      ...(kind !== 'tour' && r.city != null ? { city: r.city } : {}),
      ...(kind !== 'tour' && r.region != null ? { region: r.region } : {}),
      ...(kind !== 'tour' && r.country != null ? { country: r.country } : {}),
      ...(Array.isArray(r.aliases) && r.aliases.length ? { aliases: r.aliases } : {}),
      lineupUrl: r.lineup_url ?? undefined,
      clashfinderSlugs: r.clashfinder_slugs ?? {},
      sourcePriority: r.source_priority ?? undefined,
    };
  }

  async getSeries(slug: string) {
    let res = this.logoColsSupported
      ? await this.db
          .from('event_series')
          .select('*, brands(name, logo_key, logo_width, logo_height, logo_treatment)')
          .eq('slug', slug)
          .maybeSingle()
      : await this.runWithArtistKeysFallback(
          async (cols) => await this.db.from('event_series').select(cols).eq('slug', slug).maybeSingle(),
          '*, brands(name)',
          '*',
        );
    if (isMissingLogoCols(res.error)) {
      this.logoColsSupported = false;
      res = await this.runWithArtistKeysFallback(
        async (cols) => await this.db.from('event_series').select(cols).eq('slug', slug).maybeSingle(),
        '*, brands(name)',
        '*',
      );
    }
    const r = this.check(res, 'getSeries');
    return r ? this.rowToSeries(r) : null;
  }

  // brand_id follows the brand text only when the text changes, so a brand moved in the Brands tab
  // is not undone by an unrelated series edit. A series with no brand text loses its brand link.
  private async brandIdPatch(s: SeriesRecord): Promise<{ brand_id?: string | null }> {
    const before = this.check(
      await this.db.from('event_series').select('brand').eq('slug', s.slug).maybeSingle(),
      'upsertSeries.brand',
    );
    const oldKey = before?.brand?.trim() ? brandKey(before.brand) : null;
    const newText = s.brand?.trim() ? s.brand : null;
    const newKey = newText ? brandKey(newText) : null;
    if (oldKey === newKey) return {};
    if (!newText) return { brand_id: null };
    return { brand_id: await findOrCreateBrandId(this.db, newText) };
  }

  async upsertSeries(s: SeriesRecord) {
    // No type stays empty (NULL, "Not set"): a series is never typed festival by default (series type fix).
    const kind: SeriesKind | null = s.kind === 'tour' || s.kind === 'festival' ? s.kind : null;
    const isTour = kind === 'tour';
    const brandPatch = await this.brandIdPatch(s);
    const artistKeys = Array.isArray(s.artistKeys)
      ? [...new Set(s.artistKeys.map((k) => normalizeName(k)).filter(Boolean))]
      : [];
    const payload: Record<string, any> = {
      slug: s.slug,
      name: s.name,
      kind,
      brand: s.brand ?? null,
      qualifier: s.qualifier?.trim() || null,
      ...brandPatch,
      ...(this.artistKeysSupported ? { artist_keys: artistKeys } : {}),
      ...(this.logoColsSupported && s.logoKey !== undefined
        ? {
            logo_key: s.logoKey || null,
            logo_width: s.logoKey ? (s.logoWidth ?? null) : null,
            logo_height: s.logoKey ? (s.logoHeight ?? null) : null,
            logo_treatment: s.logoKey ? (s.logoTreatment ?? 'full_color') : null,
          }
        : {}),
      city: isTour ? null : (s.city ?? null),
      region: isTour ? null : (s.region ?? null),
      country: isTour ? null : (s.country ?? null),
      aliases: s.aliases ?? [],
      lineup_url: s.lineupUrl ?? null,
      clashfinder_slugs: s.clashfinderSlugs ?? {},
      source_priority: s.sourcePriority ?? null,
    };
    let res = await this.db.from('event_series').upsert(payload);
    if (isMissingLogoCols(res.error)) {
      this.logoColsSupported = false;
      delete payload.logo_key;
      delete payload.logo_width;
      delete payload.logo_height;
      delete payload.logo_treatment;
      res = await this.db.from('event_series').upsert(payload);
    }
    if (isMissingArtistKeys(res.error)) {
      this.artistKeysSupported = false;
      delete payload.artist_keys;
      res = await this.db.from('event_series').upsert(payload);
    }
    this.check(res, 'upsertSeries');
  }

  async listSeries(opts: { query?: string; brand?: string; limit?: number } = {}): Promise<SeriesSummary[]> {
    const limit = Math.max(1, Math.min(5000, Math.floor(opts.limit ?? 100)));
    const { data, error } = await this.db.rpc('list_canonical_series_summary', {
      p_query: opts.query?.trim() || null,
      p_brand: opts.brand?.trim() || null,
      p_limit: limit,
    });
    if (error) throw dbError(error, `listSeries (apply 0046_series_kind_and_place.sql): ${error.message}`);
    // The summary function predates 0058/0087/0103, so qualifier, brand_id, artist_keys, logos, and live brand name are read beside it.
    const slugs = [...new Set(((data ?? []) as any[]).map((r) => r.slug as string).filter(Boolean))];
    const extras = new Map<string, any>();
    for (let i = 0; i < slugs.length; i += 200) {
      const chunk = slugs.slice(i, i + 200);
      let extraRes: { data: any; error: any } = this.logoColsSupported
        ? await this.db
            .from('event_series')
            .select('slug, qualifier, brand_id, artist_keys, logo_key, logo_width, logo_height, logo_treatment, brands(name, logo_key, logo_width, logo_height, logo_treatment)')
            .in('slug', chunk)
        : await this.runWithArtistKeysFallback(
            async (cols) => await this.db.from('event_series').select(cols).in('slug', chunk),
            'slug, qualifier, brand_id, artist_keys, brands(name)',
            'slug, qualifier, brand_id, brands(name)',
          );
      if (isMissingLogoCols(extraRes.error)) {
        this.logoColsSupported = false;
        extraRes = await this.runWithArtistKeysFallback(
          async (cols) => await this.db.from('event_series').select(cols).in('slug', chunk),
          'slug, qualifier, brand_id, artist_keys, brands(name)',
          'slug, qualifier, brand_id, brands(name)',
        );
      }
      const rows = this.check(extraRes, 'listSeries.qualifier (apply 0058_series_levels.sql)') as Array<any> | null;
      for (const q of rows ?? []) extras.set(q.slug as string, q);
    }
    return ((data ?? []) as any[]).map((r) => {
      const ex = extras.get(r.slug);
      return {
        ...this.rowToSeries({
          ...r,
          qualifier: ex?.qualifier,
          brand_id: ex?.brand_id ?? r.brand_id,
          artist_keys: ex?.artist_keys,
          logo_key: ex?.logo_key,
          logo_width: ex?.logo_width,
          logo_height: ex?.logo_height,
          logo_treatment: ex?.logo_treatment,
          brands: ex?.brands,
        }),
        editionCount: Number(r.edition_count ?? 0),
      };
    });
  }

  async listSeriesByArtistKey(artistKey: string): Promise<SeriesRecord[]> {
    if (!this.artistKeysSupported) return [];
    const key = normalizeName(artistKey);
    if (!key) return [];
    const res = await this.db
      .from('event_series')
      .select('slug, name, kind, brand, brand_id, qualifier, aliases, city, region, country, artist_keys, brands(name)')
      .contains('artist_keys', [key])
      .order('slug')
      .limit(200);
    if (isMissingArtistKeys(res.error)) {
      this.artistKeysSupported = false;
      return [];
    }
    const rows = this.check(res, 'listSeriesByArtistKey') as any[] | null;
    return (rows ?? []).map((r) => this.rowToSeries(r));
  }

  async replaceTaxonomyArtistKey(fromKey: string, toKey: string): Promise<TaxonomyArtistKeySnapshot> {
    const empty: TaxonomyArtistKeySnapshot = { series: [], brands: [], editions: [] };
    const from = normalizeName(fromKey);
    const to = normalizeName(toKey);
    if (!from || !to || from === to) return empty;
    const cleanList = (list: unknown): string[] =>
      Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string' && Boolean(k)) : [];
    const replaceInList = (list: unknown): string[] => {
      const arr = cleanList(list);
      const out: string[] = [];
      for (const k of arr) {
        const next = k === from ? to : k;
        if (next && !out.includes(next)) out.push(next);
      }
      return out;
    };
    const readAllWithOptionalArtistKeys = async (
      runPage: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>,
    ): Promise<{ data: any[]; error: any }> => {
      const out: any[] = [];
      for (let from = 0; ; from += 1000) {
        const res = await runPage(from, from + 999);
        if (res.error) return { data: [], error: res.error };
        const page = res.data ?? [];
        out.push(...page);
        if (page.length < 1000) return { data: out, error: null };
      }
    };
    const [seriesRes, brandsRes, editionsRes] = await Promise.all([
      this.artistKeysSupported
        ? readAllWithOptionalArtistKeys((fromPage, toPage) =>
            this.db.from('event_series').select('slug, artist_keys').contains('artist_keys', [from]).order('slug').range(fromPage, toPage),
          )
        : Promise.resolve({ data: [], error: null }),
      this.artistKeysSupported
        ? readAllWithOptionalArtistKeys((fromPage, toPage) =>
            this.db.from('brands').select('id, artist_keys').contains('artist_keys', [from]).order('id').range(fromPage, toPage),
          )
        : Promise.resolve({ data: [], error: null }),
      this.editionArtistKeysSupported
        ? readAllWithOptionalArtistKeys((fromPage, toPage) =>
            this.db.from('event_editions').select('id, artist_keys').contains('artist_keys', [from]).order('id').range(fromPage, toPage),
          )
        : Promise.resolve({ data: [], error: null }),
    ]);

    let seriesRows: Array<{ slug: string; artist_keys: string[] }> = [];
    let brandRows: Array<{ id: string; artist_keys: string[] }> = [];
    if (isMissingArtistKeys(seriesRes.error) || isMissingArtistKeys(brandsRes.error)) {
      this.artistKeysSupported = false;
    } else {
      seriesRows = (this.check(seriesRes, 'replaceTaxonomyArtistKey.series') ?? []) as Array<{ slug: string; artist_keys: string[] }>;
      brandRows = (this.check(brandsRes, 'replaceTaxonomyArtistKey.brands') ?? []) as Array<{ id: string; artist_keys: string[] }>;
    }

    let editionRows: Array<{ id: string; artist_keys: string[] }> = [];
    if (isMissingArtistKeys(editionsRes.error)) {
      this.editionArtistKeysSupported = false;
    } else {
      editionRows = (this.check(editionsRes, 'replaceTaxonomyArtistKey.editions') ?? []) as Array<{ id: string; artist_keys: string[] }>;
    }

    const snapshot: TaxonomyArtistKeySnapshot = {
      series: seriesRows.map((s) => ({ slug: s.slug, artistKeys: cleanList(s.artist_keys) })),
      brands: brandRows.map((b) => ({ id: b.id, artistKeys: cleanList(b.artist_keys) })),
      editions: editionRows.map((e) => ({ id: e.id, artistKeys: cleanList(e.artist_keys) })),
    };

    for (const s of seriesRows) {
      this.check(
        await this.db.from('event_series').update({ artist_keys: replaceInList(s.artist_keys) }).eq('slug', s.slug),
        'replaceTaxonomyArtistKey.seriesUpdate',
      );
    }
    for (const b of brandRows) {
      this.check(
        await this.db.from('brands').update({ artist_keys: replaceInList(b.artist_keys) }).eq('id', b.id),
        'replaceTaxonomyArtistKey.brandUpdate',
      );
    }
    for (const e of editionRows) {
      this.check(
        await this.db.from('event_editions').update({ artist_keys: replaceInList(e.artist_keys) }).eq('id', e.id),
        'replaceTaxonomyArtistKey.editionUpdate',
      );
    }
    return snapshot;
  }

  async restoreTaxonomyArtistKeys(snapshot: TaxonomyArtistKeySnapshot): Promise<void> {
    if (this.artistKeysSupported) {
      for (const s of snapshot.series) {
        const res = await this.db.from('event_series').update({ artist_keys: s.artistKeys }).eq('slug', s.slug);
        if (isMissingArtistKeys(res.error)) {
          this.artistKeysSupported = false;
          break;
        }
        this.check(res, 'restoreTaxonomyArtistKeys.series');
      }
      if (this.artistKeysSupported) {
        for (const b of snapshot.brands) {
          const res = await this.db.from('brands').update({ artist_keys: b.artistKeys }).eq('id', b.id);
          if (isMissingArtistKeys(res.error)) {
            this.artistKeysSupported = false;
            break;
          }
          this.check(res, 'restoreTaxonomyArtistKeys.brands');
        }
      }
    }
    if (this.editionArtistKeysSupported) {
      for (const e of snapshot.editions) {
        const res = await this.db.from('event_editions').update({ artist_keys: e.artistKeys }).eq('id', e.id);
        if (isMissingArtistKeys(res.error)) {
          this.editionArtistKeysSupported = false;
          break;
        }
        this.check(res, 'restoreTaxonomyArtistKeys.editions');
      }
    }
  }

  // One slim read: no edition counts (the summary function joins every edition) and no second qualifier read.
  async listFestivalSeries(): Promise<SeriesRecord[]> {
    const out: SeriesRecord[] = [];
    for (let from = 0; ; from += 1000) {
      const rows = (this.check(
        await this.db.from('event_series').select('slug, name, kind, aliases, city, region, country').neq('kind', 'tour').order('slug').range(from, from + 999),
        'listFestivalSeries (apply 0046_series_kind_and_place.sql)',
      ) ?? []) as any[];
      out.push(...rows.map((r) => this.rowToSeries(r)));
      if (rows.length < 1000) return out;
    }
  }

  async mergeSeries(keepSlug: string, dropSlug: string): Promise<MergeSummary> {
    const { data, error } = await this.db.rpc('merge_canonical_series', {
      p_keep_slug: keepSlug,
      p_drop_slug: dropSlug,
    });
    if (error) throw dbError(error, `mergeSeries (apply 0046_series_kind_and_place.sql): ${error.message}`);
    return (data ?? {}) as MergeSummary;
  }

  async findSeriesByAliases(phrases: string[]) {
    const uniquePhrases = [...new Set(phrases.map((p) => p.trim()).filter((p) => p.length >= 2))];
    if (!uniquePhrases.length) return [];
    const slugs = [...new Set(uniquePhrases.flatMap((p) => [seriesSlugFor(cleanSeriesName(p)), seriesSlugFor(p)]).filter(Boolean))];
    const cols = 'slug, name, kind, aliases, city, region';
    const bySlug = slugs.length
      ? (this.check(
          await this.db.from('event_series').select(cols).in('slug', slugs).limit(20),
          'findSeriesByAliases slugs',
        ) as any[] | null) ?? []
      : [];
    const rows = bySlug.length
      ? bySlug
      : (this.check(
          await this.db.from('event_series').select(cols).overlaps('aliases', uniquePhrases).limit(20),
          'findSeriesByAliases aliases',
        ) as any[] | null) ?? [];
    return rows.map((r) => ({
      slug: String(r.slug),
      name: String(r.name ?? r.slug),
      ...(r.kind ? { kind: String(r.kind) } : {}),
      ...(Array.isArray(r.aliases) && r.aliases.length ? { aliases: r.aliases.map(String) } : {}),
      ...(r.city ? { city: String(r.city) } : {}),
      ...(r.region ? { region: String(r.region) } : {}),
    }));
  }

  async findSeriesByNameOrAlias(phrases: string[]): Promise<SeriesRecord[]> {
    const uniqueRaw = [...new Set(phrases.map((p) => p.trim()).filter(Boolean))];
    if (!uniqueRaw.length) return [];
    const cleanedPhrases = [...new Set(uniqueRaw.map((p) => cleanSeriesName(p)).filter(Boolean))];
    const aliasVariants = [
      ...new Set(
        [...uniqueRaw, ...cleanedPhrases].flatMap((p) => [p, p.toLowerCase(), p.toUpperCase()]).filter(Boolean),
      ),
    ];
    const seen = new Map<string, SeriesRecord>();
    const addRows = (rows: any[] | null) => {
      for (const r of rows ?? []) {
        const rec = this.rowToSeries(r);
        if (!seen.has(rec.slug)) seen.set(rec.slug, rec);
      }
    };
    const queries = [
      ...cleanedPhrases.slice(0, 2).map(async (phrase) => {
        const escaped = phrase.replace(/[%_\\]/g, '\\$&');
        const rows = this.check(
          await this.db.from('event_series').select('*').ilike('name', `%${escaped}%`).limit(20),
          'findSeriesByNameOrAlias name',
        ) as any[] | null;
        addRows(rows);
      }),
      (async () => {
        if (!aliasVariants.length) return;
        const rows = this.check(
          await this.db.from('event_series').select('*').overlaps('aliases', aliasVariants).limit(20),
          'findSeriesByNameOrAlias aliases',
        ) as any[] | null;
        addRows(rows);
      })(),
    ];
    await Promise.all(queries);
    return [...seen.values()];
  }

  async listTourStopSiblings(seriesSlugs: string[]): Promise<Map<string, TourStopSibling[]>> {
    const out = new Map<string, TourStopSibling[]>();
    const unique = [...new Set(seriesSlugs.filter(Boolean))];
    if (!unique.length) return out;
    const CHUNK = 100;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const chunk = unique.slice(i, i + CHUNK);
      const rows = await this.paginate<{
        id: string;
        series_slug: string;
        start_date?: string | null;
        city?: string | null;
        venue?: string | null;
        format?: string | null;
        cancelled?: boolean | null;
      }>(
        (from, to) =>
          this.db
            .from('event_editions')
            .select('id, series_slug, start_date, city, venue, format, cancelled')
            .in('series_slug', chunk)
            .neq('status', 'draft')
            .order('start_date', { ascending: true })
            .order('id')
            .range(from, to),
        'listTourStopSiblings',
      );
      for (const r of rows) {
        const list = out.get(r.series_slug) ?? [];
        list.push({
          id: r.id,
          seriesSlug: r.series_slug,
          ...(r.start_date ? { startDate: r.start_date } : {}),
          ...(r.city ? { city: r.city } : {}),
          ...(r.venue ? { venue: r.venue } : {}),
          ...(r.format ? { format: r.format } : {}),
          ...(r.cancelled === true ? { cancelled: true } : {}),
        });
        out.set(r.series_slug, list);
      }
    }
    return out;
  }

  // One transaction: tour_commit (migration 0065) writes the batch, links, artists and change rows together.
  async commitTourBatch(batch: TourCommitBatch): Promise<TourCommitCounts> {
    const { data, error } = await this.db.rpc('tour_commit', { p_batch: batch });
    if (error) throw dbError(error, `commitTourBatch${tourMigrationHint(error.message)}: ${error.message}`);
    const r = (data ?? {}) as { links?: number; artists?: number; changes?: number };
    return { links: r.links ?? 0, artists: r.artists ?? 0, changes: r.changes ?? 0 };
  }

  async listTourLinks(seriesSlug: string): Promise<TourLinkRow[]> {
    return this.paginate<TourLinkRow>(
      (from, to) => this.db.from('tour_edition_links').select('*').eq('series_slug', seriesSlug).order('id').range(from, to),
      'listTourLinks',
    );
  }

  // Only an open placeholder can be linked; the update matches nothing when the link is already linked.
  async linkTourPlaceholder(linkId: string, editionId: string): Promise<TourLinkRow> {
    const rows = this.check(
      await this.db
        .from('tour_edition_links')
        .update({ edition_id: editionId })
        .eq('id', linkId)
        .is('edition_id', null)
        .select('*'),
      'linkTourPlaceholder',
    ) as TourLinkRow[];
    if (!rows.length) throw new EditionOccurrenceConflictError('That night is not an open placeholder.');
    return rows[0];
  }

  // tour_suggest (migration 0065): a year is the whole year; the function never offers a draft.
  async tourSuggest(q: TourStopQuery): Promise<TourStopCandidate[]> {
    const from = q.startDate ?? `${q.year}-01-01`;
    const to = q.startDate ?? `${q.year}-12-31`;
    const { data, error } = await this.db.rpc('tour_suggest', {
      p_artist_keys: q.artistKeys,
      p_place: q.place,
      p_from: from,
      p_to: to,
      p_exclude: q.exclude,
      p_limit: q.limit,
    });
    if (error) throw dbError(error, `tourSuggest${tourMigrationHint(error.message)}: ${error.message}`);
    return ((data ?? []) as any[]).map((r) => ({
      editionId: r.edition_id,
      name: r.name,
      ...(r.series_slug ? { seriesSlug: r.series_slug } : {}),
      ...(r.start_date ? { startDate: r.start_date } : {}),
      ...(r.end_date ? { endDate: r.end_date } : {}),
      ...(r.venue ? { venue: r.venue } : {}),
      ...(r.city ? { city: r.city } : {}),
      ...(r.region ? { region: r.region } : {}),
      ...(r.country ? { country: r.country } : {}),
      ...(r.subject_key ? { subjectKey: r.subject_key } : {}),
      placeScore: Number(r.place_score),
    }));
  }

  async listSeriesArtists(seriesSlug: string): Promise<SeriesArtistRow[]> {
    return this.paginate<SeriesArtistRow>(
      (from, to) =>
        this.db.from('series_artists').select('*').eq('series_slug', seriesSlug).order('artist_key').order('leg_name').range(from, to),
      'listSeriesArtists',
    );
  }

  async seriesInUse(slug: string): Promise<boolean> {
    return (
      (await this.anyRow('event_editions', 'series_slug', slug, 'seriesInUse editions')) ||
      (await this.anyRow('logged_events', 'series_slug', slug, 'seriesInUse events')) ||
      (await this.anyRow('tour_edition_links', 'series_slug', slug, 'seriesInUse tour links')) ||
      (await this.anyRow('series_artists', 'series_slug', slug, 'seriesInUse credits'))
    );
  }

  async deleteSeries(slug: string): Promise<void> {
    this.check(await this.db.from('event_series').delete().eq('slug', slug), 'deleteSeries');
  }
}

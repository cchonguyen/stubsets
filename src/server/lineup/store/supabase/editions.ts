import type {
  ArtistIdentity,
  Edition,
  EditionArtistRef,
  EditionChange,
  EditionHeader,
  EditionInference,
  InferenceStatus,
  InferenceVote,
  NewEditionInference,
  SeriesRecord,
  SeriesSummary,
} from '../../types';
import {
  type ActSetRow,
  assertNoPersonalFields,
  type CanonicalEditionPageOptions,
  type CanonicalEditionStatusFilter,
  type EditionConflictInfo,
  EditionOccurrenceConflictError,
  ExternalIdConflictError,
  isEditionSuggestQuery,
  type MergeSummary,
  suggestEditionMatches,
  type SuggestEditionOptions,
} from '../types';
import { type LineupFacts, lineupFacts } from '../../../events/scale';
import { normalizeCountryDisplay, regionCode, sameCountry } from '../../../events/regions';
import { dbError } from '../../budget';
import { normalizeName } from '../../normalizeName';
import {
  EDITION_SELECT_WITH_SERIES,
  EDITION_SELECT_WITH_SERIES_LEGACY,
  isMissingArtistKeys,
  mergeMigrationHint,
  performanceRow,
  SupabaseRepoBase,
  type SupabaseStoreContext,
  toEdition,
  toEditionHeader,
} from './shared';

function mapEditionInference(r: any): EditionInference {
  return {
    id: r.id, editionId: r.edition_id, field: r.field, ...(r.subject != null ? { subject: r.subject } : {}), value: r.value, reason: r.reason, rule: r.rule,
    inputs: r.inputs ?? [], parents: r.parents ?? [], status: r.status, actor: r.actor, createdAt: r.created_at,
    resolvedAt: r.resolved_at ?? undefined, resolvedBy: r.resolved_by ?? undefined, resolvedReason: r.resolved_reason ?? undefined,
  };
}

function mapInferenceVote(r: any): InferenceVote {
  return { id: r.id, inferenceId: r.inference_id, memberId: r.member_id, createdAt: r.created_at };
}

export interface SupabaseEditionsDeps {
  getSeries: (slug: string) => Promise<SeriesRecord | null>;
  upsertSeries: (s: SeriesRecord) => Promise<void>;
  listSeries: (opts?: { query?: string; brand?: string; limit?: number }) => Promise<SeriesSummary[]>;
  ensureArtists: (list: ArtistIdentity[]) => Promise<void>;
}

export class SupabaseEditionsRepo extends SupabaseRepoBase {
  constructor(
    ctx: SupabaseStoreContext,
    private readonly deps: SupabaseEditionsDeps,
  ) {
    super(ctx);
  }

  private async loadEdition(row: any): Promise<Edition> {
    const perfs = await this.paginate<any>(
      (from, to) => this.db.from('performances').select('*').eq('edition_id', row.id).order('id').range(from, to),
      'loadEdition performances',
    );
    return toEdition(row, perfs);
  }

  // A few requests for many editions: ids go in the URL 100 at a time, and
  // performances come in pages of 1000 (Supabase's row cap per select).
  async getEditions(ids: string[]) {
    const out: Edition[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const rows = this.check(
        await this.runWithArtistKeysFallback(
          async (cols) => await this.db.from('event_editions').select(cols).in('id', chunk),
          EDITION_SELECT_WITH_SERIES,
          EDITION_SELECT_WITH_SERIES_LEGACY,
        ),
        'getEditions',
      );
      const perfs: any[] = [];
      for (let from = 0; ; from += 1000) {
        const page = this.check(
          await this.db.from('performances').select('*').in('edition_id', chunk).order('edition_id').order('artist_key').range(from, from + 999),
          'getEditions performances',
        );
        perfs.push(...(page ?? []));
        if ((page ?? []).length < 1000) break;
      }
      for (const r of (rows ?? []) as any[]) out.push(toEdition(r, perfs.filter((p: any) => p.edition_id === r.id)));
    }
    return out;
  }

  async getEditionHeaders(ids: string[]): Promise<EditionHeader[]> {
    const out: EditionHeader[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const rows = this.check(
        await this.runWithEditionHeaderFallback(
          async (cols) => await this.db.from('event_editions').select(cols).in('id', chunk),
        ),
        'getEditionHeaders',
      );
      for (const r of rows ?? []) out.push(toEditionHeader(r));
    }
    return out;
  }

  async getEditionByKey(key: string) {
    const row = this.check(
      await this.runWithArtistKeysFallback(
        async (cols) => await this.db.from('event_editions').select(cols).eq('key', key).maybeSingle(),
        EDITION_SELECT_WITH_SERIES,
        EDITION_SELECT_WITH_SERIES_LEGACY,
      ),
      'getEditionByKey',
    );
    return row ? this.loadEdition(row) : null;
  }

  async getEdition(id: string) {
    const row = this.check(
      await this.runWithArtistKeysFallback(
        async (cols) => await this.db.from('event_editions').select(cols).eq('id', id).maybeSingle(),
        EDITION_SELECT_WITH_SERIES,
        EDITION_SELECT_WITH_SERIES_LEGACY,
      ),
      'getEdition',
    );
    return row ? this.loadEdition(row) : null;
  }

  async getEditionHeader(id: string): Promise<EditionHeader | null> {
    const row = this.check(
      await this.runWithEditionHeaderFallback(
        async (cols) => await this.db.from('event_editions').select(cols).eq('id', id).maybeSingle(),
      ),
      'getEditionHeader',
    );
    return row ? toEditionHeader(row) : null;
  }

  async findEditionByOccurrence(startDate: string, venueId: string, subjectKey: string): Promise<Edition | null> {
    const row = this.check(
      await this.runWithArtistKeysFallback(
        async (cols) =>
          await this.db
            .from('event_editions')
            .select(cols)
            .eq('start_date', startDate)
            .eq('venue_id', venueId)
            .eq('subject_key', subjectKey)
            .maybeSingle(),
        EDITION_SELECT_WITH_SERIES,
        EDITION_SELECT_WITH_SERIES_LEGACY,
      ),
      'findEditionByOccurrence',
    );
    return row ? this.loadEdition(row) : null;
  }

  private async upsertEditionRow(e: EditionHeader, hasLineup: boolean | null, label: string) {
    const seriesSlug = e.seriesSlug?.trim() || null;
    if (seriesSlug && !this.sharedCache.knownSeriesSlugs.has(seriesSlug)) {
      const series = await this.deps.getSeries(seriesSlug);
      if (!series) await this.deps.upsertSeries({ slug: seriesSlug, name: e.seriesName ?? e.name });
      this.sharedCache.knownSeriesSlugs.add(seriesSlug);
    }
    const normalizedArtistKeys =
      e.artistKeys === undefined
        ? undefined
        : Array.isArray(e.artistKeys)
          ? [...new Set(e.artistKeys.map((k) => normalizeName(k)).filter(Boolean))]
          : [];
    const payload: Record<string, any> = {
      id: e.id,
      key: e.key,
      series_slug: seriesSlug,
      year: e.year,
      name: e.name,
      start_date: e.startDate ?? null,
      end_date: e.endDate ?? null,
      venue: e.venue ?? null,
      city: e.city ?? null,
      region: e.region ?? null,
      country: normalizeCountryDisplay(e.country) ?? null,
      weekends: e.weekends ?? [],
      venue_id: e.venueId ?? null,
      subject_key: e.subjectKey ?? null,
      has_lineup: hasLineup,
      status: e.status,
      confirmed_at: e.confirmedAt ?? null,
      fact_source_note: e.factSourceNote ?? null,
      // Left out when unset, so a save that does not carry the subtitle keeps the stored one; '' clears it.
      ...(e.subtitle !== undefined ? { subtitle: e.subtitle.trim() || null } : {}),
      // Left out when unset, so an edition save that does not carry weather keeps the stored record.
      ...(e.weather !== undefined ? { weather: e.weather } : {}),
      // Same rule for the shared Format (0081): left out when unset, null clears it.
      ...(e.format !== undefined ? { format: e.format } : {}),
      ...(e.formatReason !== undefined ? { format_reason: e.formatReason } : {}),
      ...(e.houseRules !== undefined ? { house_rules: e.houseRules && e.houseRules.length ? e.houseRules : null } : {}),
      ...(e.cancelled !== undefined ? { cancelled: e.cancelled === true } : {}),
      // Same rule for edition artist_keys (0102): left out when unset, null or [] clears to '{}'.
      ...(normalizedArtistKeys !== undefined && this.editionArtistKeysSupported ? { artist_keys: normalizedArtistKeys } : {}),
      updated_at: e.updatedAt,
    };
    let written = await this.db.from('event_editions').upsert(payload);
    if (isMissingArtistKeys(written.error)) {
      this.editionArtistKeysSupported = false;
      delete payload.artist_keys;
      written = await this.db.from('event_editions').upsert(payload);
    }
    // event_editions_occurrence_uidx: another edition already holds this date, venue and subject.
    const err = written.error as { code?: string; message: string } | null;
    if (err && (err.code === '23505' || /event_editions_occurrence_uidx/.test(err.message))) {
      let conflictingEdition: EditionConflictInfo | undefined;
      if (e.startDate && e.venueId && e.subjectKey) {
        try {
          const clash = await this.findEditionByOccurrence(e.startDate, e.venueId, e.subjectKey);
          if (clash && clash.id !== e.id) {
            conflictingEdition = { id: clash.id, key: clash.key, name: clash.name };
          }
        } catch {
          // ignore lookup errors
        }
      }
      throw new EditionOccurrenceConflictError(e.id, e.startDate, e.venueId, e.subjectKey, conflictingEdition);
    }
    this.check(written, label);
  }

  async updateEditionHeader(e: EditionHeader) {
    await this.upsertEditionRow(e, e.hasLineup ?? null, 'updateEditionHeader');
  }

  async upsertEdition(e: Edition) {
    await this.upsertEditionRow(e, e.performances.length > 0 ? true : (e.hasLineup ?? null), 'upsertEdition');
    await this.deps.ensureArtists(e.performances.map((p) => ({ key: p.artistKey, name: p.name })));
    this.check(await this.db.from('performances').delete().eq('edition_id', e.id), 'upsertEdition clear');
    if (e.performances.length > 0) {
      const perfRows = e.performances.map((p) => performanceRow(e.id, p));
      let ins = await this.db.from('performances').insert(perfRows);
      // Deploy-window fallback before migration 0094 adds performances.schedule.
      if (
        ins.error &&
        (ins.error.code === '42703' || ins.error.code === 'PGRST204') &&
        /schedule/i.test(ins.error.message ?? '')
      ) {
        const legacyRows = perfRows.map(({ schedule: _schedule, ...rest }) => rest);
        ins = await this.db.from('performances').insert(legacyRows);
      }
      this.check(ins, 'upsertEdition performances');
    }
  }

  async editionLineupFacts(ids: string[]) {
    const out: Record<string, LineupFacts> = {};
    if (!ids.length) return out;
    if (typeof (this.db as any).rpc === 'function') {
      const res = await this.db.rpc('edition_lineup_facts', { p_ids: ids });
      if (res.error) throw dbError(res.error, `editionLineupFacts (apply 0045_canonical_series_brand_weekends.sql): ${res.error.message}`);
      if (Array.isArray(res.data)) {
        for (const id of ids) out[id] = { acts: 0, clashfinder: false };
        for (const r of res.data as Array<{ edition_id: string; act_count: number | string; has_clashfinder: boolean }>) {
          out[r.edition_id] = { acts: Number(r.act_count ?? 0), clashfinder: Boolean(r.has_clashfinder) };
        }
        return out;
      }
    }
    const byEdition = new Map<string, any[]>();
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const rows = await this.paginate<any>(
        (from, to) =>
          this.db.from('performances').select('edition_id, status, sources').in('edition_id', chunk).order('id').range(from, to),
        'editionLineupFacts',
      );
      for (const r of rows) byEdition.set(r.edition_id, [...(byEdition.get(r.edition_id) ?? []), r]);
    }
    for (const id of ids) out[id] = lineupFacts({ performances: byEdition.get(id) ?? [] });
    return out;
  }

  // One query for the edition rows, then the batched loader (getEditions):
  // loading each edition on its own cost one Worker subrequest per row, which
  // hit Workers' 50-subrequest limit on a long list.
  async listEditions(limit: number) {
    const rows = this.check(
      await this.db.from('event_editions').select('id').order('updated_at', { ascending: false }).limit(limit),
      'listEditions',
    );
    const ids = (rows ?? []).map((r: any) => r.id as string);
    const loaded = new Map((await this.getEditions(ids)).map((e) => [e.id, e]));
    return ids.map((id) => loaded.get(id)).filter((e): e is Edition => Boolean(e));
  }

  async listEditionHeaders(
    opts?: number | { limit?: number; startDate?: string; seriesSlug?: string; year?: number; status?: CanonicalEditionStatusFilter },
  ): Promise<EditionHeader[]> {
    const normalized = typeof opts === 'number' ? { limit: opts } : (opts ?? {});
    const limit = Math.max(0, Math.floor(normalized.limit ?? 500));
    const rows = this.check(
      await this.runWithEditionHeaderFallback(
        async (cols) => {
          let query: any = this.db.from('event_editions').select(cols);
          if (normalized.startDate) query = query.eq('start_date', normalized.startDate);
          if (normalized.seriesSlug) query = query.eq('series_slug', normalized.seriesSlug);
          if (normalized.year !== undefined) query = query.eq('year', normalized.year);
          if (normalized.status === 'verified' || normalized.status === 'confirmed') query = query.in('status', ['verified', 'confirmed']);
          else if (normalized.status && normalized.status !== 'all') query = query.eq('status', normalized.status);
          return await query.order('updated_at', { ascending: false }).limit(limit);
        },
      ),
      'listEditionHeaders',
    ) as any[] | null;
    for (const r of rows ?? []) {
      if (typeof r?.series_slug === 'string' && r.series_slug) this.sharedCache.knownSeriesSlugs.add(r.series_slug);
    }
    return (rows ?? []).map((r: any) => toEditionHeader(r));
  }

  async listActSets(): Promise<ActSetRow[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db
          .from('performances')
          .select('edition_id, artist_key, slot_id, name, set, sources')
          .not('set', 'is', null)
          .order('edition_id')
          .order('id')
          .range(from, to),
      'listActSets',
    );
    return rows.map((r) => {
      const quote = Array.isArray(r.sources) ? r.sources[0]?.quotedSpan : undefined;
      return {
        editionId: r.edition_id,
        artistKey: r.artist_key,
        ...(r.slot_id ? { slotId: r.slot_id } : {}),
        name: r.name,
        set: r.set,
        ...(typeof quote === 'string' && quote ? { quote } : {}),
      };
    });
  }

  async listEditionArtistRefs(opts: { editionIds?: string[]; artistKey?: string; verifiedOnly?: boolean } = {}): Promise<EditionArtistRef[]> {
    const out: EditionArtistRef[] = [];
    const mapRow = (r: any): EditionArtistRef => ({
      editionId: r.edition_id,
      artistKey: r.artist_key,
      name: r.name,
      status: r.status,
    });
    if (opts.editionIds) {
      if (!opts.editionIds.length) return out;
      for (let i = 0; i < opts.editionIds.length; i += 100) {
        const chunk = opts.editionIds.slice(i, i + 100);
        for (let from = 0; ; from += 1000) {
          let q: any = this.db
            .from('performances')
            .select(opts.verifiedOnly ? 'edition_id, artist_key, name, status, event_editions!inner(status)' : 'edition_id, artist_key, name, status')
            .in('edition_id', chunk);
          if (opts.artistKey) q = q.eq('artist_key', opts.artistKey);
          if (opts.verifiedOnly) q = q.in('event_editions.status', ['verified', 'confirmed']);
          const page = (this.check(await q.order('edition_id').order('artist_key').range(from, from + 999), 'listEditionArtistRefs') ?? []) as any[];
          for (const r of page) out.push(mapRow(r));
          if (page.length < 1000) break;
        }
      }
      return out;
    }
    for (let from = 0; ; from += 1000) {
      let q: any = this.db
        .from('performances')
        .select(opts.verifiedOnly ? 'edition_id, artist_key, name, status, event_editions!inner(status)' : 'edition_id, artist_key, name, status');
      if (opts.artistKey) q = q.eq('artist_key', opts.artistKey);
      if (opts.verifiedOnly) q = q.in('event_editions.status', ['verified', 'confirmed']);
      const page = (this.check(await q.order('edition_id').order('artist_key').range(from, from + 999), 'listEditionArtistRefs') ?? []) as any[];
      for (const r of page) out.push(mapRow(r));
      if (page.length < 1000) break;
    }
    return out;
  }

  async listLoggedEditionWeekends(): Promise<Array<{ editionId: string; weekend: number | null }>> {
    const out: Array<{ editionId: string; weekend: number | null }> = [];
    for (let from = 0; ; from += 1000) {
      const rows = this.check(
        await this.mine(
          this.own('logged_events')
            .select('edition_id, weekend')
            .is('deleted_at', null)
            .not('edition_id', 'is', null)
            .order('id')
            .range(from, from + 999),
        ),
        'listLoggedEditionWeekends',
      );
      for (const r of (rows ?? []) as Array<{ edition_id: string; weekend: number | null }>) {
        if (r.edition_id) out.push({ editionId: r.edition_id, weekend: r.weekend ?? null });
      }
      if (!rows || rows.length < 1000) break;
    }
    return out;
  }

  async listPerformanceBills(): Promise<Array<{ editionId: string; artistKey: string; stages: string[]; status?: string; slotId?: string }>> {
    const out: Array<{ editionId: string; artistKey: string; stages: string[]; status?: string; slotId?: string }> = [];
    for (let from = 0; ; from += 1000) {
      const rows = this.check(
        await this.db
          .from('performances')
          .select('edition_id, artist_key, stages, status, slot_id')
          .order('edition_id')
          .order('artist_key')
          .range(from, from + 999),
        'listPerformanceBills',
      );
      for (const r of (rows ?? []) as any[]) {
        out.push({
          editionId: r.edition_id,
          artistKey: r.artist_key,
          stages: Array.isArray(r.stages) ? r.stages : [],
          ...(r.status ? { status: r.status } : {}),
          ...(r.slot_id ? { slotId: r.slot_id } : {}),
        });
      }
      if (!rows || rows.length < 1000) break;
    }
    return out;
  }

  // Narrows in the database with ilike on the longest typed word (including series name, brand, aliases,
  // city, subtitle, venue, and venue_aliases), then applies suggestEditionMatches in code so both stores agree.
  async suggestEditions(query: string, opts: SuggestEditionOptions) {
    if (!isEditionSuggestQuery(query)) return [];
    const words = normalizeName(query).split(' ').filter((t) => t && !/^\d{4}$/.test(t));
    if (words.length === 0) return [];
    const longest = words.reduce((a, b) => (b.length > a.length ? b : a));
    const escaped = longest.replace(/[\\%_*]/g, '\\$&').replace(/"/g, '\\"');
    const pattern = `"%${escaped}%"`;

    let matchingSlugs: string[] = [];
    if (typeof (this.db as any).rpc === 'function') {
      const series = await this.deps.listSeries({ query: longest, limit: 60 });
      matchingSlugs = series.map((s) => s.slug);
    } else {
      const sRows = this.check(
        await this.db.from('event_series').select('slug').or(`name.ilike.${pattern},brand.ilike.${pattern}`).limit(60),
        'suggestEditions series',
      );
      matchingSlugs = (sRows ?? []).map((r: any) => r.slug as string);
    }

    const venueAliasMap = new Map<string, string[]>();
    const vaQuery = this.db.from('venue_aliases').select('venue_id, alias_normalized');
    if (typeof (vaQuery as any).ilike === 'function') {
      const vaRes = await (vaQuery as any).ilike('alias_normalized', pattern).limit(30);
      if (!vaRes.error && Array.isArray(vaRes.data)) {
        for (const r of vaRes.data as Array<{ venue_id?: string; alias_normalized?: string }>) {
          if (!r.venue_id || !r.alias_normalized) continue;
          const list = venueAliasMap.get(r.venue_id) ?? [];
          list.push(r.alias_normalized);
          venueAliasMap.set(r.venue_id, list);
        }
      }
    }

    const orParts = [
      `name.ilike.${pattern}`,
      `series_slug.ilike.${pattern}`,
      `city.ilike.${pattern}`,
      `subtitle.ilike.${pattern}`,
      `venue.ilike.${pattern}`,
    ];
    if (matchingSlugs.length > 0) {
      const quoted = matchingSlugs.map((s) => `"${s.replace(/"/g, '\\"')}"`).join(',');
      orParts.push(`series_slug.in.(${quoted})`);
    }
    if (venueAliasMap.size > 0) {
      const quotedVenues = [...venueAliasMap.keys()].map((v) => `"${v.replace(/"/g, '\\"')}"`).join(',');
      orParts.push(`venue_id.in.(${quotedVenues})`);
    }

    const rows = this.check(
      await this.runWithEditionHeaderFallback(
        async (cols) =>
          await this.db
            .from('event_editions')
            .select(cols)
            .in('status', ['confirmed', 'verified'])
            .or(orParts.join(','))
            // Bound the editions loaded per keystroke; newest first so recent editions are kept.
            .order('start_date', { ascending: false, nullsFirst: false })
            .limit(60),
      ),
      'suggestEditions',
    );
    const candidates = (rows ?? []).map((r: any) => {
      const header = toEditionHeader(r);
      const venueAliases = header.venueId ? venueAliasMap.get(header.venueId) : undefined;
      return venueAliases?.length ? { ...header, venueAliases } : header;
    });
    const suggestions = suggestEditionMatches(candidates, query, opts);
    if (!suggestions.length) return [];
    const matchedIds = suggestions.map((s) => s.id);
    const facts = await this.editionLineupFacts(matchedIds);
    for (const s of suggestions) s.actCount = facts[s.id]?.acts ?? 0;
    return suggestions;
  }

  async listCanonicalEditionsPage(options: CanonicalEditionPageOptions) {
    const queryText = (options.query ?? '').trim();
    const limit = Math.max(0, Math.min(200, Math.floor(options.limit)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const sort = options.sort ?? 'recent';
    const result = await this.runWithEditionHeaderFallback(
      async (cols) => {
        let query = this.db.from('event_editions').select(cols, { count: 'exact' });
        if (options.status === 'verified' || options.status === 'confirmed') query = query.in('status', ['verified', 'confirmed']);
        else if (options.status && options.status !== 'all') query = query.eq('status', options.status);
        if (queryText) {
          const escaped = queryText.replace(/[\\%_*]/g, '\\$&').replace(/"/g, '\\"');
          const pattern = `"%${escaped}%"`;
          query = query.or(`name.ilike.${pattern},series_slug.ilike.${pattern},venue.ilike.${pattern}`);
        }
        const ordered =
          sort === 'az'
            ? query.order('name', { ascending: true }).order('year', { ascending: false }).order('id', { ascending: true })
            : sort === 'za'
              ? query.order('name', { ascending: false }).order('year', { ascending: false }).order('id', { ascending: true })
              : query.order('year', { ascending: false }).order('name', { ascending: true }).order('id', { ascending: true });
        return limit === 0 ? await ordered.limit(0) : await ordered.range(offset, offset + limit - 1);
      },
    );
    const rows = this.check(result, 'listCanonicalEditionsPage') ?? [];
    if (result.count === null) throw new Error('Supabase listCanonicalEditionsPage did not return an exact count.');
    if (!rows.length) {
      return { editions: [], total: result.count, hasMore: result.count > offset };
    }
    const ids = rows.map((row: any) => row.id as string);
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
    const perfsByEdition = new Map<string, any[]>();
    await Promise.all(
      chunks.map(async (chunk) => {
        for (let from = 0; ; from += 1000) {
          const page = this.check(
            await this.db
              .from('performances')
              .select('edition_id, artist_key, name, days, stages, status, billing, confidence')
              .in('edition_id', chunk)
              .order('edition_id')
              .order('artist_key')
              .range(from, from + 999),
            'listCanonicalEditionsPage performances',
          );
          for (const p of page ?? []) {
            const list = perfsByEdition.get(p.edition_id);
            if (list) list.push(p);
            else perfsByEdition.set(p.edition_id, [p]);
          }
          if ((page ?? []).length < 1000) break;
        }
      }),
    );
    return {
      editions: rows.map((r: any) => toEdition(r, perfsByEdition.get(r.id) ?? [])),
      total: result.count,
      hasMore: result.count > offset + rows.length,
    };
  }

  async stampUnsetWeekend(editionId: string, weekend: number): Promise<number> {
    const { data, error } = await this.db.rpc('stamp_unset_event_weekend', {
      p_edition_id: editionId,
      p_weekend: weekend,
    });
    if (error) throw dbError(error, `stampUnsetWeekend (apply 0045_canonical_series_brand_weekends.sql): ${error.message}`);
    return Number(data ?? 0);
  }

  async listEditionsByVenueIds(venueIds: string[]) {
    const unique = [...new Set(venueIds.filter(Boolean))];
    if (!unique.length) return [];
    const rows = this.check(
      await this.db
        .from('event_editions')
        .select('id, name, year, start_date, venue, venue_id, status, cancelled')
        .in('venue_id', unique)
        .order('start_date', { ascending: false, nullsFirst: false })
        .limit(500),
      'listEditionsByVenueIds',
    ) as any[] | null;
    return (rows ?? []).map((r) => ({
      id: r.id as string,
      name: r.name as string,
      year: r.year as number,
      ...(r.start_date ? { startDate: r.start_date as string } : {}),
      ...(r.venue ? { venue: r.venue as string } : {}),
      venueId: r.venue_id as string,
      ...(r.status ? { status: r.status as EditionHeader['status'] } : {}),
      ...(r.cancelled ? { cancelled: true } : {}),
    }));
  }

  async listEditionsByPlace(place: { city: string; region?: string; country?: string }) {
    const city = place.city.trim();
    const wantCity = normalizeName(city);
    if (!wantCity) return [];
    const wantRegion = place.region?.trim() ? (regionCode(place.region) ?? normalizeName(place.region)) : undefined;
    const wantCountry = place.country?.trim() || undefined;
    const rows = this.check(
      await this.db
        .from('event_editions')
        .select('id, name, year, start_date, venue, city, region, country, status, cancelled')
        .ilike('city', `${city.replace(/[%_]/g, '\\$&')}%`)
        .order('start_date', { ascending: false, nullsFirst: false })
        .limit(500),
      'listEditionsByPlace',
    ) as any[] | null;
    return (rows ?? [])
      .filter((r) => {
        const rowCity = normalizeName(String(r.city ?? '').split(',')[0] ?? '');
        if (rowCity !== wantCity) return false;
        if (wantRegion && r.region) {
          const rowRegion = regionCode(String(r.region)) ?? normalizeName(String(r.region));
          if (rowRegion !== wantRegion) return false;
        }
        if (wantCountry && r.country && !sameCountry(String(r.country), wantCountry)) return false;
        return true;
      })
      .map((r) => ({
        id: r.id as string,
        name: r.name as string,
        year: r.year as number,
        ...(r.start_date ? { startDate: r.start_date as string } : {}),
        ...(r.venue ? { venue: r.venue as string } : {}),
        ...(r.status ? { status: r.status as EditionHeader['status'] } : {}),
        ...(r.cancelled ? { cancelled: true } : {}),
      }));
  }

  async listEditionsByArtistKey(artistKey: string) {
    const key = normalizeName(artistKey);
    if (!key) return [];
    const perfRows = this.check(
      await this.db
        .from('performances')
        .select('edition_id')
        .eq('artist_key', key)
        .neq('status', 'cancelled')
        .limit(1000),
      'listEditionsByArtistKey performances',
    ) as Array<{ edition_id: string }> | null;
    const ids = [...new Set((perfRows ?? []).map((r) => r.edition_id).filter(Boolean))];
    if (!ids.length) return [];
    const out: Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; status?: EditionHeader['status']; cancelled?: boolean }> = [];
    for (let i = 0; i < ids.length; i += 200) {
      const rows = this.check(
        await this.db
          .from('event_editions')
          .select('id, name, year, start_date, venue, status, cancelled')
          .in('id', ids.slice(i, i + 200)),
        'listEditionsByArtistKey editions',
      ) as any[] | null;
      for (const r of rows ?? []) {
        out.push({
          id: r.id as string,
          name: r.name as string,
          year: r.year as number,
          ...(r.start_date ? { startDate: r.start_date as string } : {}),
          ...(r.venue ? { venue: r.venue as string } : {}),
          ...(r.status ? { status: r.status as EditionHeader['status'] } : {}),
          ...(r.cancelled ? { cancelled: true } : {}),
        });
      }
    }
    return out.sort((a, b) => (b.startDate ?? `${b.year}`).localeCompare(a.startDate ?? `${a.year}`));
  }

  async listEditionsBySeriesSlugs(slugs: string[]) {
    const unique = [...new Set(slugs.filter(Boolean))];
    if (!unique.length) return [];
    const rows = this.check(
      await this.db
        .from('event_editions')
        .select('id, name, year, start_date, end_date, venue, city, region, country, status, cancelled')
        .in('series_slug', unique)
        .order('start_date', { ascending: false, nullsFirst: false })
        .limit(500),
      'listEditionsBySeriesSlugs',
    ) as any[] | null;
    return (rows ?? []).map((r) => ({
      id: r.id as string,
      name: r.name as string,
      year: r.year as number,
      ...(r.start_date ? { startDate: r.start_date as string } : {}),
      ...(r.end_date ? { endDate: r.end_date as string } : {}),
      ...(r.venue ? { venue: r.venue as string } : {}),
      ...(r.city ? { city: r.city as string } : {}),
      ...(r.region ? { region: r.region as string } : {}),
      ...(r.country ? { country: r.country as string } : {}),
      ...(r.status ? { status: r.status as EditionHeader['status'] } : {}),
      ...(r.cancelled ? { cancelled: true } : {}),
    }));
  }

  async findEditionByExternalId(source: string, externalId: string): Promise<Edition | null> {
    const hit = this.check(await this.db.from('edition_external_ids').select('edition_id').eq('source', source).eq('external_id', externalId).maybeSingle(), 'findEditionByExternalId (apply 0041_shared_occurrences.sql)') as any;
    return hit ? this.getEdition(hit.edition_id) : null;
  }

  async addEditionExternalId(editionId: string, source: string, externalId: string): Promise<'added' | 'exists'> {
    const held = this.check(await this.db.from('edition_external_ids').select('edition_id').eq('source', source).eq('external_id', externalId).maybeSingle(), 'addEditionExternalId (apply 0041_shared_occurrences.sql)') as any;
    if (held) {
      if (held.edition_id !== editionId) throw new ExternalIdConflictError(source, externalId, held.edition_id);
      return 'exists';
    }
    this.check(await this.db.from('edition_external_ids').insert({ edition_id: editionId, source, external_id: externalId }), 'addEditionExternalId');
    return 'added';
  }

  async recordEditionChange(c: { editionId: string; actor: string; reason?: string; before?: Record<string, unknown>; after?: Record<string, unknown> }): Promise<EditionChange> {
    assertNoPersonalFields(c.before);
    assertNoPersonalFields(c.after);
    const row: EditionChange = { id: crypto.randomUUID(), editionId: c.editionId, at: new Date().toISOString(), actor: c.actor || 'system', reason: c.reason, before: c.before, after: c.after };
    this.check(
      await this.db.from('edition_changes').insert({
        id: row.id, edition_id: row.editionId, at: row.at, actor: row.actor, reason: row.reason ?? null, before: row.before ?? null, after: row.after ?? null,
      }),
      'recordEditionChange (apply 0041_shared_occurrences.sql)',
    );
    return row;
  }

  async listEditionChanges(editionId: string): Promise<EditionChange[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db.from('edition_changes').select('*').eq('edition_id', editionId).order('at', { ascending: false }).order('id').range(from, to),
      'listEditionChanges (apply 0041_shared_occurrences.sql)',
    );
    return rows.map((r) => ({
      id: r.id, editionId: r.edition_id, at: r.at, actor: r.actor,
      reason: r.reason ?? undefined, before: r.before ?? undefined, after: r.after ?? undefined, undoneAt: r.undone_at ?? undefined,
    }));
  }

  async markChangeUndone(changeId: string): Promise<boolean> {
    const rows = this.check(
      await this.db.from('edition_changes').update({ undone_at: new Date().toISOString() }).eq('id', changeId).is('undone_at', null).select('id'),
      'markChangeUndone (apply 0041_shared_occurrences.sql)',
    ) as any[] | null;
    return (rows ?? []).length > 0;
  }

  async addEditionInference(i: NewEditionInference): Promise<EditionInference> {
    if (!i.reason || !i.reason.trim()) throw new Error('An inference needs a reason.');
    assertNoPersonalFields(i.value);
    assertNoPersonalFields(i.inputs);
    const row: EditionInference = { ...i, id: crypto.randomUUID(), status: 'active', createdAt: new Date().toISOString() };
    this.check(
      await this.db.from('edition_inferences').insert({
        id: row.id, edition_id: row.editionId, field: row.field, subject: row.subject ?? null, value: row.value ?? null, reason: row.reason, rule: row.rule,
        inputs: row.inputs, parents: row.parents, status: 'active', actor: row.actor, created_at: row.createdAt,
      }),
      'addEditionInference (apply 0055_edition_inferences.sql)',
    );
    return row;
  }

  async listEditionInferences(editionId: string): Promise<EditionInference[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db.from('edition_inferences').select('*').eq('edition_id', editionId).order('created_at', { ascending: false }).order('id').range(from, to),
      'listEditionInferences (apply 0055_edition_inferences.sql)',
    );
    return rows.map(mapEditionInference);
  }

  async listInferenceChildren(id: string): Promise<EditionInference[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db.from('edition_inferences').select('*').contains('parents', [id]).order('created_at', { ascending: false }).order('id').range(from, to),
      'listInferenceChildren (apply 0055_edition_inferences.sql)',
    );
    return rows.map(mapEditionInference);
  }

  async resolveEditionInference(id: string, r: { status: Exclude<InferenceStatus, 'active'>; by: string; reason: string }): Promise<EditionInference | null> {
    const rows = this.check(
      await this.db.from('edition_inferences').update({ status: r.status, resolved_at: new Date().toISOString(), resolved_by: r.by, resolved_reason: r.reason })
        .eq('id', id).eq('status', 'active').select('*'),
      'resolveEditionInference (apply 0055_edition_inferences.sql)',
    ) as any[] | null;
    return rows && rows.length ? mapEditionInference(rows[0]) : null;
  }

  async getEditionInference(id: string): Promise<EditionInference | null> {
    const rows = this.check(await this.db.from('edition_inferences').select('*').eq('id', id).limit(1), 'getEditionInference (apply 0055_edition_inferences.sql)') as any[] | null;
    return rows && rows.length ? mapEditionInference(rows[0]) : null;
  }

  async reactivateEditionInference(id: string, r: { by: string; reason: string }): Promise<EditionInference | null> {
    // The unique index refuses a second active row for the same slot; that error is raised to the caller.
    const rows = this.check(
      await this.db.from('edition_inferences').update({ status: 'active', resolved_at: null, resolved_by: null, resolved_reason: null })
        .eq('id', id).eq('status', 'confirmed').select('*'),
      `reactivateEditionInference (apply 0055_edition_inferences.sql) ${r.reason}`,
    ) as any[] | null;
    return rows && rows.length ? mapEditionInference(rows[0]) : null;
  }

  async listActiveInferences(): Promise<EditionInference[]> {
    const rows = this.check(
      await this.db.from('edition_inferences').select('*').eq('status', 'active').order('created_at', { ascending: false }).limit(200),
      'listActiveInferences (apply 0055_edition_inferences.sql)',
    ) as any[] | null;
    return (rows ?? []).map(mapEditionInference);
  }

  async addInferenceVote(inferenceId: string, memberId: string): Promise<InferenceVote> {
    const row = { id: crypto.randomUUID(), inference_id: inferenceId, member_id: memberId, created_at: new Date().toISOString() };
    // Upsert on the unique pair: a repeat tap changes nothing and returns the first vote.
    const rows = this.check(
      await this.db.from('inference_votes').upsert(row, { onConflict: 'inference_id,member_id', ignoreDuplicates: true }).select('*'),
      'addInferenceVote (apply 0057_inference_votes.sql)',
    ) as any[] | null;
    if (rows && rows.length) return mapInferenceVote(rows[0]);
    const existing = this.check(
      await this.db.from('inference_votes').select('*').eq('inference_id', inferenceId).eq('member_id', memberId).limit(1),
      'addInferenceVote (apply 0057_inference_votes.sql)',
    ) as any[] | null;
    return mapInferenceVote(existing![0]);
  }

  async listInferenceVotesFor(inferenceIds: string[]): Promise<InferenceVote[]> {
    const ids = [...new Set(inferenceIds)];
    const out: InferenceVote[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const rows = await this.paginate<any>(
        (from, to) =>
          this.db.from('inference_votes').select('*').in('inference_id', chunk).order('created_at', { ascending: true }).order('id').range(from, to),
        'listInferenceVotesFor (apply 0057_inference_votes.sql)',
      );
      out.push(...rows.map(mapInferenceVote));
    }
    return out;
  }

  async listInferenceVotes(inferenceId: string): Promise<InferenceVote[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db.from('inference_votes').select('*').eq('inference_id', inferenceId).order('created_at', { ascending: true }).order('id').range(from, to),
      'listInferenceVotes (apply 0057_inference_votes.sql)',
    );
    return rows.map(mapInferenceVote);
  }

  async editionInUse(id: string): Promise<boolean> {
    return (
      (await this.anyRow('logged_events', 'edition_id', id, 'editionInUse events')) ||
      (await this.anyRow('tour_edition_links', 'edition_id', id, 'editionInUse tour links'))
    );
  }

  // Acts and inferences go with it (on delete cascade). A table that refuses the delete leaves it in place.
  async deleteEdition(id: string): Promise<void> {
    this.check(await this.db.from('event_editions').delete().eq('id', id), 'deleteEdition');
  }

  // One atomic call (0042_merge_editions.sql). Param names are the SQL's own: keep_id, drop_id, p_actor, p_reason.
  async mergeEditions(keepId: string, dropId: string, actor: string, reason?: string): Promise<MergeSummary> {
    const { data, error } = await this.db.rpc('merge_editions', { keep_id: keepId, drop_id: dropId, p_actor: actor, p_reason: reason ?? null });
    if (error) throw dbError(error, `Merge failed, nothing was changed: ${error.message}${mergeMigrationHint(error.message)}`);
    return (data ?? {}) as MergeSummary;
  }
}

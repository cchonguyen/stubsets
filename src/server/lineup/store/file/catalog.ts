import type {
  ArtistIdentity,
  ArtistPortrait,
  CanonicalVenue,
  Edition,
  EditionArtistRef,
  EditionChange,
  EditionHeader,
  EditionInference,
  EditionPerformance,
  InferenceStatus,
  InferenceVote,
  NewEditionInference,
  PortraitHealthCounts,
  SeriesKind,
  SeriesRecord,
  SeriesSummary,
  VenueFormatInfo,
} from '../../types';
import type {
  ActSetRow,
  CanonicalEditionPageOptions,
  CanonicalEditionStatusFilter,
  MergeSummary,
  SuggestEditionOptions,
  TaxonomyArtistKeySnapshot,
  TourStopSibling,
} from '../types';
import {
  ArtistIdTakenError,
  artistNeedsPortrait,
  assertNoPersonalFields,
  canonicalEditionPage,
  computePortraitHealthCounts,
  editionMatchesStatusFilter,
  EditionOccurrenceConflictError,
  ExternalIdConflictError,
  isVerifiedStatus,
  portraitNeedsLarge,
  suggestEditionMatches,
  venueIdFor,
} from '../types';
import { type LineupFacts, lineupFacts } from '../../../events/scale';
import { normalizeCountryDisplay, regionCode, sameCountry } from '../../../events/regions';
import type { ArtistEditionRow } from '../../../entities/types';
import type { SeriesArtistRow } from '../../../tours/types';
import { normalizeName } from '../../normalizeName';
import { cleanSeriesName } from '../../seriesResolve';
import { clone, FileRepoBase, type FileState, has, lookup } from './shared';

export class FileCatalogRepo extends FileRepoBase {
  // Series ----------------------------------------------------------------

  async getSeries(slug: string) {
    const s = (await this.load()).series[slug];
    return s ? this.normalizeSeriesRecord(s) : null;
  }

  async findSeriesByNameOrAlias(phrases: string[]): Promise<SeriesRecord[]> {
    const want = new Set(phrases.map((p) => normalizeName(cleanSeriesName(p))).filter(Boolean));
    if (!want.size) return [];
    const state = await this.load();
    return Object.values(state.series)
      .filter((s) => [s.name, ...(s.aliases ?? [])].some((n) => want.has(normalizeName(cleanSeriesName(n)))))
      .map((s) => this.normalizeSeriesRecord(s));
  }

  async upsertSeries(series: SeriesRecord) {
    (await this.load()).series[series.slug] = this.normalizeSeriesRecord(series);
    await this.save();
  }

  async listSeriesByArtistKey(artistKey: string): Promise<SeriesRecord[]> {
    const key = normalizeName(artistKey);
    if (!key) return [];
    const state = await this.load();
    return Object.values(state.series)
      .filter((s) => (s.artistKeys ?? []).includes(key))
      .map((s) => this.normalizeSeriesRecord(s));
  }

  async replaceTaxonomyArtistKey(fromKey: string, toKey: string): Promise<TaxonomyArtistKeySnapshot> {
    const empty: TaxonomyArtistKeySnapshot = { series: [], brands: [], editions: [] };
    const from = normalizeName(fromKey);
    const to = normalizeName(toKey);
    if (!from || !to || from === to) return empty;
    const state = await this.load();
    const snapshot: TaxonomyArtistKeySnapshot = { series: [], brands: [], editions: [] };
    let changed = false;
    for (const s of Object.values(state.series)) {
      if (!s.artistKeys?.includes(from)) continue;
      snapshot.series.push({ slug: s.slug, artistKeys: [...s.artistKeys] });
      s.artistKeys = [...new Set(s.artistKeys.map((k) => (k === from ? to : k)))];
      changed = true;
    }
    for (const ed of Object.values(state.editions)) {
      if (!ed.artistKeys?.includes(from)) continue;
      snapshot.editions.push({ id: ed.id, artistKeys: [...ed.artistKeys] });
      ed.artistKeys = [...new Set(ed.artistKeys.map((k) => (k === from ? to : k)))];
      changed = true;
    }
    if (changed) await this.save();
    return snapshot;
  }

  async restoreTaxonomyArtistKeys(snapshot: TaxonomyArtistKeySnapshot): Promise<void> {
    const state = await this.load();
    let changed = false;
    for (const s of snapshot.series) {
      const target = state.series[s.slug];
      if (!target) continue;
      target.artistKeys = s.artistKeys.length ? [...s.artistKeys] : undefined;
      changed = true;
    }
    for (const e of snapshot.editions) {
      const target = state.editions[e.id];
      if (!target) continue;
      target.artistKeys = e.artistKeys.length ? [...e.artistKeys] : undefined;
      changed = true;
    }
    if (changed) await this.save();
  }

  async listSeries(opts: { query?: string; brand?: string; limit?: number } = {}): Promise<SeriesSummary[]> {
    const state = await this.load();
    const counts = new Map<string, number>();
    for (const ed of Object.values(state.editions)) {
      if (ed.seriesSlug) counts.set(ed.seriesSlug, (counts.get(ed.seriesSlug) ?? 0) + 1);
    }
    const q = (opts.query ?? '').trim().toLowerCase();
    const b = (opts.brand ?? '').trim().toLowerCase();
    const limit = Math.max(1, Math.min(5000, Math.floor(opts.limit ?? 100)));
    return clone(
      Object.values(state.series)
        .map((s) => this.normalizeSeriesRecord(s))
        .filter((s) => {
          if (b && (s.brand ?? '').trim().toLowerCase() !== b) return false;
          if (!q) return true;
          return [s.slug, s.name, s.brand ?? '', ...(s.aliases ?? [])].some((v) => v.toLowerCase().includes(q));
        })
        .sort((a, z) => (a.brand ?? a.name).localeCompare(z.brand ?? z.name) || a.name.localeCompare(z.name))
        .slice(0, limit)
        .map((s) => ({ ...s, editionCount: counts.get(s.slug) ?? 0 })),
    );
  }

  async listFestivalSeries(): Promise<SeriesRecord[]> {
    const state = await this.load();
    return clone(Object.values(state.series).map((s) => this.normalizeSeriesRecord(s)).filter((s) => s.kind !== 'tour'));
  }

  async mergeSeries(keepSlug: string, dropSlug: string): Promise<MergeSummary> {
    if (!keepSlug?.trim() || !dropSlug?.trim()) throw new Error('merge_canonical_series: both slugs are required');
    if (keepSlug === dropSlug) throw new Error('merge_canonical_series: keep and drop slugs are the same');
    const state = await this.load();
    const keepRaw = state.series[keepSlug];
    const dropRaw = state.series[dropSlug];
    if (!keepRaw) throw new Error(`merge_canonical_series: series ${keepSlug} not found`);
    if (!dropRaw) throw new Error(`merge_canonical_series: series ${dropSlug} not found`);
    const keep = this.normalizeSeriesRecord(keepRaw);
    const drop = this.normalizeSeriesRecord(dropRaw);

    const seen = new Set<string>();
    const aliases: string[] = [];
    const rawAliases = [
      ...(keep.aliases ?? []),
      ...(drop.aliases ?? []),
      ...(drop.name.trim().toLowerCase() !== keep.name.trim().toLowerCase() ? [drop.name] : []),
    ];
    for (const raw of rawAliases) {
      const val = raw.trim();
      if (!val) continue;
      const key = val.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      aliases.push(val);
    }

    const kind: SeriesKind | undefined = keepRaw.kind === 'tour' || keepRaw.kind === 'festival' ? keepRaw.kind : drop.kind;
    const isTour = kind === 'tour';
    const brandId = keep.brandId ?? drop.brandId;
    const brand = keep.brand?.trim() ? keep.brand : drop.brand?.trim() ? drop.brand : undefined;
    const qualifier = keep.qualifier?.trim() ? keep.qualifier : drop.qualifier?.trim() ? drop.qualifier : undefined;
    const artistKeys = [...new Set([...(keep.artistKeys ?? []), ...(drop.artistKeys ?? [])].filter(Boolean))];
    const city = isTour ? undefined : (keep.city?.trim() ? keep.city : drop.city?.trim() ? drop.city : undefined);
    const region = isTour ? undefined : (keep.region?.trim() ? keep.region : drop.region?.trim() ? drop.region : undefined);
    const country = isTour ? undefined : (keep.country?.trim() ? keep.country : drop.country?.trim() ? drop.country : undefined);
    const lineupUrl = keep.lineupUrl?.trim() ? keep.lineupUrl : drop.lineupUrl?.trim() ? drop.lineupUrl : undefined;
    const sourcePriority = keep.sourcePriority?.length ? keep.sourcePriority : drop.sourcePriority;
    const clashfinderSlugs = { ...(drop.clashfinderSlugs ?? {}), ...(keep.clashfinderSlugs ?? {}) };

    state.series[keepSlug] = {
      slug: keep.slug,
      name: keep.name,
      ...(kind ? { kind } : {}),
      ...(brandId !== undefined ? { brandId } : {}),
      ...(brand !== undefined ? { brand } : {}),
      ...(qualifier !== undefined ? { qualifier } : {}),
      ...(artistKeys.length ? { artistKeys } : {}),
      ...(city !== undefined ? { city } : {}),
      ...(region !== undefined ? { region } : {}),
      ...(country !== undefined ? { country } : {}),
      aliases,
      ...(lineupUrl !== undefined ? { lineupUrl } : {}),
      ...(sourcePriority?.length ? { sourcePriority } : {}),
      clashfinderSlugs,
    };

    let editionsMoved = 0;
    for (const ed of Object.values(state.editions)) {
      if (ed.seriesSlug === dropSlug) {
        ed.seriesSlug = keepSlug;
        editionsMoved++;
      }
    }
    for (const ev of Object.values(state.events)) {
      if (ev.seriesSlug === dropSlug) ev.seriesSlug = keepSlug;
    }
    if (state.tourLinks) {
      const keepEditions = new Set(state.tourLinks.filter((l) => l.series_slug === keepSlug && l.edition_id).map((l) => l.edition_id!));
      const keepPlaceholders = new Set(state.tourLinks.filter((l) => l.series_slug === keepSlug && l.placeholder_key).map((l) => l.placeholder_key!));
      state.tourLinks = state.tourLinks.filter(
        (l) =>
          !(
            l.series_slug === dropSlug &&
            ((l.edition_id && keepEditions.has(l.edition_id)) || (l.placeholder_key && keepPlaceholders.has(l.placeholder_key)))
          ),
      );
      for (const l of state.tourLinks) if (l.series_slug === dropSlug) l.series_slug = keepSlug;
    }
    if (state.seriesArtists) {
      const seenArtists = new Set(
        state.seriesArtists.filter((a) => a.series_slug === keepSlug).map((a) => `${a.artist_key}|${a.leg_name}`),
      );
      const nextArtists: typeof state.seriesArtists = [];
      for (const a of state.seriesArtists) {
        if (a.series_slug !== dropSlug) {
          nextArtists.push(a);
          continue;
        }
        const k = `${a.artist_key}|${a.leg_name}`;
        if (!seenArtists.has(k)) {
          seenArtists.add(k);
          nextArtists.push({ ...a, series_slug: keepSlug });
        }
      }
      state.seriesArtists = nextArtists;
    }
    delete state.series[dropSlug];
    await this.save();
    return { keep_slug: keepSlug, drop_slug: dropSlug, editions_moved: editionsMoved, aliases_count: aliases.length };
  }

  async listSeriesArtists(seriesSlug: string): Promise<SeriesArtistRow[]> {
    const state = await this.load();
    return clone((state.seriesArtists ?? []).filter((a) => a.series_slug === seriesSlug));
  }

  async listTourStopSiblings(seriesSlugs: string[]): Promise<Map<string, TourStopSibling[]>> {
    const state = await this.load();
    const want = new Set(seriesSlugs.filter(Boolean));
    const out = new Map<string, TourStopSibling[]>();
    if (!want.size) return out;
    for (const e of Object.values(state.editions)) {
      if (!e.seriesSlug || !want.has(e.seriesSlug) || e.status === 'draft') continue;
      const list = out.get(e.seriesSlug) ?? [];
      list.push({
        id: e.id,
        seriesSlug: e.seriesSlug,
        ...(e.startDate ? { startDate: e.startDate } : {}),
        ...(e.city ? { city: e.city } : {}),
        ...(e.venue ? { venue: e.venue } : {}),
        ...(e.format ? { format: e.format } : {}),
        ...(e.cancelled ? { cancelled: true } : {}),
      });
      out.set(e.seriesSlug, list);
    }
    return out;
  }

  async seriesInUse(slug: string): Promise<boolean> {
    const state = await this.load();
    return (
      Object.values(state.editions).some((e) => e.seriesSlug === slug) ||
      Object.values(state.events).some((e) => (e as { seriesSlug?: string }).seriesSlug === slug) ||
      (state.tourLinks ?? []).some((l) => l.series_slug === slug) ||
      (state.seriesArtists ?? []).some((a) => a.series_slug === slug)
    );
  }

  async deleteSeries(slug: string): Promise<void> {
    const state = await this.load();
    delete state.series[slug];
    await this.save();
  }

  // Editions, performances, changes & inferences --------------------------

  async getEditionByKey(key: string) {
    const state = await this.load();
    const ed = Object.values(state.editions).find((e) => e.key === key);
    return ed ? this.enrichEdition(state, ed) : null;
  }

  async getEdition(id: string) {
    const state = await this.load();
    const ed = state.editions[id];
    return ed ? this.enrichEdition(state, ed) : null;
  }

  async getEditions(ids: string[]) {
    const state = await this.load();
    return ids.map((id) => state.editions[id]).filter((e): e is Edition => Boolean(e)).map((e) => this.enrichEdition(state, e));
  }

  async getEditionHeaders(ids: string[]): Promise<EditionHeader[]> {
    const state = await this.load();
    return ids.map((id) => state.editions[id]).filter((e): e is Edition => Boolean(e)).map((e) => this.toEditionHeader(state, e));
  }

  async findEditionByOccurrence(startDate: string, venueId: string, subjectKey: string): Promise<Edition | null> {
    const state = await this.load();
    const ed = Object.values(state.editions).find(
      (e) => e.startDate === startDate && e.venueId === venueId && e.subjectKey === subjectKey,
    );
    return ed ? this.enrichEdition(state, ed) : null;
  }

  async upsertEdition(edition: Edition) {
    const state = await this.load();
    if (edition.startDate && edition.venueId && edition.subjectKey) {
      const clash = Object.values(state.editions).find(
        (e) =>
          e.id !== edition.id &&
          e.startDate === edition.startDate &&
          e.venueId === edition.venueId &&
          e.subjectKey === edition.subjectKey,
      );
      if (clash) {
        throw new EditionOccurrenceConflictError(
          edition.id,
          edition.startDate,
          edition.venueId,
          edition.subjectKey,
          { id: clash.id, key: clash.key, name: clash.name },
        );
      }
    }
    // Same rule as the Supabase store: undefined keeps the stored weather, null clears it.
    const weather = edition.weather === undefined ? state.editions[edition.id]?.weather : edition.weather ?? undefined;
    const prev = state.editions[edition.id];
    const keep = <K extends 'format' | 'formatReason' | 'houseRules' | 'cancelled'>(k: K) => (edition[k] === undefined ? prev?.[k] : edition[k] ?? undefined);
    const rawArtistKeys =
      edition.artistKeys === undefined
        ? prev?.artistKeys
        : Array.isArray(edition.artistKeys)
          ? [...new Set(edition.artistKeys.map((k) => normalizeName(k)).filter(Boolean))]
          : undefined;
    const artistKeys = rawArtistKeys && rawArtistKeys.length ? rawArtistKeys : undefined;
    const hasLineup = edition.performances.length > 0 ? true : edition.hasLineup;
    state.editions[edition.id] = clone({
      ...edition,
      ...(hasLineup !== undefined ? { hasLineup } : {}),
      weather,
      format: keep('format'),
      formatReason: keep('formatReason'),
      houseRules: keep('houseRules'),
      cancelled: keep('cancelled') || undefined,
      artistKeys,
    });
    await this.save();
  }

  async editionLineupFacts(ids: string[]) {
    const editions = (await this.load()).editions;
    const out: Record<string, LineupFacts> = {};
    for (const id of ids) out[id] = lineupFacts(editions[id] ?? { performances: [] });
    return out;
  }

  async listEditions(limit: number) {
    const state = await this.load();
    const eds = Object.values(state.editions);
    return eds.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit).map((e) => this.enrichEdition(state, e));
  }

  async listEditionHeaders(
    opts?: number | { limit?: number; startDate?: string; seriesSlug?: string; year?: number; status?: CanonicalEditionStatusFilter },
  ): Promise<EditionHeader[]> {
    const state = await this.load();
    const normalized = typeof opts === 'number' ? { limit: opts } : (opts ?? {});
    const limit = Math.max(0, Math.floor(normalized.limit ?? 500));
    return Object.values(state.editions)
      .filter((e) => !normalized.startDate || e.startDate === normalized.startDate)
      .filter((e) => !normalized.seriesSlug || e.seriesSlug === normalized.seriesSlug)
      .filter((e) => normalized.year === undefined || e.year === normalized.year)
      .filter((e) => !normalized.status || editionMatchesStatusFilter(e.status, normalized.status))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
      .map((e) => this.toEditionHeader(state, e));
  }

  async listEditionArtistRefs(opts: { editionIds?: string[]; artistKey?: string; verifiedOnly?: boolean } = {}): Promise<EditionArtistRef[]> {
    const state = await this.load();
    const idSet = opts.editionIds ? new Set(opts.editionIds) : null;
    if (idSet && idSet.size === 0) return [];
    const out: EditionArtistRef[] = [];
    for (const e of Object.values(state.editions)) {
      if (idSet && !idSet.has(e.id)) continue;
      if (opts.verifiedOnly && !isVerifiedStatus(e.status)) continue;
      for (const p of e.performances) {
        if (opts.artistKey && p.artistKey !== opts.artistKey) continue;
        out.push({ editionId: e.id, artistKey: p.artistKey, name: p.name, status: p.status });
      }
    }
    return out;
  }

  async listActSets(): Promise<ActSetRow[]> {
    const state = await this.load();
    const out: ActSetRow[] = [];
    for (const e of Object.values(state.editions)) {
      for (const p of e.performances) {
        if (!p.set) continue;
        out.push({ editionId: e.id, artistKey: p.artistKey, ...(p.slotId ? { slotId: p.slotId } : {}), name: p.name, set: p.set, ...(p.sources?.[0]?.quotedSpan ? { quote: p.sources[0].quotedSpan } : {}) });
      }
    }
    return out;
  }

  async suggestEditions(query: string, opts: SuggestEditionOptions) {
    const state = await this.load();
    const aliasesByVenue = new Map<string, string[]>();
    for (const a of state.venueAliases ?? []) {
      const list = aliasesByVenue.get(a.venueId) ?? [];
      list.push(a.aliasNormalized);
      aliasesByVenue.set(a.venueId, list);
    }
    const enriched = Object.values(state.editions).map((e) => {
      const full = this.enrichEdition(state, e);
      const venueAliases = full.venueId ? aliasesByVenue.get(full.venueId) : undefined;
      return venueAliases?.length ? { ...full, venueAliases } : full;
    });
    return suggestEditionMatches(enriched, query, opts);
  }

  async listCanonicalEditionsPage(options: CanonicalEditionPageOptions) {
    const state = await this.load();
    const eds = Object.values(state.editions).map((e) => this.enrichEdition(state, e));
    return clone(canonicalEditionPage(eds, options));
  }

  async stampUnsetWeekend(editionId: string, weekend: number): Promise<number> {
    if (!editionId?.trim()) throw new Error('stamp_unset_event_weekend: edition_id is required');
    if (!Number.isInteger(weekend) || weekend < 1 || weekend > 9) {
      throw new Error('stamp_unset_event_weekend: weekend must be between 1 and 9');
    }
    const state = await this.load();
    let updated = 0;
    for (const ev of Object.values(state.events)) {
      if (!ev.deletedAt && ev.editionId === editionId && ev.weekend == null) {
        ev.weekend = weekend;
        updated++;
      }
    }
    if (updated > 0) await this.save();
    return updated;
  }

  async listEditionsByVenueIds(venueIds: string[]) {
    const state = await this.load();
    const want = new Set(venueIds.filter(Boolean));
    if (!want.size) return [];
    return Object.values(state.editions)
      .filter((e) => e.venueId && want.has(e.venueId))
      .sort((a, b) => (b.startDate ?? `${b.year}`).localeCompare(a.startDate ?? `${a.year}`))
      .map((e) => ({
        id: e.id,
        name: e.name,
        year: e.year,
        ...(e.startDate ? { startDate: e.startDate } : {}),
        ...(e.venue ? { venue: e.venue } : {}),
        venueId: e.venueId!,
        ...(e.status ? { status: e.status } : {}),
        ...(e.cancelled ? { cancelled: true } : {}),
      }));
  }

  async listEditionsByPlace(place: { city: string; region?: string; country?: string }) {
    const state = await this.load();
    const wantCity = normalizeName(place.city);
    if (!wantCity) return [];
    const wantRegion = place.region?.trim() ? (regionCode(place.region) ?? normalizeName(place.region)) : undefined;
    const wantCountry = place.country?.trim() || undefined;
    return Object.values(state.editions)
      .filter((e) => {
        const rowCity = normalizeName((e.city ?? '').split(',')[0] ?? '');
        if (rowCity !== wantCity) return false;
        if (wantRegion && e.region) {
          const rowRegion = regionCode(e.region) ?? normalizeName(e.region);
          if (rowRegion !== wantRegion) return false;
        }
        if (wantCountry && e.country && !sameCountry(e.country, wantCountry)) return false;
        return true;
      })
      .sort((a, b) => (b.startDate ?? `${b.year}`).localeCompare(a.startDate ?? `${a.year}`))
      .map((e) => ({
        id: e.id,
        name: e.name,
        year: e.year,
        ...(e.startDate ? { startDate: e.startDate } : {}),
        ...(e.venue ? { venue: e.venue } : {}),
        ...(e.status ? { status: e.status } : {}),
        ...(e.cancelled ? { cancelled: true } : {}),
      }));
  }

  async listEditionsByArtistKey(artistKey: string) {
    const state = await this.load();
    const key = normalizeName(artistKey);
    if (!key) return [];
    return Object.values(state.editions)
      .filter((e) => (e.performances ?? []).some((p) => p.status !== 'cancelled' && normalizeName(p.artistKey) === key))
      .sort((a, b) => (b.startDate ?? `${b.year}`).localeCompare(a.startDate ?? `${a.year}`))
      .map((e) => ({
        id: e.id,
        name: e.name,
        year: e.year,
        ...(e.startDate ? { startDate: e.startDate } : {}),
        ...(e.venue ? { venue: e.venue } : {}),
        ...(e.status ? { status: e.status } : {}),
        ...(e.cancelled ? { cancelled: true } : {}),
      }));
  }

  async listEditionsBySeriesSlugs(slugs: string[]) {
    const state = await this.load();
    const want = new Set(slugs.filter(Boolean));
    if (!want.size) return [];
    return Object.values(state.editions)
      .filter((e) => e.seriesSlug && want.has(e.seriesSlug))
      .sort((a, b) => (b.startDate ?? `${b.year}`).localeCompare(a.startDate ?? `${a.year}`))
      .map((e) => ({
        id: e.id,
        name: e.name,
        year: e.year,
        ...(e.startDate ? { startDate: e.startDate } : {}),
        ...(e.venue ? { venue: e.venue } : {}),
        ...(e.status ? { status: e.status } : {}),
        ...(e.cancelled ? { cancelled: true } : {}),
      }));
  }

  async findEditionByExternalId(source: string, externalId: string) {
    const state = await this.load();
    const hit = (state.editionExternalIds ?? []).find((r) => r.source === source && r.externalId === externalId);
    const edition = hit ? state.editions[hit.editionId] : undefined;
    return edition ? clone(edition) : null;
  }

  async addEditionExternalId(editionId: string, source: string, externalId: string) {
    const state = await this.load();
    if (!state.editions[editionId]) throw new Error(`addEditionExternalId: edition ${editionId} not found`);
    state.editionExternalIds ??= [];
    const held = state.editionExternalIds.find((r) => r.source === source && r.externalId === externalId);
    if (held) {
      if (held.editionId !== editionId) throw new ExternalIdConflictError(source, externalId, held.editionId);
      return 'exists' as const;
    }
    state.editionExternalIds.push({ editionId, source, externalId });
    await this.save();
    return 'added' as const;
  }

  async recordEditionChange(c: { editionId: string; actor: string; reason?: string; before?: Record<string, unknown>; after?: Record<string, unknown> }) {
    assertNoPersonalFields(c.before);
    assertNoPersonalFields(c.after);
    const state = await this.load();
    const row = this.pushChange(state, c);
    await this.save();
    return clone(row);
  }

  private pushChange(state: FileState, c: { editionId: string; actor: string; reason?: string; before?: Record<string, unknown>; after?: Record<string, unknown> }) {
    const row: EditionChange = { id: crypto.randomUUID(), editionId: c.editionId, at: new Date().toISOString(), actor: c.actor || 'system', reason: c.reason, before: c.before, after: c.after };
    (state.editionChanges ??= []).push(clone(row));
    return row;
  }

  async listEditionChanges(editionId: string) {
    const rows = ((await this.load()).editionChanges ?? []).filter((r) => r.editionId === editionId);
    return clone([...rows].reverse().sort((a, b) => b.at.localeCompare(a.at)));
  }

  async markChangeUndone(changeId: string) {
    const state = await this.load();
    const row = (state.editionChanges ?? []).find((r) => r.id === changeId);
    if (!row || row.undoneAt) return false;
    row.undoneAt = new Date().toISOString();
    await this.save();
    return true;
  }

  async addEditionInference(i: NewEditionInference): Promise<EditionInference> {
    if (!i.reason || !i.reason.trim()) throw new Error('An inference needs a reason.');
    assertNoPersonalFields(i.value);
    assertNoPersonalFields(i.inputs);
    const state = await this.load();
    const rows = state.editionInferences ?? [];
    const sameSubject = (r: EditionInference) => (r.subject ?? '') === (i.subject ?? '');
    if (rows.some((r) => r.editionId === i.editionId && r.field === i.field && sameSubject(r) && r.status === 'active')) {
      throw new Error(`An active inference already exists for ${i.editionId} ${i.field}${i.subject ? ` ${i.subject}` : ''}.`);
    }
    const row: EditionInference = { ...clone(i), id: crypto.randomUUID(), status: 'active', createdAt: new Date().toISOString() };
    (state.editionInferences ??= []).push(row);
    await this.save();
    return clone(row);
  }

  async listEditionInferences(editionId: string): Promise<EditionInference[]> {
    const rows = ((await this.load()).editionInferences ?? []).filter((r) => r.editionId === editionId);
    return clone(rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }

  async listInferenceChildren(id: string): Promise<EditionInference[]> {
    const rows = ((await this.load()).editionInferences ?? []).filter((r) => r.parents.includes(id));
    return clone(rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }

  async resolveEditionInference(id: string, r: { status: Exclude<InferenceStatus, 'active'>; by: string; reason: string }): Promise<EditionInference | null> {
    const state = await this.load();
    const row = (state.editionInferences ?? []).find((x) => x.id === id);
    if (!row || row.status !== 'active') return null;
    row.status = r.status;
    row.resolvedAt = new Date().toISOString();
    row.resolvedBy = r.by;
    row.resolvedReason = r.reason;
    await this.save();
    return clone(row);
  }

  async getEditionInference(id: string): Promise<EditionInference | null> {
    const row = ((await this.load()).editionInferences ?? []).find((x) => x.id === id);
    return row ? clone(row) : null;
  }

  async reactivateEditionInference(id: string, r: { by: string; reason: string }): Promise<EditionInference | null> {
    const state = await this.load();
    const rows = state.editionInferences ?? [];
    const row = rows.find((x) => x.id === id);
    if (!row || row.status !== 'confirmed') return null;
    const sameSlot = (x: EditionInference) => x.editionId === row.editionId && x.field === row.field && (x.subject ?? '') === (row.subject ?? '');
    if (rows.some((x) => x.id !== id && x.status === 'active' && sameSlot(x))) return null;
    row.status = 'active';
    delete row.resolvedAt;
    delete row.resolvedBy;
    delete row.resolvedReason;
    await this.save();
    return clone(row);
  }

  async listActiveInferences(): Promise<EditionInference[]> {
    const rows = ((await this.load()).editionInferences ?? []).filter((r) => r.status === 'active');
    return clone(rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 200));
  }

  async addInferenceVote(inferenceId: string, memberId: string): Promise<InferenceVote> {
    const state = await this.load();
    const existing = (state.inferenceVotes ?? []).find((v) => v.inferenceId === inferenceId && v.memberId === memberId);
    if (existing) return clone(existing);
    const row: InferenceVote = { id: crypto.randomUUID(), inferenceId, memberId, createdAt: new Date().toISOString() };
    (state.inferenceVotes ??= []).push(row);
    await this.save();
    return clone(row);
  }

  async listInferenceVotesFor(inferenceIds: string[]): Promise<InferenceVote[]> {
    const ids = new Set(inferenceIds);
    if (!ids.size) return [];
    const rows = ((await this.load()).inferenceVotes ?? []).filter((v) => ids.has(v.inferenceId));
    return clone(rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  }

  async listInferenceVotes(inferenceId: string): Promise<InferenceVote[]> {
    const rows = ((await this.load()).inferenceVotes ?? []).filter((v) => v.inferenceId === inferenceId);
    return clone(rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  }

  async editionInUse(id: string): Promise<boolean> {
    const state = await this.load();
    return Object.values(state.events).some((e) => e.editionId === id) || (state.tourLinks ?? []).some((l) => l.edition_id === id);
  }

  async deleteEdition(id: string): Promise<void> {
    const state = await this.load();
    delete state.editions[id];
    await this.save();
  }

  // In-memory twin of merge_editions (0042): move, record, delete. All checks run before the first write.
  async mergeEditions(keepId: string, dropId: string, actor: string, reason?: string): Promise<MergeSummary> {
    if (!keepId || !dropId) throw new Error('merge_editions: both ids are required');
    if (keepId === dropId) throw new Error('merge_editions: keep_id and drop_id are the same edition');
    const state = await this.load();
    const keep = state.editions[keepId];
    const drop = state.editions[dropId];
    if (!keep) throw new Error(`merge_editions: edition ${keepId} not found`);
    if (!drop) throw new Error(`merge_editions: edition ${dropId} not found`);
    const before = clone(drop);
    let eventsMoved = 0;
    for (const e of Object.values(state.events)) if (e.editionId === dropId) { e.editionId = keepId; eventsMoved++; }
    const slot = (p: { artistKey: string; slotId?: string }) => `${p.artistKey}|${p.slotId ?? ''}`;
    const isSolo = (p: { b2b?: string[] }) => !p.b2b || p.b2b.length === 0;
    const soloKey = (p: { artistKey: string; name: string }) => normalizeName(p.artistKey) || normalizeName(p.name) || p.artistKey.trim().toLowerCase();
    const have = new Set(keep.performances.map(slot));
    const haveSolo = new Set(keep.performances.filter(isSolo).map(soloKey));
    let dup = 0;
    let moved = 0;
    for (const p of drop.performances) {
      const sKey = isSolo(p) ? soloKey(p) : null;
      if (have.has(slot(p)) || (sKey !== null && haveSolo.has(sKey))) dup++;
      else {
        keep.performances.push(p);
        have.add(slot(p));
        if (sKey !== null) haveSolo.add(sKey);
        moved++;
      }
    }
    let ext = 0;
    for (const r of state.editionExternalIds ?? []) if (r.editionId === dropId) { r.editionId = keepId; ext++; }
    let review = 0;
    for (const r of state.reviewQueue ?? []) if (r.editionId === dropId) { r.editionId = keepId; review++; }
    let jobs = 0;
    for (const j of Object.values(state.jobs) as Array<{ editionId?: string }>) if (j.editionId === dropId) { j.editionId = keepId; jobs++; }
    // Inferences (0055): mark colliding active rows on the dropped edition replaced before re-pointing.
    const activeKeepInf = new Set(
      (state.editionInferences ?? [])
        .filter((i) => i.editionId === keepId && i.status === 'active')
        .map((i) => `${i.field}|${i.subject ?? ''}`),
    );
    let infReplaced = 0;
    let infMoved = 0;
    for (const i of state.editionInferences ?? []) {
      if (i.editionId !== dropId) continue;
      if (i.status === 'active' && activeKeepInf.has(`${i.field}|${i.subject ?? ''}`)) {
        i.status = 'replaced';
        i.resolvedBy = actor || 'system';
        i.resolvedReason = 'Superseded by edition merge';
        infReplaced++;
      }
      i.editionId = keepId;
      infMoved++;
    }
    let tracesMoved = 0;
    for (const t of state.ingestTraces ?? []) {
      if (t.editionId === dropId) { t.editionId = keepId; tracesMoved++; }
    }
    // Tour links (0066): a series that already links the kept edition loses the duplicate, the rest move.
    const linkedSeries = new Set((state.tourLinks ?? []).filter((l) => l.edition_id === keepId).map((l) => l.series_slug));
    const tourBefore = (state.tourLinks ?? []).length;
    if (state.tourLinks) state.tourLinks = state.tourLinks.filter((l) => !(l.edition_id === dropId && linkedSeries.has(l.series_slug)));
    const tourDup = tourBefore - (state.tourLinks ?? []).length;
    let tourMoved = 0;
    for (const l of state.tourLinks ?? []) if (l.edition_id === dropId) { l.edition_id = keepId; tourMoved++; }
    const summary: MergeSummary = {
      keep_id: keepId, drop_id: dropId, events_moved: eventsMoved, attendance_moved: 0,
      performances_moved: moved, performances_duplicate_dropped: dup,
      external_ids_moved: ext, lookup_jobs_moved: jobs, review_rows_moved: review,
      inferences_moved: infMoved, inferences_replaced: infReplaced, traces_moved: tracesMoved,
      tour_links_moved: tourMoved, tour_links_duplicate_dropped: tourDup,
    };
    this.pushChange(state, { editionId: keepId, actor: actor || 'system', reason, before: { merged_edition: before as unknown as Record<string, unknown> }, after: { merged_into: keepId, ...summary } });
    delete state.editions[dropId];
    await this.save();
    return summary;
  }

  // Artists, portraits & aliases ------------------------------------------

  async getAliases() {
    return clone((await this.load()).aliases);
  }

  async putAliases(aliases: Record<string, string>) {
    Object.assign((await this.load()).aliases, aliases);
    await this.save();
  }

  async deleteAlias(alias: string) {
    delete (await this.load()).aliases[alias];
    await this.save();
  }

  async resolveArtistKey(normalized: string): Promise<string | null> {
    if (!normalized) return null;
    const state = await this.load();
    const alias = state.aliases[normalized];
    const target = alias ? normalizeName(alias) || normalized : normalized;
    return state.artists[target]?.key ?? null;
  }

  async getArtist(key: string) {
    const a = (await this.load()).artists[key];
    return a ? clone(a) : null;
  }

  async getArtists(keys: string[]) {
    const { artists } = await this.load();
    return clone(keys.map((k) => artists[k]).filter((a): a is ArtistIdentity => Boolean(a)));
  }

  async upsertArtist(artist: ArtistIdentity) {
    const state = await this.load();
    // Same rule as the database's unique MusicBrainz ID (canonical_artists_mbid_key).
    if (artist.mbid && Object.values(state.artists).some((a) => a.key !== artist.key && a.mbid === artist.mbid)) {
      throw new ArtistIdTakenError(artist.key, artist.mbid);
    }
    const prev = lookup(state.artists, artist.key);
    const next = clone(artist);
    if (next.alterEgoOf === undefined && prev?.alterEgoOf !== undefined) {
      next.alterEgoOf = prev.alterEgoOf;
    } else if (next.alterEgoOf !== undefined && !next.alterEgoOf.trim()) {
      delete next.alterEgoOf;
    }
    state.artists[artist.key] = next;
    await this.save();
  }

  async ensureArtists(artists: ArtistIdentity[]) {
    const state = await this.load();
    for (const a of artists) state.artists[a.key] ??= clone(a);
    await this.save();
  }

  async listArtists() {
    return clone(Object.values((await this.load()).artists));
  }

  async listCanonicalArtistNames(): Promise<Array<{ key: string; name: string }>> {
    return Object.values((await this.load()).artists ?? {})
      .map((a) => ({ key: a.key, name: a.name }))
      .filter((a) => Boolean(a.key && a.name))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listArtistIdCollisions(): Promise<[string, string][]> {
    const state = await this.load();
    return (state.artistIdCollisions ?? [])
      .filter((c) => state.artists[c.artistKey] && state.artists[c.otherKey])
      .map((c) => [c.artistKey, c.otherKey]);
  }

  async recordArtistIdCollision(artistKey: string, mbid: string) {
    const state = await this.load();
    const other = Object.values(state.artists).find((a) => a.mbid === mbid && a.key !== artistKey)?.key;
    if (!other) return;
    state.artistIdCollisions ??= [];
    if (!state.artistIdCollisions.some((c) => c.artistKey === artistKey && c.otherKey === other)) {
      state.artistIdCollisions.push({ artistKey, otherKey: other, mbid });
    }
    await this.save();
  }

  async listArtistNotSame(): Promise<[string, string][]> {
    const state = await this.load();
    return clone(state.artistNotSame ?? []).filter(([a, b]) => state.artists[a] && state.artists[b]);
  }

  async addArtistNotSame(pairs: [string, string][]) {
    const state = await this.load();
    state.artistNotSame ??= [];
    const have = new Set(state.artistNotSame.map(([a, b]) => `${a}|${b}`));
    for (const [x, y] of pairs) {
      if (x === y) continue;
      const pair: [string, string] = x < y ? [x, y] : [y, x];
      if (!have.has(pair.join('|'))) {
        have.add(pair.join('|'));
        state.artistNotSame.push(pair);
      }
    }
    await this.save();
  }

  async deleteArtists(keys: string[]) {
    const state = await this.load();
    for (const k of keys) {
      delete state.artists[k];
      if (state.artistPortraits) delete state.artistPortraits[k];
    }
    await this.save();
  }

  // Canonical artist portraits (migration 0071, docs/specs/artist-portraits.md).
  async getArtistPortrait(artistKey: string): Promise<ArtistPortrait | null> {
    const p = lookup((await this.load()).artistPortraits, artistKey);
    return p ? clone(p) : null;
  }

  async getArtistPortraits(artistKeys: string[]): Promise<ArtistPortrait[]> {
    const portraits = (await this.load()).artistPortraits;
    if (!portraits || !artistKeys.length) return [];
    const unique = [...new Set(artistKeys)];
    return clone(unique.map((k) => lookup(portraits, k)).filter((p): p is ArtistPortrait => Boolean(p)));
  }

  async listArtistPortraits(): Promise<ArtistPortrait[]> {
    const portraits = Object.values((await this.load()).artistPortraits ?? {});
    return clone(portraits.sort((a, b) => (a.artistKey < b.artistKey ? -1 : a.artistKey > b.artistKey ? 1 : 0)));
  }

  async upsertArtistPortrait(portrait: ArtistPortrait): Promise<void> {
    assertNoPersonalFields(portrait);
    const state = await this.load();
    state.artistPortraits ??= {};
    state.artistPortraits[portrait.artistKey] = clone(portrait);
    await this.save();
  }

  async upsertArtistPortraits(portraits: ArtistPortrait[]): Promise<void> {
    if (!portraits.length) return;
    assertNoPersonalFields(portraits);
    const state = await this.load();
    state.artistPortraits ??= {};
    for (const p of portraits) state.artistPortraits[p.artistKey] = clone(p);
    await this.save();
  }

  async deleteArtistPortrait(artistKey: string): Promise<void> {
    const state = await this.load();
    if (!state.artistPortraits || !has(state.artistPortraits, artistKey)) return;
    delete state.artistPortraits[artistKey];
    await this.save();
  }

  async listPortraitsNeedingLarge(limit: number): Promise<Array<{ artistKey: string; spotifyId: string }>> {
    const cap = Math.max(0, Math.floor(limit));
    if (cap === 0) return [];
    const state = await this.load();
    const editionsByArtist = new Map<string, Set<string>>();
    for (const ed of Object.values(state.editions)) {
      for (const p of ed.performances ?? []) {
        if (!p.artistKey) continue;
        let ids = editionsByArtist.get(p.artistKey);
        if (!ids) editionsByArtist.set(p.artistKey, (ids = new Set<string>()));
        ids.add(ed.id);
      }
    }
    const countOf = (key: string) => editionsByArtist.get(key)?.size ?? 0;
    return Object.values(state.artistPortraits ?? {})
      .filter(portraitNeedsLarge)
      .sort((a, b) => countOf(b.artistKey) - countOf(a.artistKey) || (a.artistKey < b.artistKey ? -1 : a.artistKey > b.artistKey ? 1 : 0))
      .slice(0, cap)
      .map((p) => ({ artistKey: p.artistKey, spotifyId: p.spotifyId as string }));
  }

  async listArtistsNeedingPortraits(limit: number, now: Date = new Date()): Promise<ArtistIdentity[]> {
    const cap = Math.max(0, Math.floor(limit));
    if (cap === 0) return [];
    const state = await this.load();
    const portraits = state.artistPortraits;
    const editionsByArtist = new Map<string, Set<string>>();
    for (const ed of Object.values(state.editions)) {
      for (const p of ed.performances ?? []) {
        if (!p.artistKey) continue;
        let ids = editionsByArtist.get(p.artistKey);
        if (!ids) {
          ids = new Set<string>();
          editionsByArtist.set(p.artistKey, ids);
        }
        ids.add(ed.id);
      }
    }
    const countOf = (key: string) => editionsByArtist.get(key)?.size ?? 0;
    const eligible = Object.values(state.artists)
      .filter((a) => artistNeedsPortrait(a, lookup(portraits, a.key), now))
      .sort((a, b) => {
        const diff = countOf(b.key) - countOf(a.key);
        if (diff !== 0) return diff;
        return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
      });
    return eligible.slice(0, cap).map((a) => clone(a));
  }

  async portraitHealthCounts(): Promise<PortraitHealthCounts> {
    const state = await this.load();
    const eligibleKeys = Object.values(state.artists)
      .filter((a) => Boolean(a.mbid))
      .map((a) => a.key);
    return computePortraitHealthCounts(eligibleKeys, Object.values(state.artistPortraits ?? {}));
  }

  // Performances live inside their edition here.
  async artistPerformances(keys: string[]) {
    const out: ArtistEditionRow[] = [];
    for (const e of Object.values((await this.load()).editions)) {
      for (const p of e.performances) if (keys.includes(p.artistKey)) out.push(clone({ ...p, editionId: e.id }));
    }
    return out;
  }

  async guestPerformances(keys: string[]) {
    const out: ArtistEditionRow[] = [];
    for (const e of Object.values((await this.load()).editions)) {
      for (const p of e.performances) if (p.guests?.some((g) => keys.includes(g.artistKey))) out.push(clone({ ...p, editionId: e.id }));
    }
    return out;
  }

  async putArtistPerformances(rows: ArtistEditionRow[]) {
    const state = await this.load();
    for (const { editionId, ...row } of rows) {
      const edition = state.editions[editionId];
      if (!edition) continue;
      const perf = clone(row) as EditionPerformance;
      const at = edition.performances.findIndex((p) => p.artistKey === perf.artistKey);
      if (at >= 0) edition.performances[at] = perf;
      else edition.performances.push(perf);
    }
    await this.save();
  }

  async deleteArtistPerformances(rows: Array<{ editionId: string; artistKey: string }>) {
    const state = await this.load();
    for (const { editionId, artistKey } of rows) {
      const edition = state.editions[editionId];
      if (edition) edition.performances = edition.performances.filter((p) => p.artistKey !== artistKey);
    }
    await this.save();
  }

  // The file store is the single-user dev store: no cross-member counts.
  async communityCounts(): Promise<Map<string, number> | null> {
    return null;
  }

  async listUnresolvedArtists(limit: number) {
    return clone(
      Object.values((await this.load()).artists)
        .filter((a) => !a.resolvedAt)
        .slice(0, limit),
    );
  }

  // Venues ----------------------------------------------------------------

  // Shared occurrences (0041, 0042). Same rules as the SQL: unique keys, append-only changes.
  async upsertVenue(v: { name: string; city?: string; region?: string; country?: string }) {
    const state = await this.load();
    const id = venueIdFor(v, normalizeName);
    state.venues ??= {};
    const existing = state.venues[id];
    if (existing) {
      const region = v.region?.trim();
      if (region && !existing.region?.trim()) {
        existing.region = region;
        await this.save();
      }
      return clone(existing);
    }
    const venue: CanonicalVenue = { id, name: v.name, city: v.city, region: v.region, country: v.country, createdAt: new Date().toISOString() };
    state.venues[id] = venue;
    this.putAlias(state, id, normalizeName(v.name));
    await this.save();
    return clone(venue);
  }

  private putAlias(state: FileState, venueId: string, alias: string, source?: string, externalId?: string) {
    state.venueAliases ??= [];
    if (externalId && source) {
      const held = state.venueAliases.find((a) => a.source === source && a.externalId === externalId);
      if (held && held.venueId !== venueId) throw new ExternalIdConflictError(source, externalId, held.venueId);
    }
    if (state.venueAliases.some((a) => a.venueId === venueId && a.aliasNormalized === alias)) return false;
    state.venueAliases.push({ venueId, aliasNormalized: alias, source, externalId });
    return true;
  }

  async findVenueByAlias(aliasNormalized: string) {
    const state = await this.load();
    const ids = new Set((state.venueAliases ?? []).filter((a) => a.aliasNormalized === aliasNormalized).map((a) => a.venueId));
    if (ids.size !== 1) return null;
    const venue = state.venues?.[[...ids][0]];
    return venue ? clone(venue) : null;
  }

  async findVenuesByAliases(aliasesNormalized: string[]) {
    const out = new Map<string, CanonicalVenue>();
    for (const alias of new Set(aliasesNormalized)) {
      const venue = await this.findVenueByAlias(alias);
      if (venue) out.set(alias, venue);
    }
    return out;
  }

  async listVenuesByAlias(aliasNormalized: string) {
    const state = await this.load();
    const ids = [...new Set((state.venueAliases ?? []).filter((a) => a.aliasNormalized === aliasNormalized).map((a) => a.venueId))];
    return ids.map((id) => state.venues?.[id]).filter((v): v is CanonicalVenue => Boolean(v)).map((v) => clone(v));
  }

  async venueIdsInUse(ids: string[]): Promise<Set<string>> {
    const state = await this.load();
    const want = new Set(ids);
    const out = new Set<string>();
    for (const e of Object.values(state.editions)) if (e.venueId && want.has(e.venueId)) out.add(e.venueId);
    return out;
  }

  async listVenuesByAliases(aliasesNormalized: string[]): Promise<Map<string, CanonicalVenue[]>> {
    const state = await this.load();
    const out = new Map<string, CanonicalVenue[]>();
    const wanted = new Set(aliasesNormalized.filter(Boolean));
    if (!wanted.size) return out;
    const idsByAlias = new Map<string, Set<string>>();
    for (const a of state.venueAliases ?? []) {
      if (!wanted.has(a.aliasNormalized)) continue;
      let set = idsByAlias.get(a.aliasNormalized);
      if (!set) idsByAlias.set(a.aliasNormalized, (set = new Set()));
      set.add(a.venueId);
    }
    for (const [alias, ids] of idsByAlias) {
      const list = [...ids].map((id) => state.venues?.[id]).filter((v): v is CanonicalVenue => Boolean(v)).map((v) => clone(v));
      if (list.length) out.set(alias, list);
    }
    return out;
  }

  async listCanonicalVenues() {
    const state = await this.load();
    return Object.values(state.venues ?? {}).map((v) => clone(v));
  }

  async getVenueFormatMap(ids: string[]): Promise<Map<string, VenueFormatInfo>> {
    const state = await this.load();
    const out = new Map<string, VenueFormatInfo>();
    for (const id of new Set(ids.filter(Boolean))) {
      const v = state.venues?.[id];
      if (v && (v.defaultFormat || v.setting)) {
        out.set(id, {
          id,
          ...(v.defaultFormat ? { defaultFormat: v.defaultFormat } : {}),
          ...(v.setting ? { setting: v.setting } : {}),
        });
      }
    }
    return out;
  }

  async updateVenueFormat(
    venueId: string,
    patch: { defaultFormat?: string | null; setting?: CanonicalVenue['setting'] | null; region?: string | null },
  ): Promise<CanonicalVenue | null> {
    const state = await this.load();
    const v = state.venues?.[venueId];
    if (!v) return null;
    if ('defaultFormat' in patch) {
      if (patch.defaultFormat) v.defaultFormat = patch.defaultFormat;
      else delete v.defaultFormat;
    }
    if ('setting' in patch) {
      if (patch.setting) v.setting = patch.setting;
      else delete v.setting;
    }
    if ('region' in patch) {
      if (patch.region) v.region = patch.region;
      else delete v.region;
    }
    await this.save();
    return clone(v);
  }

  async listCatalogPlaceSummaries() {
    const state = await this.load();
    const byKey = new Map<string, { key: string; city: string; region?: string; country?: string; editionCount: number }>();
    for (const e of Object.values(state.editions)) {
      const rawCity = (e.city ?? '').split(',')[0]?.trim() ?? '';
      if (!rawCity || !normalizeName(rawCity)) continue;
      const rawRegion = e.region?.trim() || undefined;
      const region = rawRegion ? (regionCode(rawRegion) ?? rawRegion) : undefined;
      const country = normalizeCountryDisplay(e.country);
      const key = normalizeName([rawCity, region, country].filter(Boolean).join(' '));
      const existing = byKey.get(key);
      if (existing) {
        existing.editionCount += 1;
      } else {
        byKey.set(key, {
          key,
          city: rawCity,
          ...(region ? { region } : {}),
          ...(country ? { country } : {}),
          editionCount: 1,
        });
      }
    }
    return [...byKey.values()];
  }

  async listCatalogVenueSummaries() {
    const state = await this.load();
    const countsById = new Map<string, number>();
    for (const e of Object.values(state.editions)) {
      if (e.venueId) countsById.set(e.venueId, (countsById.get(e.venueId) ?? 0) + 1);
    }
    const byName = new Map<string, { id: string; name: string; nameNormalized: string; city?: string; region?: string; country?: string; editionCount: number }>();
    for (const v of Object.values(state.venues ?? {})) {
      const count = countsById.get(v.id) ?? 0;
      if (count === 0) continue;
      const normKey = normalizeName(v.name);
      if (!normKey) continue;
      const existing = byName.get(normKey);
      if (existing) {
        existing.editionCount += count;
      } else {
        byName.set(normKey, {
          id: v.id,
          name: v.name,
          nameNormalized: normKey,
          ...(v.city ? { city: v.city } : {}),
          ...(v.region ? { region: v.region } : {}),
          ...(v.country ? { country: v.country } : {}),
          editionCount: count,
        });
      }
    }
    return [...byName.values()];
  }

  async addVenueAlias(venueId: string, aliasNormalized: string, source?: string, externalId?: string) {
    const state = await this.load();
    if (!state.venues?.[venueId]) throw new Error(`addVenueAlias: venue ${venueId} not found`);
    if (this.putAlias(state, venueId, aliasNormalized, source, externalId)) await this.save();
  }

  async listAllVenueAliases(): Promise<Array<{ venueId: string; aliasNormalized: string }>> {
    const state = await this.load();
    return (state.venueAliases ?? []).map((a) => ({ venueId: a.venueId, aliasNormalized: a.aliasNormalized }));
  }

  async repointVenueAliases(fromVenueIds: string[], toVenueId: string): Promise<number> {
    const state = await this.load();
    if (!state.venues?.[toVenueId]) return 0;
    const fromSet = new Set(fromVenueIds.filter((id) => id && id !== toVenueId));
    if (!fromSet.size) return 0;
    state.venueAliases ??= [];
    const moving = [...new Set(state.venueAliases.filter((a) => fromSet.has(a.venueId)).map((a) => a.aliasNormalized))];
    if (!moving.length) return 0;
    state.venueAliases = state.venueAliases.filter((a) => !fromSet.has(a.venueId));
    for (const alias of moving) this.putAlias(state, toVenueId, alias);
    await this.save();
    return moving.length;
  }
}

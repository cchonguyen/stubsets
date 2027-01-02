import type { CanonicalVenue, VenueFormatInfo } from '../../types';
import { ExternalIdConflictError, venueIdFor } from '../types';
import { normalizeName } from '../../normalizeName';
import { normalizeCountryDisplay, regionCode } from '../../../events/regions';
import { SupabaseRepoBase } from './shared';

const rowToVenue = (r: any): CanonicalVenue => ({
  id: r.id,
  name: r.name,
  city: r.city ?? undefined,
  region: r.region ?? undefined,
  country: r.country ?? undefined,
  ...(r.default_format ? { defaultFormat: r.default_format } : {}),
  ...(r.setting ? { setting: r.setting } : {}),
  createdAt: r.created_at,
});

export class SupabaseVenuesRepo extends SupabaseRepoBase {
  // Shared occurrences (0041, 0042). Service client only, like the AI call log: members never write these tables.
  async upsertVenue(v: { name: string; city?: string; region?: string; country?: string }): Promise<CanonicalVenue> {
    const id = venueIdFor(v, normalizeName);
    this.check(
      await this.db.from('canonical_venues').upsert(
        { id, name: v.name, city: v.city ?? null, region: v.region ?? null, country: v.country ?? null },
        { onConflict: 'id', ignoreDuplicates: true },
      ),
      'upsertVenue (apply 0041_shared_occurrences.sql)',
    );
    let row = this.check(await this.db.from('canonical_venues').select('*').eq('id', id).maybeSingle(), 'upsertVenue');
    if (!row) throw new Error('Supabase upsertVenue failed: venue not found after insert');
    const region = v.region?.trim();
    if (region && !(typeof row.region === 'string' && row.region.trim())) {
      this.check(await this.db.from('canonical_venues').update({ region }).eq('id', id).is('region', null), 'upsertVenue region');
      row = { ...row, region };
    }
    await this.addVenueAlias(id, normalizeName(v.name));
    return rowToVenue(row);
  }

  async listVenuesByAlias(aliasNormalized: string): Promise<CanonicalVenue[]> {
    const hits = this.check(
      await this.db.from('venue_aliases').select('venue_id').eq('alias_normalized', aliasNormalized).order('venue_id').limit(100),
      'listVenuesByAlias (apply 0041_shared_occurrences.sql)',
    ) as any[] | null;
    const ids = [...new Set((hits ?? []).map((r) => r.venue_id as string))];
    if (!ids.length) return [];
    const out: CanonicalVenue[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const rows = this.check(
        await this.db.from('canonical_venues').select('*').in('id', ids.slice(i, i + 100)).limit(100),
        'listVenuesByAlias',
      ) as any[] | null;
      for (const r of rows ?? []) out.push(rowToVenue(r));
    }
    return out;
  }

  async venueIdsInUse(ids: string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Set();
    const used = new Set<string>();
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const rows = await this.paginate<{ venue_id: string }>(
        (from, to) =>
          this.db.from('event_editions').select('venue_id').in('venue_id', chunk).order('id').range(from, to),
        'venueIdsInUse',
      );
      for (const r of rows) {
        if (r.venue_id) used.add(r.venue_id);
      }
    }
    return used;
  }

  async listVenuesByAliases(aliasesNormalized: string[]): Promise<Map<string, CanonicalVenue[]>> {
    const out = new Map<string, CanonicalVenue[]>();
    const unique = [...new Set(aliasesNormalized.filter(Boolean))];
    if (!unique.length) return out;
    const byAlias = new Map<string, Set<string>>();
    const allIds = new Set<string>();
    const CHUNK = 150;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const chunk = unique.slice(i, i + CHUNK);
      const hits = await this.paginate<any>(
        (from, to) =>
          this.db
            .from('venue_aliases')
            .select('alias_normalized, venue_id')
            .in('alias_normalized', chunk)
            .order('alias_normalized')
            .order('venue_id')
            .range(from, to),
        'listVenuesByAliases',
      );
      for (const h of hits) {
        const alias = h.alias_normalized as string;
        const vid = h.venue_id as string;
        let set = byAlias.get(alias);
        if (!set) byAlias.set(alias, (set = new Set()));
        set.add(vid);
        allIds.add(vid);
      }
    }
    if (!allIds.size) return out;
    const venuesById = new Map<string, CanonicalVenue>();
    const idList = [...allIds];
    for (let i = 0; i < idList.length; i += CHUNK) {
      const rows = this.check(
        await this.db.from('canonical_venues').select('*').in('id', idList.slice(i, i + CHUNK)).limit(CHUNK),
        'listVenuesByAliases venues',
      ) as any[] | null;
      for (const r of rows ?? []) {
        const v = rowToVenue(r);
        venuesById.set(v.id, v);
      }
    }
    for (const [alias, ids] of byAlias) {
      const list = [...ids].map((id) => venuesById.get(id)).filter((v): v is CanonicalVenue => Boolean(v));
      if (list.length) out.set(alias, list);
    }
    return out;
  }

  async listCanonicalVenues(): Promise<CanonicalVenue[]> {
    const rows = await this.paginate<any>(
      (from, to) => this.db.from('canonical_venues').select('*').order('id').range(from, to),
      'listCanonicalVenues',
    );
    return rows.map(rowToVenue);
  }

  async listCanonicalVenueNames(): Promise<string[]> {
    const rows = await this.paginate<{ name?: string }>(
      (from, to) => this.db.from('canonical_venues').select('name').order('id').range(from, to),
      'listCanonicalVenueNames',
    );
    return rows.map((r) => String(r.name ?? '')).filter(Boolean);
  }

  async getVenueFormatMap(ids: string[]): Promise<Map<string, VenueFormatInfo>> {
    const out = new Map<string, VenueFormatInfo>();
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return out;
    const CHUNK = 150;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const res = await this.db
        .from('canonical_venues')
        .select('id, default_format, setting')
        .in('id', unique.slice(i, i + CHUNK));
      if (res.error) {
        if (/default_format|setting/i.test(res.error.message ?? '') && /does not exist|schema cache/i.test(res.error.message ?? '')) {
          return out;
        }
        this.check(res, 'getVenueFormatMap (apply 0086_venue_format_setting.sql)');
      }
      for (const r of (res.data as any[] | null) ?? []) {
        if (r.default_format || r.setting) {
          out.set(r.id, {
            id: r.id,
            ...(r.default_format ? { defaultFormat: r.default_format } : {}),
            ...(r.setting ? { setting: r.setting } : {}),
          });
        }
      }
    }
    return out;
  }

  async updateVenueFormat(
    venueId: string,
    patch: { defaultFormat?: string | null; setting?: CanonicalVenue['setting'] | null; region?: string | null },
  ): Promise<CanonicalVenue | null> {
    const body: Record<string, unknown> = {};
    if ('defaultFormat' in patch) body.default_format = patch.defaultFormat ?? null;
    if ('setting' in patch) body.setting = patch.setting ?? null;
    if ('region' in patch) body.region = patch.region ?? null;
    if (!Object.keys(body).length) {
      const row = this.check(
        await this.db.from('canonical_venues').select('id, name, city, region, country, default_format, setting, created_at').eq('id', venueId).maybeSingle(),
        'updateVenueFormat',
      );
      return row ? rowToVenue(row) : null;
    }
    const row = this.check(
      await this.db
        .from('canonical_venues')
        .update(body)
        .eq('id', venueId)
        .select('id, name, city, region, country, default_format, setting, created_at')
        .maybeSingle(),
      'updateVenueFormat (apply 0086_venue_format_setting.sql)',
    );
    return row ? rowToVenue(row) : null;
  }

  async listCatalogPlacesAndVenues() {
    const [venues, editions] = await Promise.all([
      this.paginate<{
        id: string;
        name: string;
        city: string | null;
        region: string | null;
        country: string | null;
      }>(
        (from, to) => this.db.from('canonical_venues').select('id, name, city, region, country').order('id').range(from, to),
        'listCatalogPlacesAndVenues venues',
      ),
      this.paginate<{
        city: string | null;
        region: string | null;
        country: string | null;
        venue_id: string | null;
      }>(
        (from, to) => this.db.from('event_editions').select('city, region, country, venue_id').order('id').range(from, to),
        'listCatalogPlacesAndVenues editions',
      ),
    ]);

    const placesByKey = new Map<string, { key: string; city: string; region?: string; country?: string; editionCount: number }>();
    const countsByVenueId = new Map<string, number>();
    for (const r of editions) {
      if (r.venue_id) countsByVenueId.set(r.venue_id, (countsByVenueId.get(r.venue_id) ?? 0) + 1);
      if (!r.city) continue;
      const rawCity = r.city.split(',')[0]?.trim() ?? '';
      if (!rawCity || !normalizeName(rawCity)) continue;
      const rawRegion = r.region?.trim() || undefined;
      const region = rawRegion ? (regionCode(rawRegion) ?? rawRegion) : undefined;
      const country = normalizeCountryDisplay(r.country);
      const key = normalizeName([rawCity, region, country].filter(Boolean).join(' '));
      const existing = placesByKey.get(key);
      if (existing) existing.editionCount += 1;
      else {
        placesByKey.set(key, {
          key,
          city: rawCity,
          ...(region ? { region } : {}),
          ...(country ? { country } : {}),
          editionCount: 1,
        });
      }
    }

    const venuesByName = new Map<string, { id: string; name: string; nameNormalized: string; city?: string; region?: string; country?: string; editionCount: number }>();
    for (const v of venues) {
      const count = countsByVenueId.get(v.id) ?? 0;
      if (count === 0) continue;
      const normKey = normalizeName(v.name);
      if (!normKey) continue;
      const existing = venuesByName.get(normKey);
      if (existing) {
        existing.editionCount += count;
      } else {
        const rawRegion = v.region?.trim() || undefined;
        const region = rawRegion ? (regionCode(rawRegion) ?? rawRegion) : undefined;
        const country = normalizeCountryDisplay(v.country);
        venuesByName.set(normKey, {
          id: v.id,
          name: v.name,
          nameNormalized: normKey,
          ...(v.city?.trim() ? { city: v.city.trim() } : {}),
          ...(region ? { region } : {}),
          ...(country ? { country } : {}),
          editionCount: count,
        });
      }
    }

    return { places: [...placesByKey.values()], venues: [...venuesByName.values()] };
  }

  async listCatalogPlaceSummaries() {
    const rows = await this.paginate<{ city: string | null; region: string | null; country: string | null }>(
      (from, to) => this.db.from('event_editions').select('city, region, country').not('city', 'is', null).order('id').range(from, to),
      'listCatalogPlaceSummaries',
    );
    const byKey = new Map<string, { key: string; city: string; region?: string; country?: string; editionCount: number }>();
    for (const r of rows) {
      const rawCity = (r.city ?? '').split(',')[0]?.trim() ?? '';
      if (!rawCity || !normalizeName(rawCity)) continue;
      const rawRegion = r.region?.trim() || undefined;
      const region = rawRegion ? (regionCode(rawRegion) ?? rawRegion) : undefined;
      const country = normalizeCountryDisplay(r.country);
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
    const [venues, editions] = await Promise.all([
      this.paginate<{
        id: string;
        name: string;
        city: string | null;
        region: string | null;
        country: string | null;
      }>(
        (from, to) => this.db.from('canonical_venues').select('id, name, city, region, country').order('id').range(from, to),
        'listCatalogVenueSummaries venues',
      ),
      this.paginate<{ venue_id: string }>(
        (from, to) => this.db.from('event_editions').select('venue_id').not('venue_id', 'is', null).order('id').range(from, to),
        'listCatalogVenueSummaries editions',
      ),
    ]);
    const countsById = new Map<string, number>();
    for (const e of editions) {
      countsById.set(e.venue_id, (countsById.get(e.venue_id) ?? 0) + 1);
    }
    const byName = new Map<string, { id: string; name: string; nameNormalized: string; city?: string; region?: string; country?: string; editionCount: number }>();
    for (const v of venues) {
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

  async findVenueByAlias(aliasNormalized: string): Promise<CanonicalVenue | null> {
    const hits = this.check(
      await this.db.from('venue_aliases').select('venue_id').eq('alias_normalized', aliasNormalized).order('venue_id').limit(100),
      'findVenueByAlias (apply 0041_shared_occurrences.sql)',
    ) as any[] | null;
    const ids = [...new Set((hits ?? []).map((r) => r.venue_id as string))];
    if (ids.length !== 1) return null;
    const row = this.check(await this.db.from('canonical_venues').select('*').eq('id', ids[0]).maybeSingle(), 'findVenueByAlias');
    return row ? rowToVenue(row) : null;
  }

  // Aliases go in the URL 100 at a time, then one read of the venues they point to.
  async findVenuesByAliases(aliasesNormalized: string[]): Promise<Map<string, CanonicalVenue>> {
    const names = [...new Set(aliasesNormalized.filter(Boolean))];
    const idsByAlias = new Map<string, Set<string>>();
    for (let i = 0; i < names.length; i += 100) {
      const chunk = names.slice(i, i + 100);
      const hits = await this.paginate<any>(
        (from, to) =>
          this.db
            .from('venue_aliases')
            .select('alias_normalized, venue_id')
            .in('alias_normalized', chunk)
            .order('alias_normalized')
            .order('venue_id')
            .range(from, to),
        'findVenuesByAliases (apply 0041_shared_occurrences.sql)',
      );
      for (const h of hits) {
        const set = idsByAlias.get(h.alias_normalized) ?? new Set<string>();
        set.add(h.venue_id);
        idsByAlias.set(h.alias_normalized, set);
      }
    }
    const single = [...idsByAlias].filter(([, ids]) => ids.size === 1).map(([alias, ids]) => [alias, [...ids][0]] as const);
    const out = new Map<string, CanonicalVenue>();
    const venueIds = [...new Set(single.map(([, id]) => id))];
    const byId = new Map<string, CanonicalVenue>();
    for (let i = 0; i < venueIds.length; i += 100) {
      const rows = this.check(
        await this.db.from('canonical_venues').select('*').in('id', venueIds.slice(i, i + 100)).limit(100),
        'findVenuesByAliases',
      ) as any[] | null;
      for (const r of rows ?? []) byId.set(r.id, rowToVenue(r));
    }
    for (const [alias, id] of single) {
      const v = byId.get(id);
      if (v) out.set(alias, v);
    }
    return out;
  }

  async addVenueAlias(venueId: string, aliasNormalized: string, source?: string, externalId?: string): Promise<void> {
    if (source && externalId) {
      const held = this.check(await this.db.from('venue_aliases').select('venue_id').eq('source', source).eq('external_id', externalId).maybeSingle(), 'addVenueAlias') as any;
      if (held && held.venue_id !== venueId) throw new ExternalIdConflictError(source, externalId, held.venue_id);
    }
    this.check(
      await this.db.from('venue_aliases').upsert(
        { venue_id: venueId, alias_normalized: aliasNormalized, source: source ?? null, external_id: externalId ?? null },
        { onConflict: 'alias_normalized,venue_id', ignoreDuplicates: true },
      ),
      'addVenueAlias (apply 0041_shared_occurrences.sql)',
    );
  }

  async listAllVenueAliases(): Promise<Array<{ venueId: string; aliasNormalized: string }>> {
    const rows = await this.paginate<{ venue_id: string; alias_normalized: string }>(
      (from, to) =>
        this.db.from('venue_aliases').select('venue_id, alias_normalized').order('venue_id').order('alias_normalized').range(from, to),
      'listAllVenueAliases',
    );
    return rows.map((r) => ({ venueId: r.venue_id, aliasNormalized: r.alias_normalized }));
  }

  async repointVenueAliases(fromVenueIds: string[], toVenueId: string): Promise<number> {
    const uniqueFrom = [...new Set(fromVenueIds)].filter((id) => id && id !== toVenueId);
    if (!uniqueFrom.length) return 0;
    const rows: Array<{ alias_normalized: string }> = [];
    for (let i = 0; i < uniqueFrom.length; i += 100) {
      const chunk = uniqueFrom.slice(i, i + 100);
      const page = await this.paginate<{ alias_normalized: string }>(
        (from, to) =>
          this.db
            .from('venue_aliases')
            .select('alias_normalized')
            .in('venue_id', chunk)
            .order('venue_id')
            .order('alias_normalized')
            .range(from, to),
        'repointVenueAliases select',
      );
      rows.push(...page);
    }
    const aliases = [...new Set(rows.map((r) => r.alias_normalized).filter(Boolean))];
    if (!aliases.length) return 0;
    this.check(
      await this.db.from('venue_aliases').upsert(
        aliases.map((aliasNormalized) => ({
          venue_id: toVenueId,
          alias_normalized: aliasNormalized,
          source: null,
          external_id: null,
        })),
        { onConflict: 'alias_normalized,venue_id', ignoreDuplicates: true },
      ),
      'repointVenueAliases upsert',
    );
    this.check(
      await this.db.from('venue_aliases').delete().in('venue_id', uniqueFrom),
      'repointVenueAliases delete',
    );
    return aliases.length;
  }
}

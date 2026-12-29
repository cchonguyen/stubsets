// Brand rename, merge and organization change as plans (Global Editions).
// Pure functions: they take the current rows and return what would change, plus the
// manifest needed to undo it. The store applies a plan and writes brand_history; nothing
// here touches the database. Shared data only: no personal fields.

import { normalizeName } from '../lineup/normalizeName';
import type { LogoMeta, LogoTreatment } from '../lineup/types';

export type { LogoMeta, LogoTreatment };

export interface BrandRow {
  id: string;
  name: string;
  aliases: string[];
  // Every organizer, in order (migration 0080). Empty when the brand has none.
  organizationIds: string[];
  // Optional curating/founding canonical artist keys, in order (migration 0087).
  artistKeys?: string[];
  // Optional festival/brand logo metadata (migration 0103).
  logoKey?: string | null;
  logoWidth?: number | null;
  logoHeight?: number | null;
  logoTreatment?: LogoTreatment | null;
}

export interface SeriesLink {
  slug: string;
  brandId: string | null;
  name?: string; // the series' shared name; the slug stands in when it is missing
}

// One shared edition, as much as the Brands tab needs to list and link it.
export interface EditionBrief {
  id: string;
  seriesSlug: string;
  name: string;
  year?: number | null;
  startDate?: string | null;
  status?: string | null;
}

export interface BrandSeriesRow {
  slug: string;
  name: string;
  editions: Array<Omit<EditionBrief, 'seriesSlug'>>;
}

// A brand as the Brands tab shows it: its series, each with its editions, plus the counts.
export interface BrandListRow extends BrandRow {
  artistKeys: string[];
  seriesCount: number;
  editionCount: number;
  series: BrandSeriesRow[];
}

// Newest first: start date, then year; editions with neither go last, by name.
const sortKey = (e: EditionBrief): string => e.startDate ?? (e.year ? `${e.year}` : '');
const newestFirst = (a: EditionBrief, b: EditionBrief): number => {
  const ka = sortKey(a);
  const kb = sortKey(b);
  if (ka !== kb) return ka < kb ? 1 : -1;
  return a.name.localeCompare(b.name);
};

// Series and editions per brand. A series counts once; each edition counts toward its
// series' brand. Series are listed by name, editions newest first.
export function brandCounts(brands: readonly BrandRow[], series: readonly SeriesLink[], editions: readonly EditionBrief[]): BrandListRow[] {
  const bySeries = new Map<string, EditionBrief[]>();
  for (const e of editions) bySeries.set(e.seriesSlug, [...(bySeries.get(e.seriesSlug) ?? []), e]);
  return brands.map((b) => {
    const own: BrandSeriesRow[] = series
      .filter((s) => s.brandId === b.id)
      .map((s) => ({
        slug: s.slug,
        name: s.name?.trim() || s.slug,
        editions: [...(bySeries.get(s.slug) ?? [])].sort(newestFirst).map(({ seriesSlug: _slug, ...rest }) => rest),
      }))
      .sort((x, y) => x.name.localeCompare(y.name));
    const editionCount = own.reduce((n, s) => n + s.editions.length, 0);
    return { ...b, aliases: [...b.aliases], artistKeys: artistsOf(b), seriesCount: own.length, editionCount, series: own };
  });
}

export class BrandError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

export const MAX_BRAND_NAME = 80;

export const brandKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

// Trims, collapses inner spaces and rejects blanks or over-long names.
export function normalizeBrandName(raw: unknown): string {
  if (typeof raw !== 'string') throw new BrandError('Enter a brand name.');
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) throw new BrandError('Enter a brand name.');
  if (name.length > MAX_BRAND_NAME) throw new BrandError(`Keep the brand name under ${MAX_BRAND_NAME} characters.`);
  return name;
}

// Aliases: trimmed, case-insensitively unique, and never equal to the brand's own name.
export function cleanAliases(name: string, aliases: readonly string[]): string[] {
  const seen = new Set<string>([brandKey(name)]);
  const out: string[] = [];
  for (const a of aliases) {
    const t = a.trim().replace(/\s+/g, ' ');
    if (!t) continue;
    const k = brandKey(t);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

// A brand's state in a change record. Records written before migration 0080 hold `organizationId` only;
// records before migration 0087 omit `artistKeys`.
export interface BrandSnapshot {
  name: string;
  aliases: string[];
  organizationIds?: string[];
  organizationId?: string | null;
  artistKeys?: string[];
  logoKey?: string | null;
  logoWidth?: number | null;
  logoHeight?: number | null;
  logoTreatment?: LogoTreatment | null;
}

// The organizers of a snapshot, reading older records (one `organizationId`) as a list of zero or one.
export const organizersOf = (s: BrandSnapshot): string[] =>
  Array.isArray(s.organizationIds) ? [...s.organizationIds] : s.organizationId ? [s.organizationId] : [];

// The curating/founding canonical artist keys of a brand or snapshot.
export const artistsOf = (s: { artistKeys?: readonly string[] }): string[] =>
  Array.isArray(s.artistKeys) ? [...s.artistKeys] : [];

export const logoOf = (s: LogoMeta): LogoMeta =>
  s.logoKey
    ? {
        logoKey: s.logoKey,
        logoWidth: s.logoWidth ?? null,
        logoHeight: s.logoHeight ?? null,
        logoTreatment: s.logoTreatment ?? 'full_color',
      }
    : { logoKey: null, logoWidth: null, logoHeight: null, logoTreatment: null };

const sameLogo = (a: LogoMeta, b: LogoMeta): boolean => {
  const la = logoOf(a);
  const lb = logoOf(b);
  return (
    (la.logoKey ?? null) === (lb.logoKey ?? null) &&
    (la.logoWidth ?? null) === (lb.logoWidth ?? null) &&
    (la.logoHeight ?? null) === (lb.logoHeight ?? null) &&
    (la.logoTreatment ?? null) === (lb.logoTreatment ?? null)
  );
};

// Trimmed, unique, in the order given.
export function cleanOrganizationIds(ids: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

// Normalized canonical artist keys, unique, in the order given.
export function cleanArtistKeys(keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of keys) {
    const k = normalizeName(raw);
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export interface BrandChangeRecord {
  operation: 'rename' | 'merge' | 'organization' | 'artists' | 'logo';
  brandId: string;
  mergedFromId?: string;
  before: BrandSnapshot;
  after: BrandSnapshot;
  // Series whose brand_id moved, with the brand they came from and went to.
  seriesMoved: Array<{ slug: string; fromBrandId: string; toBrandId: string }>;
  // Brand rows removed by a merge; restored on undo.
  removedBrand?: BrandRow;
  at: string;
}

const snapshot = (b: BrandRow): BrandSnapshot => {
  const logo = logoOf(b);
  return {
    name: b.name,
    aliases: [...b.aliases],
    organizationIds: [...b.organizationIds],
    ...(artistsOf(b).length > 0 ? { artistKeys: artistsOf(b) } : {}),
    ...(logo.logoKey ? logo : {}),
  };
};

// Rename: the old name stays searchable as an alias. A name already used by another brand is refused.
export function planRename(brand: BrandRow, newName: unknown, others: readonly BrandRow[], at: string): BrandChangeRecord {
  const name = normalizeBrandName(newName);
  const clash = others.find((o) => o.id !== brand.id && brandKey(o.name) === brandKey(name));
  if (clash) throw new BrandError(`Another brand is already called "${clash.name}". Merge the two instead.`, 409);
  const aliases = cleanAliases(name, [...brand.aliases, ...(brandKey(brand.name) === brandKey(name) ? [] : [brand.name])]);
  const ak = artistsOf(brand);
  const logo = logoOf(brand);
  return {
    operation: 'rename',
    brandId: brand.id,
    before: snapshot(brand),
    after: {
      name,
      aliases,
      organizationIds: [...brand.organizationIds],
      ...(ak.length > 0 ? { artistKeys: ak } : {}),
      ...(logo.logoKey ? logo : {}),
    },
    seriesMoved: [],
    at,
  };
}

// Organizers: the brand's whole list, in order. An empty list detaches every organizer.
export function planOrganization(brand: BrandRow, organizationIds: readonly string[], at: string): BrandChangeRecord {
  const ids = cleanOrganizationIds(organizationIds);
  if (sameList(ids, brand.organizationIds)) throw new BrandError('The brand already has these organizers.');
  const ak = artistsOf(brand);
  const logo = logoOf(brand);
  return {
    operation: 'organization',
    brandId: brand.id,
    before: snapshot(brand),
    after: {
      name: brand.name,
      aliases: [...brand.aliases],
      organizationIds: ids,
      ...(ak.length > 0 ? { artistKeys: ak } : {}),
      ...(logo.logoKey ? logo : {}),
    },
    seriesMoved: [],
    at,
  };
}

// Curating/founding canonical artists: the brand's whole list, in order. An empty list detaches every artist.
export function planArtists(brand: BrandRow, artistKeys: readonly string[], at: string): BrandChangeRecord {
  const keys = cleanArtistKeys(artistKeys);
  if (sameList(keys, artistsOf(brand))) throw new BrandError('The brand already has these artists.');
  const logo = logoOf(brand);
  return {
    operation: 'artists',
    brandId: brand.id,
    before: snapshot(brand),
    after: {
      name: brand.name,
      aliases: [...brand.aliases],
      organizationIds: [...brand.organizationIds],
      artistKeys: keys,
      ...(logo.logoKey ? logo : {}),
    },
    seriesMoved: [],
    at,
  };
}

// Logo metadata update or clear (migration 0103). Previous R2 blobs stay immutable for undo.
export function planLogo(brand: BrandRow, nextLogo: LogoMeta, at: string): BrandChangeRecord {
  const cleaned = logoOf(nextLogo);
  if (sameLogo(brand, cleaned)) throw new BrandError('The brand already has this logo setting.');
  const ak = artistsOf(brand);
  return {
    operation: 'logo',
    brandId: brand.id,
    before: snapshot(brand),
    after: {
      name: brand.name,
      aliases: [...brand.aliases],
      organizationIds: [...brand.organizationIds],
      ...(ak.length > 0 ? { artistKeys: ak } : {}),
      ...cleaned,
    },
    seriesMoved: [],
    at,
  };
}

// Merge: the source's series move to the target, the source's name and aliases become
// aliases of the target, and the source row is removed. The target keeps its own
// organizers and logo (taking the source's only when it has none) and unions both artist lists.
export function planMerge(
  source: BrandRow,
  target: BrandRow,
  series: readonly SeriesLink[],
  at: string,
): BrandChangeRecord {
  if (source.id === target.id) throw new BrandError('Pick two different brands to merge.');
  const aliases = cleanAliases(target.name, [...target.aliases, source.name, ...source.aliases]);
  const organizationIds = target.organizationIds.length > 0 ? [...target.organizationIds] : [...source.organizationIds];
  const mergedArtists = cleanArtistKeys([...artistsOf(target), ...artistsOf(source)]);
  const mergedLogo = logoOf(target).logoKey ? logoOf(target) : logoOf(source);
  const srcLogo = logoOf(source);
  return {
    operation: 'merge',
    brandId: target.id,
    mergedFromId: source.id,
    before: snapshot(target),
    after: {
      name: target.name,
      aliases,
      organizationIds,
      ...(mergedArtists.length > 0 ? { artistKeys: mergedArtists } : {}),
      ...(mergedLogo.logoKey ? mergedLogo : {}),
    },
    seriesMoved: series
      .filter((s) => s.brandId === source.id)
      .map((s) => ({ slug: s.slug, fromBrandId: source.id, toBrandId: target.id })),
    removedBrand: {
      ...source,
      aliases: [...source.aliases],
      organizationIds: [...source.organizationIds],
      ...(artistsOf(source).length > 0 ? { artistKeys: artistsOf(source) } : {}),
      ...(srcLogo.logoKey ? srcLogo : {}),
    },
    at,
  };
}

export interface UndoPlan {
  // The brand the change edited, put back to its state before the change.
  restoreTarget: BrandRow;
  // The brand a merge removed, re-created from its row.
  restoreBrand: BrandRow | null;
  // Series to put back on the merged-away brand. Only series still on the target are moved back.
  relinkSeries: Array<{ slug: string; brandId: string }>;
  // Series that changed since the change; left as they are.
  skippedSeries: string[];
}

// Undo: puts back what one change did. A brand whose row no longer matches the change's
// result is refused (someone changed it since), as the Manage undo refuses changed records.
export function planUndo(
  change: BrandChangeRecord,
  currentTarget: BrandRow | null,
  series: readonly SeriesLink[],
  alreadyUndone: boolean,
): UndoPlan {
  if (alreadyUndone) throw new BrandError('That change was already undone.', 409);
  if (!currentTarget) throw new BrandError('The brand this change touched no longer exists.', 409);
  const sameAsAfter =
    currentTarget.name === change.after.name &&
    sameList(currentTarget.organizationIds, organizersOf(change.after)) &&
    sameList(artistsOf(currentTarget), artistsOf(change.after)) &&
    sameLogo(currentTarget, change.after) &&
    JSON.stringify(currentTarget.aliases) === JSON.stringify(change.after.aliases);
  if (!sameAsAfter) throw new BrandError('This brand changed after this change. Undo the later change first.', 409);

  const current = new Map(series.map((s) => [s.slug, s.brandId]));
  const relinkSeries: UndoPlan['relinkSeries'] = [];
  const skippedSeries: string[] = [];
  for (const m of change.seriesMoved) {
    if (current.get(m.slug) === m.toBrandId) relinkSeries.push({ slug: m.slug, brandId: m.fromBrandId });
    else skippedSeries.push(m.slug);
  }
  const restoreTarget: BrandRow = {
    id: change.brandId,
    name: change.before.name,
    aliases: [...change.before.aliases],
    organizationIds: organizersOf(change.before),
    artistKeys: artistsOf(change.before),
    ...logoOf(change.before),
  };
  // A brand removed before migration 0080 was stored with `organizationId`.
  const removed = change.removedBrand as (BrandRow & { organizationId?: string | null }) | undefined;
  const restoreBrand: BrandRow | null = removed
    ? {
        id: removed.id,
        name: removed.name,
        aliases: [...removed.aliases],
        organizationIds: organizersOf(removed),
        artistKeys: artistsOf(removed),
        ...logoOf(removed),
      }
    : null;
  return { restoreTarget, restoreBrand, relinkSeries, skippedSeries };
}

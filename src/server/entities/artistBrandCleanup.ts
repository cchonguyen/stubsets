// Preview & apply cleanup for artist-named brands (docs/specs/event-taxonomy-and-hierarchy.md).
// Moves tour series off artist-named brands onto event_series.artist_keys (clearing brand/brand_id and
// stripping redundant leading artist prefixes from qualifier), and removes the brand row ONLY when
// 0 series and 0 organizers remain. Every series change goes through saveSeriesLogged (undoable).
import type { BrandRow } from '../brands/plan';
import type { BrandStore } from '../brands/store';
import type { LineupStore } from '../lineup/store/types';
import type { SeriesRecord } from '../lineup/types';
import { normalizeName } from '../lineup/normalizeName';
import { stripRedundantLead } from '../../services/series';
import { saveSeriesLogged } from './canonicalManage';
import { currentBudget } from '../lineup/budget';

export interface ArtistBrandSeriesMove {
  slug: string;
  fromName: string;
  toName: string;
  fromBrand: string;
  toQualifier?: string;
  toArtistKeys: string[];
}

export interface ArtistBrandCleanupGroup {
  brandId: string;
  brandName: string;
  artistKey: string;
  artistName: string;
  removeBrand: boolean;
  keptReason?: string;
  seriesMoves: ArtistBrandSeriesMove[];
}

export interface ArtistBrandCleanupPreview {
  groups: ArtistBrandCleanupGroup[];
}

export interface ArtistBrandCleanupResult {
  seriesUpdated: number;
  brandsRemoved: number;
  remainingBrandIds: string[];
}

export function planArtistBrandCleanup(input: {
  brands: readonly BrandRow[];
  series: readonly SeriesRecord[];
  artists: ReadonlyArray<{ key: string; name: string }>;
}): ArtistBrandCleanupPreview {
  const artistByKey = new Map(input.artists.map((a) => [normalizeName(a.key), a.name]));
  const groups: ArtistBrandCleanupGroup[] = [];

  for (const b of input.brands) {
    const artistKey = normalizeName(b.name);
    const artistName = artistByKey.get(artistKey);
    if (!artistKey || !artistName) continue;

    const linked = input.series.filter(
      (s) => s.brandId === b.id || (s.brand && normalizeName(s.brand) === artistKey),
    );
    const tours = linked.filter((s) => s.kind === 'tour');
    const nonTours = linked.filter((s) => s.kind !== 'tour');
    const hasOrganizers = b.organizationIds.length > 0;

    // Nothing to move and brand is still in use by festivals or organizers.
    if (tours.length === 0 && (nonTours.length > 0 || hasOrganizers)) continue;

    const seriesMoves: ArtistBrandSeriesMove[] = tours.map((s) => {
      const rawQual = (s.qualifier?.trim() || stripRedundantLead(s.name, artistName)).trim();
      const cleaned = rawQual ? stripRedundantLead(rawQual, artistName) : '';
      const toQualifier = cleaned || undefined;
      const toArtistKeys = [...new Set([...(s.artistKeys ?? []).map(normalizeName).filter(Boolean), artistKey])];
      const toName = toQualifier ? `${artistName}: ${toQualifier}` : artistName;
      return {
        slug: s.slug,
        fromName: s.name,
        toName,
        fromBrand: s.brand ?? b.name,
        ...(toQualifier ? { toQualifier } : {}),
        toArtistKeys,
      };
    });

    const removeBrand = nonTours.length === 0 && !hasOrganizers;
    const keptReason = removeBrand
      ? undefined
      : [
          nonTours.length > 0 ? `${nonTours.length} non-tour ${nonTours.length === 1 ? 'series' : 'series'} remain` : null,
          hasOrganizers ? `${b.organizationIds.length} ${b.organizationIds.length === 1 ? 'organizer' : 'organizers'} attached` : null,
        ]
          .filter(Boolean)
          .join(', ');

    groups.push({
      brandId: b.id,
      brandName: b.name,
      artistKey,
      artistName,
      removeBrand,
      ...(keptReason ? { keptReason } : {}),
      seriesMoves,
    });
  }

  groups.sort((a, b) => a.brandName.localeCompare(b.brandName));
  return { groups };
}

export async function previewArtistBrandCleanup(
  store: LineupStore,
  brandStore: BrandStore,
): Promise<ArtistBrandCleanupPreview> {
  const [brands, series] = await Promise.all([
    brandStore.listBrands(),
    store.listSeries({ limit: 5000 }),
  ]);
  // Targeted .in('key', ...) lookup for only the brand names instead of scanning all 3,200+ canonical artists
  // (keeps preview well within Workers Free 10 ms CPU and Supabase Free egress budgets).
  const candidateKeys = [...new Set(brands.map((b) => normalizeName(b.name)).filter(Boolean))];
  const artists = candidateKeys.length > 0 ? await store.getArtists(candidateKeys) : [];
  return planArtistBrandCleanup({ brands, series, artists });
}

const budgetLeft = () => {
  const b = currentBudget();
  return b ? b.limit - b.reserve - (b.hold ?? 0) - b.used : Number.POSITIVE_INFINITY;
};

// Applies approved brandIds in budget-safe chunks. Returns any brandIds not reached in this request so the UI can resume.
export async function applyArtistBrandCleanup(
  store: LineupStore,
  brandStore: BrandStore,
  brandIds: readonly string[],
): Promise<ArtistBrandCleanupResult> {
  const wanted = [...new Set(brandIds.map((id) => id.trim()).filter(Boolean))];
  if (!wanted.length) return { seriesUpdated: 0, brandsRemoved: 0, remainingBrandIds: [] };

  const [allBrands, series] = await Promise.all([
    brandStore.listBrands(),
    store.listSeries({ limit: 5000 }),
  ]);
  const wantedSet = new Set(wanted);
  const targetBrands = allBrands.filter((b) => wantedSet.has(b.id));
  const candidateKeys = [...new Set(targetBrands.map((b) => normalizeName(b.name)).filter(Boolean))];
  const artists = candidateKeys.length > 0 ? await store.getArtists(candidateKeys) : [];
  const preview = planArtistBrandCleanup({ brands: targetBrands, series, artists });
  const byId = new Map(preview.groups.map((g) => [g.brandId, g]));

  let seriesUpdated = 0;
  let brandsRemoved = 0;
  const remainingBrandIds: string[] = [];

  for (let i = 0; i < wanted.length; i++) {
    const id = wanted[i];
    const group = byId.get(id);
    if (!group) continue;
    // Reserve ~4 calls per series move + 2 for brand removal.
    const needed = group.seriesMoves.length * 4 + (group.removeBrand ? 2 : 0);
    if (budgetLeft() < needed && (seriesUpdated > 0 || brandsRemoved > 0)) {
      remainingBrandIds.push(...wanted.slice(i));
      break;
    }

    for (const move of group.seriesMoves) {
      const existing = await store.getSeries(move.slug);
      if (!existing) continue;
      const next: SeriesRecord = { ...existing, name: move.toName, artistKeys: move.toArtistKeys };
      delete next.brand;
      delete next.brandId;
      if (move.toQualifier) next.qualifier = move.toQualifier;
      else delete next.qualifier;
      await saveSeriesLogged(store, existing, next);
      seriesUpdated++;
    }

    if (group.removeBrand) {
      await brandStore.removeBrand(group.brandId);
      brandsRemoved++;
    }
  }

  return { seriesUpdated, brandsRemoved, remainingBrandIds };
}

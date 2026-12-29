// Duplicate shared venues and their merge (plan 73.2-73.3, .spec/plans/data-hygiene.md). Owner only.
// A group is venues whose names match once a leading "The" and spacing are ignored, and whose places agree: one city
// (after "City, ST" is split) or none, and countries that agree. The kept venue is the fullest record, then the one
// with the most editions. Merging moves each edition at a dropped venue to the kept one through writeEdition (logged,
// undoable), fills that edition's empty city, state and country from the kept venue, and gives the kept venue the
// dropped venue's name as a spelling. Dropped venue rows stay (an undo points editions back at them); with their
// editions gone they no longer show as duplicates, and resolveVenue reuses the fullest record.
import type { CanonicalVenue, Edition, EditionHeader } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { normalizeName } from '../lineup/text';
import { currentBudget } from '../lineup/budget';
import { canonicalCountry } from '../events/regions';
import { writeEdition } from './editions';
import { cleanVenuePlace, fullness } from './venueResolve';
import { WRITE_COST } from './venueFill';

export const VENUE_MERGE_ACTOR = 'system:venue-merge';
const SCAN_LIMIT = 5000;

export interface VenueRef {
  id: string;
  name: string;
  city?: string;
  region?: string;
  country?: string;
  editions: number;
}

export interface VenueGroup {
  keep: VenueRef;
  drop: VenueRef[];
}

export interface VenueMergeResult {
  moved: Array<{ editionId: string; changeId: string | null }>;
  aliases: number;
  // Editions still at a dropped venue because the request budget ran out; ask again to finish.
  left: number;
}

export interface VenueMergeSyncResult extends VenueMergeResult {
  keepId: string | null;
  droppedIds: string[];
  aliasAdded: boolean;
}

const nameKey = (name: string) => normalizeName(name).replace(/^the /, '');
const cityKey = (c?: string) => normalizeName(c ?? '');

const refOf = (v: CanonicalVenue, editions: number): VenueRef => ({
  id: v.id,
  name: v.name,
  ...(v.city ? { city: v.city } : {}),
  ...(v.region ? { region: v.region } : {}),
  ...(v.country ? { country: v.country } : {}),
  editions,
});

function placesCompatible(a: CanonicalVenue, b: CanonicalVenue): boolean {
  const pa = cleanVenuePlace({ name: a.name, city: a.city, region: a.region, country: a.country });
  const pb = cleanVenuePlace({ name: b.name, city: b.city, region: b.region, country: b.country });
  const ca = cityKey(pa.city);
  const cb = cityKey(pb.city);
  if (ca && cb && ca !== cb) return false;
  const coa = pa.country ? canonicalCountry(pa.country) : '';
  const cob = pb.country ? canonicalCountry(pb.country) : '';
  if (coa && cob && coa !== cob) return false;
  return true;
}

// Groups of duplicate venues among those that hold at least one edition. When venueAliases are provided,
// also attaches 0-edition alias-bearing duplicates whose name or alias matches an active in-use venue
// in a compatible place (so stranded aliases like "red rocks" can be repointed cleanly without deleting undo rows).
export function findVenueGroups(
  venues: CanonicalVenue[],
  headers: Pick<EditionHeader, 'venueId'>[],
  venueAliases?: Array<{ venueId: string; aliasNormalized: string }>,
): VenueGroup[] {
  const counts = new Map<string, number>();
  for (const h of headers) if (h.venueId) counts.set(h.venueId, (counts.get(h.venueId) ?? 0) + 1);
  const byName = new Map<string, CanonicalVenue[]>();
  for (const v of venues) {
    if (!counts.get(v.id)) continue;
    const k = nameKey(v.name);
    if (!k) continue;
    byName.set(k, [...(byName.get(k) ?? []), v]);
  }
  const groups: VenueGroup[] = [];
  const groupByKeep = new Map<string, VenueGroup>();
  const claimed = new Set<string>();
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    const places = same.map((v) => ({ v, p: cleanVenuePlace({ name: v.name, city: v.city, region: v.region, country: v.country }) }));
    const cities = new Set(places.map((x) => x.p.city).filter((c): c is string => !!c).map(cityKey));
    const countries = new Set(places.map((x) => x.p.country).filter((c): c is string => !!c).map((c) => canonicalCountry(c)));
    // Two cities or two countries under one name are different venues, or need a person to say otherwise.
    if (cities.size > 1 || countries.size > 1) continue;
    const ranked = [...same].sort((a, b) => fullness(b) - fullness(a) || (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || a.id.localeCompare(b.id));
    const g: VenueGroup = { keep: refOf(ranked[0], counts.get(ranked[0].id) ?? 0), drop: ranked.slice(1).map((v) => refOf(v, counts.get(v.id) ?? 0)) };
    groups.push(g);
    groupByKeep.set(g.keep.id, g);
    claimed.add(g.keep.id);
    for (const d of g.drop) claimed.add(d.id);
  }

  if (venueAliases?.length) {
    const aliasesByVenue = new Map<string, Set<string>>();
    for (const row of venueAliases) {
      if (!row.venueId || !row.aliasNormalized) continue;
      let set = aliasesByVenue.get(row.venueId);
      if (!set) aliasesByVenue.set(row.venueId, (set = new Set()));
      set.add(row.aliasNormalized);
    }
    const activeVenues = venues
      .filter((v) => (counts.get(v.id) ?? 0) > 0 && !groupByKeep.size ? true : (counts.get(v.id) ?? 0) > 0)
      .filter((v) => !claimed.has(v.id) || groupByKeep.has(v.id))
      .sort((a, b) => fullness(b) - fullness(a) || (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || a.id.localeCompare(b.id));
    for (const d of venues) {
      if ((counts.get(d.id) ?? 0) > 0 || claimed.has(d.id)) continue;
      const dAliases = aliasesByVenue.get(d.id);
      if (!dAliases || dAliases.size === 0) continue;
      const dKey = nameKey(d.name);
      const keep = activeVenues.find((k) => {
        if (k.id === d.id || !placesCompatible(d, k)) return false;
        const kKey = nameKey(k.name);
        if (dKey && kKey && (dKey === kKey || (dKey.length >= 5 && ` ${kKey} `.includes(` ${dKey} `)))) return true;
        const kAliases = aliasesByVenue.get(k.id);
        if (kAliases) {
          for (const a of dAliases) if (kAliases.has(a)) return true;
        }
        return false;
      });
      if (!keep) continue;
      let g = groupByKeep.get(keep.id);
      if (!g) {
        g = { keep: refOf(keep, counts.get(keep.id) ?? 0), drop: [] };
        groups.push(g);
        groupByKeep.set(keep.id, g);
        claimed.add(keep.id);
      }
      g.drop.push(refOf(d, 0));
      claimed.add(d.id);
    }
  }
  return groups.sort((a, b) => a.keep.name.localeCompare(b.keep.name));
}

export async function planVenueMerges(store: LineupStore): Promise<VenueGroup[]> {
  const [venues, headers, venueAliases] = await Promise.all([
    store.listCanonicalVenues(),
    store.listEditionHeaders({ limit: SCAN_LIMIT }),
    store.listAllVenueAliases ? store.listAllVenueAliases() : Promise.resolve(undefined),
  ]);
  return findVenueGroups(venues, headers, venueAliases);
}

function defaultBudgetLeft(): number {
  const b = currentBudget();
  return b ? b.limit - b.reserve - b.used : Number.POSITIVE_INFINITY;
}

const blank = (s?: string | null) => !s || !s.trim();

// Moves every edition at the dropped venues to the kept venue. Any venues may be named (the owner can merge
// spellings the grouping does not catch, such as "Gorge Amph" into "The Gorge Amphitheatre").
export async function applyVenueMerge(
  store: LineupStore,
  input: { keepId: string; dropIds: string[]; actor?: string; budgetLeft?: () => number },
): Promise<VenueMergeResult> {
  const budgetLeft = input.budgetLeft ?? defaultBudgetLeft;
  const actor = input.actor ?? VENUE_MERGE_ACTOR;
  const dropIds = [...new Set(input.dropIds)].filter((id) => id && id !== input.keepId);
  if (!dropIds.length) throw new VenueMergeError('Pick at least one other venue to merge.');
  const venues = await store.listCanonicalVenues();
  const keep = venues.find((v) => v.id === input.keepId);
  if (!keep) throw new VenueMergeError('The venue to keep was not found.');
  const drops = dropIds.map((id) => venues.find((v) => v.id === id));
  if (drops.some((d) => !d)) throw new VenueMergeError('A venue to merge was not found.');
  const result: VenueMergeResult = { moved: [], aliases: 0, left: 0 };

  if (store.repointVenueAliases) {
    result.aliases += await store.repointVenueAliases(dropIds, keep.id);
  }
  for (const d of drops as CanonicalVenue[]) {
    const alias = normalizeName(d.name);
    if (alias && alias !== normalizeName(keep.name)) {
      await store.addVenueAlias(keep.id, alias);
      if (!store.repointVenueAliases) result.aliases++;
    }
  }
  // Copy non-conflicting defaultFormat / setting from dropped venues only when keep lacks them.
  if (store.updateVenueFormat) {
    const patch: { defaultFormat?: string; setting?: CanonicalVenue['setting'] } = {};
    const dropFormats = [...new Set((drops as CanonicalVenue[]).map((d) => d.defaultFormat).filter((f): f is string => Boolean(f)))];
    if (!keep.defaultFormat && dropFormats.length === 1) patch.defaultFormat = dropFormats[0];
    const dropSettings = [...new Set((drops as CanonicalVenue[]).map((d) => d.setting).filter((s): s is NonNullable<CanonicalVenue['setting']> => Boolean(s)))];
    if (!keep.setting && dropSettings.length === 1) patch.setting = dropSettings[0];
    if (Object.keys(patch).length > 0) await store.updateVenueFormat(keep.id, patch);
  }

  const place = cleanVenuePlace({ name: keep.name, city: keep.city, region: keep.region, country: keep.country });
  const dropSet = new Set(dropIds);
  const headers = (await store.listEditionHeaders({ limit: SCAN_LIMIT })).filter((h) => h.venueId && dropSet.has(h.venueId));
  for (const h of headers) {
    if (budgetLeft() < WRITE_COST) {
      result.left++;
      continue;
    }
    const headerOnly = Boolean(store.getEditionHeader && store.updateEditionHeader);
    const raw = headerOnly ? await store.getEditionHeader!(h.id) : await store.getEdition(h.id);
    const edition: Edition | null = raw ? ('performances' in raw ? (raw as Edition) : { ...raw, performances: [] }) : null;
    if (!edition || !edition.venueId || !dropSet.has(edition.venueId)) continue;
    const next: Edition = { ...edition, venueId: keep.id, updatedAt: new Date().toISOString() };
    // Only empty place fields are filled; the edition's own city, state and country are never changed.
    if (blank(edition.city) && place.city) next.city = place.city;
    if (blank(edition.region) && place.region) next.region = place.region;
    if (blank(edition.country) && place.country) next.country = place.country;
    const from = drops.find((d) => d!.id === edition.venueId)!;
    const w = await writeEdition(store, {
      edition: next,
      before: edition,
      ...(headerOnly ? { headerOnly: true } : {}),
      actor,
      reason: `Venue merge: "${from.name}" (${from.id}) into "${keep.name}" (${keep.id})`,
    });
    result.moved.push({ editionId: edition.id, changeId: w.change?.id ?? null });
  }
  return result;
}

// Owner-only sync called alongside a personal venue merge (including merging into a catalog-only venue).
// Merges any place-compatible canonical_venues rows matching `fromName` into the kept canonical venue
// (via applyVenueMerge, so edition moves are logged and undoable) and records `fromName` as a venue alias
// when safe so future captures resolve straight to the kept venue without drifting.
export async function syncCanonicalVenueMerge(
  store: LineupStore,
  input: { fromName: string; intoName: string; keepId?: string; actor?: string; budgetLeft?: () => number },
): Promise<VenueMergeSyncResult> {
  const empty: VenueMergeSyncResult = { keepId: null, droppedIds: [], moved: [], aliases: 0, left: 0, aliasAdded: false };
  const fromNorm = normalizeName(input.fromName);
  const intoNorm = normalizeName(input.intoName);
  if (!fromNorm || !intoNorm) return empty;

  const venues = await store.listCanonicalVenues();
  let keep: CanonicalVenue | undefined;
  if (input.keepId) {
    keep = venues.find((v) => v.id === input.keepId);
  }
  if (!keep) {
    const candidates = venues.filter((v) => normalizeName(v.name) === intoNorm);
    if (!candidates.length) return empty;
    if (candidates.length === 1) {
      keep = candidates[0];
    } else {
      const places = candidates.map((v) => cleanVenuePlace({ name: v.name, city: v.city, region: v.region, country: v.country }));
      const cities = new Set(places.map((p) => p.city).filter((c): c is string => !!c).map(cityKey));
      const countries = new Set(places.map((p) => p.country).filter((c): c is string => !!c).map((c) => canonicalCountry(c)));
      if (cities.size > 1 || countries.size > 1) return empty;
      const headers = await store.listEditionHeaders({ limit: SCAN_LIMIT });
      const counts = new Map<string, number>();
      for (const h of headers) if (h.venueId) counts.set(h.venueId, (counts.get(h.venueId) ?? 0) + 1);
      keep = [...candidates].sort((a, b) => fullness(b) - fullness(a) || (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0) || a.id.localeCompare(b.id))[0];
    }
  }
  if (!keep) return empty;

  const sameNameSources = venues.filter((v) => v.id !== keep.id && normalizeName(v.name) === fromNorm);
  const compatibleDrops = sameNameSources.filter((v) => placesCompatible(v, keep));
  const hasConflictingCitySource = sameNameSources.length > compatibleDrops.length;

  if (compatibleDrops.length > 0) {
    const dropIds = compatibleDrops.map((d) => d.id);
    const res = await applyVenueMerge(store, {
      keepId: keep.id,
      dropIds,
      actor: input.actor,
      budgetLeft: input.budgetLeft,
    });
    return {
      ...res,
      keepId: keep.id,
      droppedIds: dropIds,
      aliasAdded: fromNorm !== normalizeName(keep.name),
    };
  }

  if (!hasConflictingCitySource && fromNorm !== normalizeName(keep.name)) {
    await store.addVenueAlias(keep.id, fromNorm);
    return { keepId: keep.id, droppedIds: [], moved: [], aliases: 1, left: 0, aliasAdded: true };
  }

  return { keepId: keep.id, droppedIds: [], moved: [], aliases: 0, left: 0, aliasAdded: false };
}

export class VenueMergeError extends Error {
  status = 400;
}

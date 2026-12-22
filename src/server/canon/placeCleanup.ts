import { LineupStore } from '../lineup/store/types';
import { normalizeName } from '../lineup/normalizeName';
import { NORTH_AMERICA, regionCode, regionCountry, sameCountry, tidyPlace } from '../events/regions';
import { currentBudget } from '../lineup/budget';
import { writeEdition } from './editions';

export interface PlacePartsKey {
  city: string;
  region?: string;
  country?: string;
}

export interface PlaceCleanupItem {
  editionId: string;
  editionName: string;
  year: number;
  from: PlacePartsKey;
  to: PlacePartsKey;
  reason: 'normalize' | 'fill';
}

export interface PlaceCleanupPlan {
  changes: PlaceCleanupItem[];
  totalEditions: number;
}

export interface PlaceCleanupResult {
  updated: number;
  remaining: number;
  skipped: number;
}

function budgetLeft(): number {
  const b = currentBudget();
  return b ? b.limit - b.reserve - b.used : Number.POSITIVE_INFINITY;
}

const placeSignature = (p: PlacePartsKey) =>
  `${normalizeName(p.city)}|${normalizeName(p.region ?? '')}|${normalizeName(p.country ?? '')}`;

const samePlaceExact = (a: PlacePartsKey, b: PlacePartsKey) =>
  (a.city ?? '') === (b.city ?? '') && (a.region ?? '') === (b.region ?? '') && (a.country ?? '') === (b.country ?? '');

function normalizeForCleanup(p: PlacePartsKey): PlacePartsKey {
  const tidied = tidyPlace(p);
  const city = tidied.city ?? p.city;
  let region = tidied.region;
  let country = tidied.country;
  const na = !country || NORTH_AMERICA.has(normalizeName(country));
  if (region && na) {
    const code = regionCode(region);
    if (code) {
      region = code;
      if (!country && !city.includes(',')) country = regionCountry(code);
    }
  }
  return {
    city,
    ...(region ? { region } : {}),
    ...(country ? { country } : {}),
  };
}

function matchesPlaceStrictly(
  ed: { city?: string; region?: string; country?: string },
  want: PlacePartsKey,
): boolean {
  const edCity = normalizeName((ed.city ?? '').split(',')[0] ?? '');
  if (edCity !== normalizeName(want.city)) return false;
  const wantRegion = want.region?.trim() ? (regionCode(want.region) ?? normalizeName(want.region)) : '';
  const edRegion = ed.region?.trim() ? (regionCode(ed.region) ?? normalizeName(ed.region)) : '';
  if (wantRegion !== edRegion) return false;
  const wantCountry = want.country?.trim() ?? '';
  const edCountry = ed.country?.trim() ?? '';
  if (wantCountry && edCountry) return sameCountry(edCountry, wantCountry);
  return !wantCountry && !edCountry;
}

// Scans canonical edition headers and plans safe, undoable place normalization
// (ISO country codes, US/CA region codes, dropping redundant region == city)
// plus unanimous fills for partial places (e.g. "Portland" -> "Portland, OR, United States").
export async function planPlaceCleanup(store: LineupStore): Promise<PlaceCleanupPlan> {
  return planPlaceCleanupFromHeaders(await store.listEditionHeaders());
}

function planPlaceCleanupFromHeaders(headers: Awaited<ReturnType<LineupStore['listEditionHeaders']>>): PlaceCleanupPlan {
  const fullerByCity = new Map<string, Map<string, PlacePartsKey>>();

  for (const h of headers) {
    if (!h.city?.trim()) continue;
    const tidied = normalizeForCleanup({ city: h.city, region: h.region, country: h.country });
    if (!tidied.city) continue;
    if (!tidied.region && !tidied.country) continue;
    const cityKey = normalizeName(tidied.city);
    if (!cityKey) continue;
    if (!fullerByCity.has(cityKey)) fullerByCity.set(cityKey, new Map());
    const sig = placeSignature({ city: tidied.city, region: tidied.region, country: tidied.country });
    if (!fullerByCity.get(cityKey)!.has(sig)) {
      fullerByCity.get(cityKey)!.set(sig, {
        city: tidied.city,
        ...(tidied.region ? { region: tidied.region } : {}),
        ...(tidied.country ? { country: tidied.country } : {}),
      });
    }
  }

  const changes: PlaceCleanupItem[] = [];
  for (const h of headers) {
    if (!h.city?.trim()) continue;
    const from: PlacePartsKey = {
      city: h.city,
      ...(h.region ? { region: h.region } : {}),
      ...(h.country ? { country: h.country } : {}),
    };
    let target = normalizeForCleanup(from);
    let reason: 'normalize' | 'fill' = 'normalize';

    // When missing region or country, fill only if fuller editions for the same
    // city (and matching country/region when present) unanimously agree on one fuller form.
    if (!target.region || !target.country) {
      const candidates = [...(fullerByCity.get(normalizeName(target.city))?.values() ?? [])].filter((c) => {
        if (target.country && (!c.country || !sameCountry(c.country, target.country))) return false;
        if (target.region && (!c.region || normalizeName(c.region) !== normalizeName(target.region))) return false;
        const moreComplete = (!target.region && Boolean(c.region)) || (!target.country && Boolean(c.country));
        return moreComplete;
      });
      if (candidates.length === 1) {
        target = candidates[0];
        reason = 'fill';
      }
    }

    if (!samePlaceExact(from, target)) {
      changes.push({
        editionId: h.id,
        editionName: h.name,
        year: h.year,
        from,
        to: target,
        reason,
      });
    }
  }

  return { changes, totalEditions: headers.length };
}

export async function applyPlaceCleanup(
  store: LineupStore,
  editionIds?: string[],
): Promise<PlaceCleanupResult> {
  const headers = await store.listEditionHeaders();
  const byId = new Map(headers.map((h) => [h.id, h]));
  const plan = planPlaceCleanupFromHeaders(headers);
  const want = editionIds?.length ? new Set(editionIds) : null;
  const items = want ? plan.changes.filter((c) => want.has(c.editionId)) : plan.changes;

  let updated = 0;
  let skipped = 0;
  let remaining = 0;

  for (let i = 0; i < items.length; i++) {
    if (budgetLeft() < 4) {
      remaining = items.length - i;
      break;
    }
    const item = items[i];
    const header = byId.get(item.editionId);
    if (!header) {
      skipped += 1;
      continue;
    }
    await writeEdition(store, {
      headerOnly: true,
      before: header,
      actor: 'owner',
      reason: item.reason === 'fill' ? 'Place cleanup (fill)' : 'Place cleanup (normalize)',
      edition: {
        ...header,
        performances: [],
        city: item.to.city,
        region: item.to.region,
        country: item.to.country,
      },
    });
    updated += 1;
  }

  return { updated, remaining, skipped };
}

export async function applyPlaceMerge(
  store: LineupStore,
  from: PlacePartsKey,
  into: PlacePartsKey,
): Promise<PlaceCleanupResult> {
  if (!into.city.trim()) throw new Error('Target place city is required.');
  const target = normalizeForCleanup({
    city: into.city.trim(),
    region: into.region?.trim() || undefined,
    country: into.country?.trim() || undefined,
  });

  const headers = await store.listEditionHeaders();
  const matches = headers.filter((h) => matchesPlaceStrictly(h, from));

  let updated = 0;
  let skipped = 0;
  let remaining = 0;

  for (let i = 0; i < matches.length; i++) {
    if (budgetLeft() < 4) {
      remaining = matches.length - i;
      break;
    }
    const header = matches[i];
    if (
      samePlaceExact(
        {
          city: header.city ?? '',
          ...(header.region ? { region: header.region } : {}),
          ...(header.country ? { country: header.country } : {}),
        },
        target,
      )
    ) {
      skipped += 1;
      continue;
    }
    await writeEdition(store, {
      headerOnly: true,
      before: header,
      actor: 'owner',
      reason: 'Place merge',
      edition: {
        ...header,
        performances: [],
        city: target.city,
        region: target.region,
        country: target.country,
      },
    });
    updated += 1;
  }

  return { updated, remaining, skipped };
}

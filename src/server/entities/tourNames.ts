// Rename tour nights to "<tour> – <city>" (docs/specs/tour-names.md). Only names the app made are replaced; a name
// with its own words is listed and kept. Each rename goes through writeEdition (logged, undoable).
import type { Edition, EditionHeader, SeriesRecord } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { writeEdition } from '../canon/editions';
import { WRITE_COST } from '../canon/venueFill';
import { currentBudget } from '../lineup/budget';
import { isMadeNightName, tourNightName } from '../tours/nightName';
import { normalizeName } from '../lineup/normalizeName';

export const TOUR_RENAME_ACTOR = 'system:tour-names';

export interface TourNightRename {
  id: string;
  seriesSlug: string;
  seriesName: string;
  date?: string;
  from: string;
  to: string;
}

export interface TourNightPlan {
  renames: TourNightRename[];
  // Names somebody typed with their own words: kept, listed so the owner can rename them by hand.
  kept: TourNightRename[];
}

// A tour series that names only the artist ("Martin Garrix", "Hardwell") has no tour words to give its nights:
// "Martin Garrix – Las Vegas" would only lose the venue. Such a series has a brand and no qualifier, or no brand
// and a night named "<series name> at <venue>" (the tour import's "<artist> at <venue>"). CTRL ESCAPE, whose
// nights read "John Summit at …", is a tour.
export function artistOnlySlugs(series: SeriesRecord[], headers: EditionHeader[]): Set<string> {
  const out = new Set<string>();
  for (const s of series) {
    if (s.kind !== 'tour' || s.qualifier?.trim()) continue;
    if (s.brand?.trim() || (s.artistKeys && s.artistKeys.length > 0)) {
      out.add(s.slug);
      continue;
    }
    const name = normalizeName(s.name);
    if (name && headers.some((h) => h.seriesSlug === s.slug && normalizeName(h.name ?? '').startsWith(`${name} at `))) out.add(s.slug);
  }
  return out;
}

export function planTourNightRenames(series: SeriesRecord[], headers: EditionHeader[]): TourNightPlan {
  const artistOnly = artistOnlySlugs(series, headers);
  const tours = new Map(series.filter((s) => s.kind === 'tour' && !artistOnly.has(s.slug)).map((s) => [s.slug, s]));
  const siblingsBySeries = new Map<string, EditionHeader[]>();
  for (const h of headers) {
    if (!h.seriesSlug || h.status === 'draft' || !tours.has(h.seriesSlug)) continue;
    siblingsBySeries.set(h.seriesSlug, [...(siblingsBySeries.get(h.seriesSlug) ?? []), h]);
  }
  const plan: TourNightPlan = { renames: [], kept: [] };
  for (const h of headers) {
    const s = h.seriesSlug ? tours.get(h.seriesSlug) : undefined;
    if (!s || h.status === 'draft') continue;
    const to = tourNightName(s, h, siblingsBySeries.get(s.slug));
    if (h.name === to) continue;
    const item: TourNightRename = { id: h.id, seriesSlug: s.slug, seriesName: s.name, ...(h.startDate ? { date: h.startDate } : {}), from: h.name, to };
    const seriesNames = [s.name, s.brand ?? '', s.qualifier ?? '', ...(s.aliases ?? [])].filter(Boolean);
    if (isMadeNightName(h.name, { actNames: [], venue: h.venue, city: h.city, seriesNames })) plan.renames.push(item);
    else plan.kept.push(item);
  }
  const order = (a: TourNightRename, b: TourNightRename) => a.seriesName.localeCompare(b.seriesName) || (a.date ?? '').localeCompare(b.date ?? '');
  plan.renames.sort(order);
  plan.kept.sort(order);
  return plan;
}

// Store calls: series 1, headers 1. PostgREST returns at most 1,000 rows a read (430 editions live, 2026-12-15).
export async function tourNightRenames(store: LineupStore): Promise<TourNightPlan> {
  const [series, headers] = await Promise.all([store.listSeries({ limit: 1000 }), store.listEditionHeaders({ limit: 1000 })]);
  return planTourNightRenames(series, headers);
}

const RENAME_COST = 1 + WRITE_COST;

const budgetLeft = () => {
  const b = currentBudget();
  return b ? b.limit - b.reserve - (b.hold ?? 0) - b.used : Number.POSITIVE_INFINITY;
};

export interface TourRenameResult {
  renamed: Array<{ editionId: string; from: string; to: string; changeId: string | null }>;
  kept: TourNightRename[];
  // Not reached inside this request's budget: press again.
  left: number;
}

export async function renameTourNights(store: LineupStore): Promise<TourRenameResult> {
  const plan = await tourNightRenames(store);
  const result: TourRenameResult = { renamed: [], kept: plan.kept, left: 0 };
  for (const item of plan.renames) {
    if (budgetLeft() < RENAME_COST) {
      result.left++;
      continue;
    }
    const headerOnly = Boolean(store.getEditionHeader && store.updateEditionHeader);
    const raw = headerOnly ? await store.getEditionHeader!(item.id) : await store.getEdition(item.id);
    const full: Edition | null = raw ? ('performances' in raw ? (raw as Edition) : { ...raw, performances: [] }) : null;
    if (!full || full.name !== item.from) continue;
    const w = await writeEdition(store, {
      edition: { ...full, name: item.to, updatedAt: new Date().toISOString() },
      before: full,
      ...(headerOnly ? { headerOnly: true } : {}),
      actor: TOUR_RENAME_ACTOR,
      reason: 'tour night named after the tour (Tour names)',
    });
    result.renamed.push({ editionId: full.id, from: item.from, to: item.to, changeId: w.change?.id ?? null });
  }
  return result;
}

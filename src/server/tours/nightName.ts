// Tour night names (docs/specs/tour-names.md & docs/specs/event-taxonomy-and-hierarchy.md):
// A stop on a tour is named "<tour> – <stop>", where <stop> is derived from the city (or venue):
// - 1 stop in that city -> "Seattle"
// - 2+ stops in that city (ordered by startDate) -> "Los Angeles Day 1", "Los Angeles Day 2"
// - Afterparty format ("afterparty") sits in its own bucket so it never inflates the main show's Day N count:
//   "Los Angeles Afterparty" (or "Los Angeles Day 1 Afterparty" / "Los Angeles Day 2 Afterparty" if 2+ afterparties).
import { normalizeName } from '../lineup/normalizeName';

export const NIGHT_SEPARATOR = ' – ';

type SeriesLike = { name: string; brand?: string | null; qualifier?: string | null; artistKeys?: string[] | null };
export type NightLike = {
  id?: string;
  city?: string | null;
  venue?: string | null;
  startDate?: string | null;
  format?: string | null;
  cancelled?: boolean | null;
};

export function tourWords(series: SeriesLike): string {
  const qualifier = series.qualifier?.trim();
  if (qualifier && (series.brand?.trim() || (series.artistKeys && series.artistKeys.length > 0))) return qualifier;
  return series.name.trim();
}

// "Los Angeles, CA" keeps only "Los Angeles": the state is stored on the edition already.
function bareCity(city: string | null | undefined): string {
  return (city ?? '').split(',')[0]?.trim() ?? '';
}

function basePlaceOf(night: NightLike): string {
  return bareCity(night.city) || night.venue?.trim() || '';
}

const isAfterparty = (night: NightLike): boolean => night.format === 'afterparty';

const stopOrder = (a: NightLike, b: NightLike): number =>
  (a.startDate ?? '9999-99-99').localeCompare(b.startDate ?? '9999-99-99') || (a.id ?? '').localeCompare(b.id ?? '');

// Concise stop label for a tour edition ("Seattle", "Los Angeles Day 2", "Los Angeles Afterparty").
// Pass sibling editions from the same tour series to number multi-stop cities deterministically.
export function tourStopLabel(night: NightLike, siblings?: readonly NightLike[]): string {
  const place = basePlaceOf(night);
  if (!place) return '';
  const after = isAfterparty(night);
  const placeKey = normalizeName(place);

  if (siblings && siblings.length > 1) {
    const bucket = siblings
      .filter((s) => !s.cancelled && isAfterparty(s) === after && normalizeName(basePlaceOf(s)) === placeKey)
      .sort(stopOrder);
    if (bucket.length >= 2) {
      const idx = night.id
        ? bucket.findIndex((s) => s.id === night.id)
        : bucket.findIndex((s) => (s.startDate ?? '') === (night.startDate ?? '') && (s.venue ?? '') === (night.venue ?? ''));
      if (idx >= 0) {
        return after ? `${place} Day ${idx + 1} Afterparty` : `${place} Day ${idx + 1}`;
      }
    }
  }
  return after ? `${place} Afterparty` : place;
}

export function tourNightName(series: SeriesLike, night: NightLike, siblings?: readonly NightLike[]): string {
  const tour = tourWords(series);
  const stop = tourStopLabel(night, siblings);
  return stop ? `${tour}${NIGHT_SEPARATOR}${stop}` : tour;
}

// Whether a night's stored name is one the app made, so it may be replaced by the rule. A name somebody typed
// with its own words ("I Love My Computer and It Loves Me - 2nd Show") is kept.
export function isMadeNightName(
  name: string,
  ctx: { actNames: string[]; venue?: string | null; city?: string | null; seriesNames: string[] },
): boolean {
  const n = normalizeName(name);
  if (!n) return true;
  const plain = [...ctx.actNames, ...ctx.seriesNames].map(normalizeName).filter(Boolean);
  if (plain.includes(n)) return true;
  // "<anyone> at <this venue>": the tour import's old pattern, whichever act it put first.
  const venue = normalizeName(ctx.venue ?? '');
  if (venue && n.endsWith(` at ${venue}`) && n.length > venue.length + 4) return true;
  // An older "<tour> – <place>" (with optional "Day N" / "Afterparty") of this night, under any of the series' names.
  const places = [bareCity(ctx.city), ctx.venue ?? ''].map(normalizeName).filter(Boolean);
  return ctx.seriesNames.some((s) => {
    const sk = normalizeName(s);
    if (!sk) return false;
    return places.some((p) => {
      const base = normalizeName(`${sk} ${p}`);
      if (n === base) return true;
      if (!n.startsWith(`${base} `)) return false;
      const tail = n.slice(base.length).trim();
      return /^(?:day \d+|afterparty|day \d+ afterparty)$/.test(tail);
    });
  });
}

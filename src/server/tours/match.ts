// Matching what people type to tour stops (docs/specs/tour-ingestion-v1.md, "Feature 2: Lookup").
// Pure: the file store runs this directly; Supabase runs the same rules in tour_suggest (migration 0065).
// A draft is never offered. A name or place never links by itself: the caller decides what to do with candidates.
import { normalizeName } from '../lineup/normalizeName';
import type { EditionWeekend } from '../lineup/types';
import { editionCoversDate } from '../canon/match';
import { wordSimilarity } from './names';

export const TOUR_PLACE_THRESHOLD = 0.6;

export interface TourEditionInput {
  id: string;
  name: string;
  seriesSlug?: string;
  status: string;
  startDate?: string;
  endDate?: string;
  weekends?: EditionWeekend[];
  venue?: string;
  venueAliases?: string[];
  city?: string;
  region?: string;
  country?: string;
  subjectKey?: string;
  cancelled?: boolean;
  // Keys of the acts on the edition (performances.artist_key).
  artistKeys?: string[];
}

export interface TourStopQuery {
  artistKeys: string[];
  // Place text as typed, with a leading "the" already removed by the caller.
  place: string;
  // An exact date, or a year.
  startDate?: string;
  year?: number;
  exclude: string[];
  limit: number;
}

export interface TourStopCandidate {
  editionId: string;
  name: string;
  seriesSlug?: string;
  startDate?: string;
  endDate?: string;
  venue?: string;
  city?: string;
  region?: string;
  country?: string;
  subjectKey?: string;
  placeScore: number;
}

// The place text as the lookup compares it: normalized, with a leading "the" dropped.
// A dangling connector left by the date strip ("the Shrine in") is not part of the place.
export function placeKey(place: string): string {
  return normalizeName(place)
    .replace(/^the\s+/, '')
    .replace(/\s+(?:in|at|on)$/, '')
    .trim();
}

// The day before and after an exact date, for the "one day either side" choices (never an automatic link).
export function adjacentDates(date: string): string[] {
  const out: string[] = [];
  for (const delta of [-1, 1]) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + delta);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

function dateMatches(e: TourEditionInput, q: TourStopQuery): boolean {
  if (q.startDate) {
    if (e.startDate === q.startDate) return true;
    return editionCoversDate({ startDate: e.startDate, endDate: e.endDate, weekends: e.weekends }, q.startDate).matched;
  }
  if (q.year) {
    return Boolean(e.startDate && e.startDate.startsWith(`${q.year}-`));
  }
  return false;
}

// Editions that are a stop of this artist at this place on this date (or in this year), best place match first.
export function tourStopCandidates(editions: TourEditionInput[], q: TourStopQuery): TourStopCandidate[] {
  const keys = new Set(q.artistKeys);
  const place = placeKey(q.place);
  if (!place || keys.size === 0) return [];
  const exclude = new Set(q.exclude);
  const out: TourStopCandidate[] = [];
  for (const e of editions) {
    if (e.status === 'draft' || e.cancelled || exclude.has(e.id)) continue;
    const artistHit = (e.subjectKey !== undefined && keys.has(e.subjectKey)) || (e.artistKeys ?? []).some((k) => keys.has(k));
    if (!artistHit) continue;
    if (!dateMatches(e, q)) continue;
    const scores = [
      wordSimilarity(place, e.venue ?? ''),
      wordSimilarity(place, e.city ?? ''),
      wordSimilarity(place, e.name),
      ...(e.venueAliases ?? []).map((a) => wordSimilarity(place, a)),
    ];
    const placeScore = Math.max(...scores);
    if (placeScore < TOUR_PLACE_THRESHOLD) continue;
    out.push({
      editionId: e.id,
      name: e.name,
      ...(e.seriesSlug ? { seriesSlug: e.seriesSlug } : {}),
      ...(e.startDate ? { startDate: e.startDate } : {}),
      ...(e.endDate ? { endDate: e.endDate } : {}),
      ...(e.venue ? { venue: e.venue } : {}),
      ...(e.city ? { city: e.city } : {}),
      ...(e.region ? { region: e.region } : {}),
      ...(e.country ? { country: e.country } : {}),
      ...(e.subjectKey ? { subjectKey: e.subjectKey } : {}),
      placeScore: Math.round(placeScore * 1000) / 1000,
    });
  }
  out.sort((a, b) => b.placeScore - a.placeScore || (a.startDate ?? '').localeCompare(b.startDate ?? '') || a.editionId.localeCompare(b.editionId));
  return out.slice(0, Math.max(1, q.limit));
}

// Splits "<artist> at|in|@ <place>" at the last separator, whole words only. Null when there is no separator.
export function splitArtistAndPlace(text: string): { artist: string; place: string } | null {
  const m = text.trim().match(/^(.*)\s(?:at|in|@)\s(.*)$/i) ?? text.trim().match(/^(.*?)@(.*)$/);
  if (!m) return null;
  const artist = m[1].trim();
  const place = m[2].trim();
  return artist && place ? { artist, place } : null;
}

// What Enter does with the tour stops a typed line matched (docs/specs/tour-ingestion-v1.md, "What happens on Enter").
// none: save as today. link: one stop, linked at once. choose: several stops, the person picks (no link).
export function enterTourOutcome(stops: TourStopCandidate[]): 'none' | 'link' | 'choose' {
  if (stops.length === 0) return 'none';
  return stops.length === 1 ? 'link' : 'choose';
}

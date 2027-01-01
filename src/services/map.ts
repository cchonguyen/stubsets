import type { LoggedEvent } from '../server/events/types';
import type { CityPoint } from '../server/events/place';
import { cityWithRegion, regionCountry } from '../server/events/regions';
import { eventScale, type LineupFacts } from '../server/events/scale';
import { eventYear } from './format';

// The Map view: your events grouped by the city you stored, placed with the
// geocoder's point for that city. Display only; nothing here is stored.

export type Points = Record<string, CityPoint | null>; // placeKey -> point, null = not found

// "Las Vegas, NV|United States": the city with its state, and the country.
export function placeKey(e: Pick<LoggedEvent, 'city' | 'region' | 'country'>): string | null {
  const city = cityWithRegion(e.city, e.region);
  return city ? `${city}|${e.country?.trim() ?? ''}` : null;
}

export function placeQuery(key: string): { city: string; country?: string } {
  const [city, country] = key.split('|');
  return { city, country: country || undefined };
}

export interface MapPlace {
  key: string;
  city: string;
  point: CityPoint;
  events: LoggedEvent[]; // newest first
}

export interface MapData {
  places: MapPlace[]; // most events first
  noCity: number; // events without a city
  notFound: LoggedEvent[]; // the city could not be placed
  pending: number; // events whose city is still being looked up
}

export function mapData(events: LoggedEvent[], points: Points): MapData {
  const groups = new Map<string, MapPlace>();
  const out: MapData = { places: [], noCity: 0, notFound: [], pending: 0 };
  for (const e of events) {
    const key = placeKey(e);
    if (!key) out.noCity += 1;
    else if (!(key in points)) out.pending += 1;
    else if (points[key] === null) out.notFound.push(e);
    else {
      const g = groups.get(key) ?? { key, city: cityWithRegion(e.city, e.region)!, point: points[key]!, events: [] };
      g.events.push(e);
      groups.set(key, g);
    }
  }
  const when = (e: LoggedEvent) => e.startDate ?? (e.year ? String(e.year) : '');
  out.places = [...groups.values()]
    .map((g) => ({ ...g, events: [...g.events].sort((a, b) => when(b).localeCompare(when(a))) }))
    .sort((a, b) => b.events.length - a.events.length || a.city.localeCompare(b.city));
  return out;
}

// Cities, states or provinces, and countries, from what you stored: the
// event's country, or the part after the comma ("Austin, TX", "Paris, France").
export interface Travel {
  cities: number;
  regions: number;
  countries: number;
}

export function travel(places: MapPlace[]): Travel {
  const regions = new Set<string>();
  const countries = new Set<string>();
  for (const p of places) {
    const suffix = p.city.split(',').slice(1).join(',').trim();
    const code = /^[A-Z]{2}$/.test(suffix) ? suffix : undefined;
    const fromCode = code ? regionCountry(code) : undefined;
    if (fromCode) regions.add(code!);
    const stored = p.events.map((e) => e.country?.trim()).find(Boolean);
    const country = fromCode ?? stored ?? (suffix && !code ? suffix : undefined);
    if (country) countries.add(country.toLowerCase() === 'usa' || country.toLowerCase() === 'us' ? 'United States' : country);
  }
  return { cities: places.length, regions: regions.size, countries: countries.size };
}

// Every time you saw an act, oldest first, where the city is on the map.
export interface TrailStop {
  event: LoggedEvent;
  point: CityPoint;
}

export function trail(events: LoggedEvent[], artistKey: string, points: Points): TrailStop[] {
  return events
    .filter((e) => e.seen.some((s) => s.key === artistKey))
    .flatMap((e) => {
      const key = placeKey(e);
      const point = key ? points[key] : null;
      return point ? [{ event: e, point }] : [];
    })
    .sort((a, b) => (a.event.startDate ?? String(eventYear(a.event) ?? '')).localeCompare(b.event.startDate ?? String(eventYear(b.event) ?? '')));
}

// The years to step through when playing the map, oldest first.
export function playbackYears(events: LoggedEvent[]): number[] {
  return [...new Set(events.map(eventYear).filter((y): y is number => y !== null))].sort((a, b) => a - b);
}

// Great-circle distance in statute miles (haversine, Earth radius 3958.8 mi).
export function distanceMiles(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export type PlaceTone = 'concert' | 'festival' | 'mixed';

export interface PlaceSummary {
  concerts: number;
  festivals: number;
  other: number;
  tone: PlaceTone;
  venues: Array<{ name: string; count: number }>;
  distinctActs: number;
  firstYear: number | null;
  lastYear: number | null;
}

// Breakdown for one mapped city: concert vs festival balance, venues, seen acts, and year span.
export function placeSummary(place: MapPlace, editions: Record<string, LineupFacts> = {}): PlaceSummary {
  let concerts = 0;
  let festivals = 0;
  let other = 0;
  const venueCounts = new Map<string, { name: string; count: number }>();
  const acts = new Set<string>();
  let firstYear: number | null = null;
  let lastYear: number | null = null;

  for (const e of place.events) {
    const kind = eventScale(e, e.editionId ? editions[e.editionId] : undefined).kind;
    if (kind === 'festival') festivals += 1;
    else if (kind === 'concert') concerts += 1;
    else other += 1;

    const venue = e.venue?.trim();
    if (venue) {
      const k = venue.toLowerCase();
      const prev = venueCounts.get(k);
      if (prev) {
        prev.count += 1;
        if (prev.name === prev.name.toLowerCase() && venue !== venue.toLowerCase()) prev.name = venue;
      } else venueCounts.set(k, { name: venue, count: 1 });
    }
    for (const s of e.seen) acts.add(s.key);
    const y = eventYear(e);
    if (y !== null) {
      if (firstYear === null || y < firstYear) firstYear = y;
      if (lastYear === null || y > lastYear) lastYear = y;
    }
  }

  const tone: PlaceTone = festivals > 0 && (concerts > 0 || other > 0) ? 'mixed' : festivals > 0 ? 'festival' : 'concert';
  const venues = [...venueCounts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { concerts, festivals, other, tone, venues, distinctActs: acts.size, firstYear, lastYear };
}

export interface TravelReach {
  homeBase?: { key: string; city: string; events: number };
  furthest?: { key: string; city: string; miles: number };
}

// Home base (most-visited city) and furthest mapped show from it, when at least 25 miles away.
export function travelReach(places: MapPlace[]): TravelReach {
  if (!places.length) return {};
  const home = places[0];
  const homeBase = { key: home.key, city: home.city, events: home.events.length };
  let furthest: TravelReach['furthest'];
  for (let i = 1; i < places.length; i++) {
    const p = places[i];
    const miles = Math.round(distanceMiles(home.point, p.point));
    if (miles >= 25 && (!furthest || miles > furthest.miles)) {
      furthest = { key: p.key, city: p.city, miles };
    }
  }
  return { homeBase, furthest };
}

// Smooth great-circle arc between two [lat, lon] points with continuous longitude unwrapping
// so trans-oceanic artist trails curve cleanly without jumping across the antimeridian.
export function geodesicArc(a: [number, number], b: [number, number], steps = 24): Array<[number, number]> {
  const miles = distanceMiles({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
  if (miles < 15 || steps < 2) return [a, b];
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const toVec = ([lat, lon]: [number, number]): [number, number, number] => {
    const phi = toRad(lat);
    const lam = toRad(lon);
    return [Math.cos(phi) * Math.cos(lam), Math.cos(phi) * Math.sin(lam), Math.sin(phi)];
  };
  const va = toVec(a);
  const vb = toVec(b);
  const dot = Math.max(-1, Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]));
  const omega = Math.acos(dot);
  if (omega < 1e-4 || Math.abs(Math.PI - omega) < 1e-4) return [a, b];
  const sinOmega = Math.sin(omega);

  const pts: Array<[number, number]> = [];
  let prevLon = a[1];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ka = Math.sin((1 - t) * omega) / sinOmega;
    const kb = Math.sin(t * omega) / sinOmega;
    const x = ka * va[0] + kb * vb[0];
    const y = ka * va[1] + kb * vb[1];
    const z = ka * va[2] + kb * vb[2];
    const lat = toDeg(Math.atan2(z, Math.hypot(x, y)));
    let lon = toDeg(Math.atan2(y, x));
    if (i > 0) {
      while (lon - prevLon > 180) lon -= 360;
      while (lon - prevLon < -180) lon += 360;
    }
    prevLon = lon;
    pts.push([lat, lon]);
  }
  return pts;
}

export interface TrailLeg {
  stop: TrailStop;
  legMiles: number | null;
}

export interface TrailSummary {
  legs: TrailLeg[];
  totalMiles: number;
  distinctCities: number;
}

export function trailSummary(stops: TrailStop[]): TrailSummary {
  const cities = new Set<string>();
  let totalMiles = 0;
  const legs: TrailLeg[] = stops.map((stop, i) => {
    const k = placeKey(stop.event);
    if (k) cities.add(k);
    if (i === 0) return { stop, legMiles: null };
    const d = Math.round(distanceMiles(stops[i - 1].point, stop.point));
    if (d < 1) return { stop, legMiles: null };
    totalMiles += d;
    return { stop, legMiles: d };
  });
  return { legs, totalMiles, distinctCities: cities.size };
}

export interface YearBucket {
  year: number;
  count: number;
  festivals: number;
  concerts: number;
}

// Per-year event counts for the interactive Map Year Scrubber, oldest first.
export function yearBuckets(events: LoggedEvent[], editions: Record<string, LineupFacts> = {}): YearBucket[] {
  const map = new Map<number, YearBucket>();
  for (const e of events) {
    const y = eventYear(e);
    if (y === null) continue;
    const b = map.get(y) ?? { year: y, count: 0, festivals: 0, concerts: 0 };
    b.count += 1;
    const kind = eventScale(e, e.editionId ? editions[e.editionId] : undefined).kind;
    if (kind === 'festival') b.festivals += 1;
    else if (kind === 'concert') b.concerts += 1;
    map.set(y, b);
  }
  return [...map.values()].sort((a, b) => a.year - b.year);
}

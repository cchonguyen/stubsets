import type { LoggedEvent } from '../server/events/types';
import { attendanceOf, wentTo } from '../server/events/attendance';
import type { ArtistGenres } from '../server/events/genreTypes';
import { genreKey } from '../server/events/genreVocabulary';
import { milestoneCounts } from './milestones';
import { isSideEventFormat } from '../shared/formats';
import { eventTitle } from './series';

// Pure browser-side maths for the Lately card's spotlight panel (docs/specs/spotlight-panel.md).
// Never reads the system clock: `today` (YYYY-MM-DD) is always passed in.

export const COMING_UP_LINE_LIMIT = 3;
export const COMING_UP_GENRE_LIMIT = 3;

const pad = (n: number): string => String(n).padStart(2, '0');

// Same rules as genreInsights.ts (not exported there): sort key and display date.
function eventSortDate(e: Pick<LoggedEvent, 'startDate' | 'year' | 'month'>): string | null {
  if (e.startDate) return e.startDate;
  if (e.year && e.month) return `${e.year}-${pad(e.month)}-01`;
  if (e.year) return `${e.year}-01-01`;
  return null;
}

function eventDisplayDate(e: Pick<LoggedEvent, 'startDate' | 'year' | 'month'>): string | null {
  if (e.startDate) return e.startDate;
  if (e.year && e.month) return `${e.year}-${pad(e.month)}`;
  if (e.year) return String(e.year);
  return null;
}

export interface ComingUpEventLine {
  eventId: string;
  eventName: string;
  date: string;
  venue?: string;
  acts: string[];
  genres: string[];
  moreGenres: number;
}

export interface TourFollowerHighlight {
  series: string;
  stops: number;
  cities: string[];
}

export type SpotlightCard =
  | { kind: 'comingUp'; items: ComingUpEventLine[] }
  | { kind: 'onThisDay'; items: OnThisDayItem[] }
  | { kind: 'streakOrGap'; data: StreakOrGap }
  | { kind: 'mostSeen'; data: MostSeenThisYear }
  | { kind: 'tourFollower'; data: TourFollowerHighlight }
  | { kind: 'nextMilestone'; data: NextMilestone };

export const ON_THIS_DAY_LIMIT = 3;
export const STREAK_MIN_MONTHS = 3;

export interface OnThisDayItem {
  eventId: string;
  eventName: string;
  venue?: string;
  date: string;
  yearsAgo: number;
  acts: string[];
}

export type StreakOrGap =
  | { kind: 'streak'; months: number; fromMonth: string }
  | { kind: 'gap'; days: number; lastEventId: string; lastEventName: string; lastDate: string };

// Went events only. Same month-day rule as onThisDay in services/home.ts.
export function onThisDayCard(events: LoggedEvent[], today: string): { items: OnThisDayItem[] } | null {
  const todayYear = Number(today.slice(0, 4));
  const monthDay = today.slice(5);
  const matches = wentTo(events, today).filter(
    (e): e is LoggedEvent & { startDate: string } =>
      Boolean(e.startDate) && e.startDate!.slice(5) === monthDay && Number(e.startDate!.slice(0, 4)) < todayYear,
  );
  matches.sort((a, b) => b.startDate.localeCompare(a.startDate));
  const items: OnThisDayItem[] = matches.slice(0, ON_THIS_DAY_LIMIT).map((e) => ({
    eventId: e.id,
    eventName: eventTitle(e),
    venue: e.venue || undefined,
    date: e.startDate,
    yearsAgo: todayYear - Number(e.startDate.slice(0, 4)),
    acts: e.seen.map((s) => s.name),
  }));
  return items.length > 0 ? { items } : null;
}

const previousMonth = (key: string): string => {
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
};

// Streak of consecutive months with a show, ending this month or last month.
// Otherwise a gap since the most recent dated went event.
export function streakOrGap(events: LoggedEvent[], today: string): StreakOrGap | null {
  const went = wentTo(events, today);

  const shows = new Set<string>();
  for (const e of went) {
    if (e.startDate) shows.add(e.startDate.slice(0, 7));
    else if (e.year && e.month) shows.add(`${e.year}-${pad(e.month)}`);
  }

  const current = today.slice(0, 7);
  const end = shows.has(current) ? current : shows.has(previousMonth(current)) ? previousMonth(current) : null;
  if (end) {
    let months = 0;
    let fromMonth = end;
    for (let k = end; shows.has(k); k = previousMonth(k)) {
      months += 1;
      fromMonth = k;
    }
    if (months >= STREAK_MIN_MONTHS) return { kind: 'streak', months, fromMonth };
  }

  const dated = went
    .filter((e): e is LoggedEvent & { startDate: string } => Boolean(e.startDate) && e.startDate! <= today)
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
  const last = dated[0];
  if (!last) return null;
  const days = Math.round(
    (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${last.startDate}T00:00:00Z`)) / 86_400_000,
  );
  return { kind: 'gap', days, lastEventId: last.id, lastEventName: eventTitle(last), lastDate: last.startDate };
}

export interface MostSeenEntry {
  key: string;
  name: string;
  count: number;
}

export interface MostSeenThisYear {
  year: number;
  top: MostSeenEntry;
  runnerUp?: MostSeenEntry;
}

// Went events in the current calendar year only. Each act counts once per event.
// Null unless the top act has 2+ shows. Runner-up only when it has 2+ shows.
export function mostSeenThisYear(events: LoggedEvent[], today: string): MostSeenThisYear | null {
  const year = Number(today.slice(0, 4));
  const counts = new Map<string, MostSeenEntry>();
  for (const e of wentTo(events, today)) {
    const eventYear = e.startDate ? Number(e.startDate.slice(0, 4)) : e.year;
    if (eventYear !== year) continue;
    const seenInEvent = new Set<string>();
    for (const s of e.seen) {
      if (seenInEvent.has(s.key)) continue;
      seenInEvent.add(s.key);
      const existing = counts.get(s.key);
      if (existing) existing.count += 1;
      else counts.set(s.key, { key: s.key, name: s.name, count: 1 });
    }
  }
  const ranked = [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const top = ranked[0];
  if (!top || top.count < 2) return null;
  const second = ranked[1];
  return { year, top, runnerUp: second && second.count >= 2 ? second : undefined };
}

export type NextMilestoneKind = 'shows' | 'artists' | 'venues';

export interface NextMilestone {
  kind: NextMilestoneKind;
  current: number;
  target: number;
  remaining: number;
}

const foldVenue = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

function nextMilestoneTarget(count: number): number {
  if (count < 10) return 10;
  if (count < 25) return 25;
  if (count < 50) return 50;
  return (Math.floor(count / 50) + 1) * 50;
}

// Next target on the ladder 10, 25, 50, then every 50, across shows, distinct artists, and venues.
// Fewest remaining wins; ties break shows -> artists -> venues.
export function nextMilestone(events: LoggedEvent[], today: string): NextMilestone | null {
  const { shows, artists } = milestoneCounts(events, today);
  const went = wentTo(events, today);
  const venues = new Set(went.flatMap((e) => (e.venue ? [foldVenue(e.venue)] : []))).size;

  const candidates: Array<{ kind: NextMilestoneKind; current: number }> = [
    { kind: 'shows', current: shows },
    { kind: 'artists', current: artists },
    { kind: 'venues', current: venues },
  ];

  let best: NextMilestone | null = null;
  for (const c of candidates) {
    if (c.current <= 0) continue;
    const target = nextMilestoneTarget(c.current);
    const remaining = target - c.current;
    if (!best || remaining < best.remaining) {
      best = { kind: c.kind, current: c.current, target, remaining };
    }
  }
  return best;
}

export function comingUpEvents(
  events: LoggedEvent[],
  byArtist: Map<string, ArtistGenres>,
  today: string,
  limit = COMING_UP_LINE_LIMIT,
): ComingUpEventLine[] {
  const upcoming = events
    .filter((e) => attendanceOf(e, today) === 'upcoming')
    .sort((a, b) => (eventSortDate(a) ?? '9999-99-99').localeCompare(eventSortDate(b) ?? '9999-99-99') || a.name.localeCompare(b.name));

  const out: ComingUpEventLine[] = [];
  for (const e of upcoming) {
    if (out.length >= limit) break;
    const acts = e.seen.map((s) => s.name);
    const seenKeys = new Set<string>();
    const genreNames: string[] = [];
    for (const s of e.seen) {
      const g = byArtist.get(s.key);
      if (!g?.genres.length) continue;
      for (const x of g.genres) {
        const k = genreKey(x.style);
        if (!k || seenKeys.has(k)) continue;
        seenKeys.add(k);
        genreNames.push(x.style);
      }
    }
    out.push({
      eventId: e.id,
      eventName: eventTitle(e),
      date: eventDisplayDate(e) ?? '',
      venue: e.venue || undefined,
      acts,
      genres: genreNames.slice(0, COMING_UP_GENRE_LIMIT),
      moreGenres: Math.max(0, genreNames.length - COMING_UP_GENRE_LIMIT),
    });
  }
  return out;
}

// Tour series where the member attended 2+ stops (docs/specs/event-taxonomy-and-hierarchy.md §5).
// Picks the tour with the most stops (ties break by most recent stop, then name).
export function tourFollowerCard(events: LoggedEvent[], today: string): TourFollowerHighlight | null {
  const groups = new Map<string, { series: string; stops: number; lastDate: string; cities: string[] }>();
  for (const e of wentTo(events, today)) {
    if (e.seriesKind !== 'concert' || isSideEventFormat(e.editionFormat)) continue;
    const key = e.seriesSlug?.trim() || e.series?.trim().toLowerCase();
    const label = e.series?.trim();
    if (!key || !label) continue;
    const d = eventSortDate(e) ?? '';
    const city = e.city?.split(',')[0]?.trim();
    const existing = groups.get(key);
    if (existing) {
      existing.stops += 1;
      if (d > existing.lastDate) existing.lastDate = d;
      if (city && !existing.cities.includes(city)) existing.cities.push(city);
    } else {
      groups.set(key, { series: label, stops: 1, lastDate: d, cities: city ? [city] : [] });
    }
  }
  const ranked = [...groups.values()]
    .filter((g) => g.stops >= 2)
    .sort((a, b) => b.stops - a.stops || b.lastDate.localeCompare(a.lastDate) || a.series.localeCompare(b.series));
  const top = ranked[0];
  return top ? { series: top.series, stops: top.stops, cities: top.cities } : null;
}

export function spotlightCards(input: {
  events: LoggedEvent[];
  byArtist: Map<string, ArtistGenres>;
  today: string;
}): SpotlightCard[] {
  const cards: SpotlightCard[] = [];
  const comingUp = comingUpEvents(input.events, input.byArtist, input.today);
  if (comingUp.length > 0) cards.push({ kind: 'comingUp', items: comingUp });
  const onThisDay = onThisDayCard(input.events, input.today);
  if (onThisDay) cards.push({ kind: 'onThisDay', items: onThisDay.items });
  const streak = streakOrGap(input.events, input.today);
  if (streak) cards.push({ kind: 'streakOrGap', data: streak });
  const mostSeen = mostSeenThisYear(input.events, input.today);
  if (mostSeen) cards.push({ kind: 'mostSeen', data: mostSeen });
  const tour = tourFollowerCard(input.events, input.today);
  if (tour) cards.push({ kind: 'tourFollower', data: tour });
  const milestone = nextMilestone(input.events, input.today);
  if (milestone) cards.push({ kind: 'nextMilestone', data: milestone });
  return cards;
}

export function startIndex(count: number, rand: () => number = Math.random): number {
  if (count <= 1) return 0;
  return Math.floor(rand() * count);
}

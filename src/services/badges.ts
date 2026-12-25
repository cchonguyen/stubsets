// Badges (docs/specs/format-and-badges.md): worked out at read time from one person's own log. Pure; never stored,
// never sent to shared tables or share pages. Only events the person went to count. A badge needs its inputs:
// an undated event gets no date badges, an empty companions list gets no With friends, no weather gets no weather.
import { attendanceOf } from '../server/events/attendance';
import { eventScale } from '../server/events/scale';
import type { LoggedEvent } from '../server/events/types';
import { setTypeOf } from '../shared/setTypes';
import { isSideEventFormat } from '../shared/formats';

export type BadgeId =
  | 'first_time'
  | 'saw_again'
  | 'reunion'
  | 'back_to_back'
  | 'marathon'
  | 'b2b'
  | 'weeknight'
  | 'with_friends'
  | 'residency'
  | 'tour_multi_stop'
  | 'regular'
  | 'first_festival'
  | 'first_venue'
  | 'first_city'
  | 'rain'
  | 'hot'
  | 'cold'
  | 'sunrise'
  | 'special_set';

export interface BadgeAct {
  name: string;
  n?: number; // Saw again: this was the nth time
}

export interface Badge {
  id: BadgeId;
  label: string;
  acts?: BadgeAct[]; // the acts a per-act badge is about
  count?: number; // Regular: visit number; Tour follower: stop number (1-based)
  total?: number; // Tour follower: total attended stops on this tour
  series?: string; // Tour follower: tour series display name
}

export const BADGE_LABELS: Record<BadgeId, string> = {
  first_time: 'First time',
  saw_again: 'Saw again',
  reunion: 'Reunion',
  back_to_back: 'Back-to-back',
  marathon: 'Marathon',
  b2b: 'b2b on the bill',
  weeknight: 'Weeknight',
  with_friends: 'With friends',
  residency: 'Residency',
  tour_multi_stop: 'Tour follower',
  regular: 'Regular',
  first_festival: 'First festival',
  first_venue: 'First visit',
  first_city: 'First time in this city',
  rain: 'Rain',
  hot: 'Hot',
  cold: 'Cold',
  sunrise: 'Sunrise set',
  special_set: 'Special set',
};

export const BADGE_ORDER = Object.keys(BADGE_LABELS) as BadgeId[];

// A source start time for a seen act ("05:30" or an ISO time), by event id. Few events have them.
export type SetStarts = Record<string, Array<{ actKey: string; start: string }>>;

export interface BadgeOptions {
  today: string; // YYYY-MM-DD
  setStarts?: SetStarts;
}

const MARATHON_ACTS = 5;
const REUNION_YEARS = 5;
const RESIDENCY_TIMES = 3;
const RESIDENCY_DAYS = 183; // about 6 months
const REGULAR_VISIT = 5;
const HOT_C = 35; // 95°F
const COLD_C = (45 - 32) * (5 / 9); // 45°F, about 7.2°C
const RAIN_MM = 1;
const RAIN_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);

const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const dayNo = (d: string) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const addYears = (d: string, n: number) => `${Number(d.slice(0, 4)) + n}${d.slice(4)}`;

const startOf = (e: LoggedEvent) => e.startDate;
const endOf = (e: LoggedEvent) => e.endDate ?? e.startDate;
// Order by date; undated events sort by year, then month, then last.
const sortKey = (e: LoggedEvent) => e.startDate ?? (e.year ? `${e.year}-${String(e.month ?? 12).padStart(2, '0')}-99` : '9999');

function venueKey(e: LoggedEvent): string {
  return e.refs?.venueId ?? (e.venue ? `${norm(e.venue)}|${norm(e.city)}` : '');
}
function cityKey(e: LoggedEvent): string {
  return e.city ? [norm(e.city), norm(e.region), norm(e.country)].join('|') : '';
}
const actKeys = (e: LoggedEvent) => [...new Map(e.seen.filter((a) => a.key).map((a) => [a.key, a])).values()];

function hourOf(start: string): number | null {
  const m = /(?:T|^)(\d{1,2}):(\d{2})/.exec(start.trim());
  return m ? Number(m[1]) : null;
}

function weatherBadges(e: LoggedEvent): BadgeId[] {
  const all = e.weather?.days ?? [];
  const went = e.daysAttended?.length ? all.filter((d) => e.daysAttended.includes(d.date)) : all;
  const days = went.length ? went : all;
  if (!days.length) return [];
  const out: BadgeId[] = [];
  if (days.some((d) => (d.precipitation ?? 0) >= RAIN_MM || (d.code !== undefined && RAIN_CODES.has(d.code)))) out.push('rain');
  if (days.some((d) => d.high !== undefined && d.high >= HOT_C)) out.push('hot');
  // Cold: the warmest it got on every day was 45°F or less.
  if (days.every((d) => d.high !== undefined && d.high <= COLD_C)) out.push('cold');
  return out;
}

// Badges for every event the person went to, by event id, in BADGE_ORDER. Events they did not go to are absent.
export function badgesFor(events: LoggedEvent[], opts: BadgeOptions): Map<string, Badge[]> {
  const went = events.filter((e) => !e.deletedAt && attendanceOf(e, opts.today) === 'went');
  went.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const actSeen = new Map<string, { n: number; last?: string }>();
  const actVenueDays = new Map<string, number[]>();
  const venueVisits = new Map<string, number>();
  const cities = new Set<string>();
  let festivalSeen = false;
  const out = new Map<string, Badge[]>();

  // Days someone went out, to find nights next to each other.
  const ranges = went.filter((e) => startOf(e)).map((e) => ({ id: e.id, s: dayNo(startOf(e)!), t: dayNo(endOf(e)!) }));

  // Tour stops grouped by tour series (docs/specs/event-taxonomy-and-hierarchy.md §5):
  // 2+ attended stops of the same tour series earn the Tour follower badge with stop position.
  const tourStops = new Map<string, string[]>();
  const tourKeyOf = (e: LoggedEvent): string | null => {
    if (e.seriesKind !== 'concert' || isSideEventFormat(e.editionFormat)) return null;
    return e.seriesSlug?.trim() || (e.series ? norm(e.series) : null);
  };
  for (const e of went) {
    const tk = tourKeyOf(e);
    if (!tk) continue;
    tourStops.set(tk, [...(tourStops.get(tk) ?? []), e.id]);
  }

  for (const e of went) {
    const badges: Badge[] = [];
    const add = (b: Badge) => badges.push(b);
    const date = startOf(e);
    const acts = actKeys(e);

    const firsts: BadgeAct[] = [];
    const agains: BadgeAct[] = [];
    const reunions: BadgeAct[] = [];
    const residents: BadgeAct[] = [];
    for (const a of acts) {
      const prev = actSeen.get(a.key);
      const n = (prev?.n ?? 0) + 1;
      if (n === 1) firsts.push({ name: a.name });
      else agains.push({ name: a.name, n });
      if (prev?.last && date && addYears(prev.last, REUNION_YEARS) <= date) reunions.push({ name: a.name });
      actSeen.set(a.key, { n, last: date ?? prev?.last });

      const v = venueKey(e);
      if (v && date) {
        const k = `${a.key}|${v}`;
        const today = dayNo(date);
        const days = [...(actVenueDays.get(k) ?? []), today].filter((d) => today - d <= RESIDENCY_DAYS);
        actVenueDays.set(k, days);
        if (days.length >= RESIDENCY_TIMES) residents.push({ name: a.name });
      }
    }
    if (firsts.length) add({ id: 'first_time', label: BADGE_LABELS.first_time, acts: firsts });
    if (agains.length) add({ id: 'saw_again', label: BADGE_LABELS.saw_again, acts: agains });
    if (reunions.length) add({ id: 'reunion', label: BADGE_LABELS.reunion, acts: reunions });

    if (date) {
      const s = dayNo(date);
      const t = dayNo(endOf(e)!);
      if (ranges.some((r) => r.id !== e.id && (r.s === t + 1 || r.t === s - 1))) add({ id: 'back_to_back', label: BADGE_LABELS.back_to_back });
    }
    if (acts.length >= MARATHON_ACTS) add({ id: 'marathon', label: BADGE_LABELS.marathon });
    if (e.seen.some((a) => (a.b2b?.length ?? 0) > 0)) add({ id: 'b2b', label: BADGE_LABELS.b2b });
    if (date) {
      const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
      if (wd >= 1 && wd <= 4) add({ id: 'weeknight', label: BADGE_LABELS.weeknight });
    }
    if ((e.companions?.length ?? 0) > 0 || (e.personIds?.length ?? 0) > 0) add({ id: 'with_friends', label: BADGE_LABELS.with_friends });
    if (residents.length) add({ id: 'residency', label: BADGE_LABELS.residency, acts: residents });

    const tk = tourKeyOf(e);
    if (tk) {
      const stops = tourStops.get(tk) ?? [];
      if (stops.length >= 2) {
        const idx = stops.indexOf(e.id);
        add({
          id: 'tour_multi_stop',
          label: BADGE_LABELS.tour_multi_stop,
          count: idx + 1,
          total: stops.length,
          ...(e.series ? { series: e.series } : {}),
        });
      }
    }

    const v = venueKey(e);
    if (v) {
      const visit = (venueVisits.get(v) ?? 0) + 1;
      venueVisits.set(v, visit);
      if (visit >= REGULAR_VISIT) add({ id: 'regular', label: BADGE_LABELS.regular, count: visit });
      if (visit === 1) add({ id: 'first_venue', label: BADGE_LABELS.first_venue });
    }
    if (!festivalSeen && eventScale(e).kind === 'festival') {
      festivalSeen = true;
      add({ id: 'first_festival', label: BADGE_LABELS.first_festival });
    }
    const c = cityKey(e);
    if (c && !cities.has(c)) {
      cities.add(c);
      add({ id: 'first_city', label: BADGE_LABELS.first_city });
    }
    for (const w of weatherBadges(e)) add({ id: w, label: BADGE_LABELS[w] });

    const seenKeys = new Set(acts.map((a) => a.key));
    const sunrise = (opts.setStarts?.[e.id] ?? []).filter((s) => seenKeys.has(s.actKey) && (hourOf(s.start) ?? -1) >= 4 && (hourOf(s.start) ?? 99) < 8);
    if (sunrise.length) {
      const names = acts.filter((a) => sunrise.some((s) => s.actKey === a.key)).map((a) => ({ name: a.name }));
      add({ id: 'sunrise', label: BADGE_LABELS.sunrise, acts: names });
    }

    // A set you saw that the lineup's words (or your pick) gave a special type (docs/specs/special-set-types.md).
    const special = acts.filter((a) => setTypeOf(a.set) || setTypeOf(a.soloSet));
    if (special.length) add({ id: 'special_set', label: BADGE_LABELS.special_set, acts: special.map((a) => ({ name: a.name })) });

    badges.sort((a, b) => BADGE_ORDER.indexOf(a.id) - BADGE_ORDER.indexOf(b.id));
    out.set(e.id, badges);
  }
  return out;
}

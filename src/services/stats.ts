import type { LoggedEvent } from '../server/events/types';
import { datesBetween, eventYear } from './format';
import { FORMATS, isSideEventFormat, settingOf, SETTING_LABELS, type FormatGroup, type Setting } from '../shared/formats';
import { cityWithRegion } from '../server/events/regions';
import { attendanceOf, wentTo } from '../server/events/attendance';
import { summarize, type Summary } from './table';
import type { FxTable } from './money';
import { MONTH_SHORT } from '../server/lineup/months';

// The Stats view: counts and rankings worked out from your log each time.
// Only events you went to count (nothing still ahead, nothing you haven't
// confirmed going to), and figures
// built on optional fields say how many events they cover.

const fold = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const DAY = 86_400_000;
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

// Events you went to: not still ahead, not waiting for you to confirm, not missed.
export function pastEvents(events: LoggedEvent[], today: string): LoggedEvent[] {
  return wentTo(events, today);
}

export interface YearCount {
  year: number;
  events: number;
  newArtists: number; // acts seen for the first time that year
}

// One entry per year from your first to your last, so empty years show as gaps.
export function perYear(events: LoggedEvent[]): { years: YearCount[]; undated: number } {
  const byYear = new Map<number, LoggedEvent[]>();
  let undated = 0;
  for (const e of events) {
    const y = eventYear(e);
    if (y === null) undated += 1;
    else byYear.set(y, [...(byYear.get(y) ?? []), e]);
  }
  if (!byYear.size) return { years: [], undated };
  const first = firstSeen(events);
  const keys = [...byYear.keys()];
  const years: YearCount[] = [];
  for (let y = Math.min(...keys); y <= Math.max(...keys); y++) {
    years.push({
      year: y,
      events: byYear.get(y)?.length ?? 0,
      newArtists: [...first.values()].filter((f) => f.year === y).length,
    });
  }
  return { years, undated };
}

// The year you first saw each act (by key), from dated or year-only events.
function firstSeen(events: LoggedEvent[]): Map<string, { name: string; year: number }> {
  const out = new Map<string, { name: string; year: number }>();
  for (const e of events) {
    const y = eventYear(e);
    if (y === null) continue;
    for (const s of e.seen) {
      const cur = out.get(s.key);
      if (!cur || y < cur.year) out.set(s.key, { name: s.name, year: y });
    }
  }
  return out;
}

export type RankBy = 'artist' | 'venue' | 'city' | 'companion';

export interface Ranked {
  key: string; // what the Table filters by: an act's key, or the value as most often written
  label: string;
  count: number; // events
}

// Most frequent first; ties by name. Spellings that differ only by case or
// accents count together and show as their most common form.
export function top(events: LoggedEvent[], by: RankBy, n = 10): Ranked[] {
  const groups = new Map<string, { label: string; count: number; spellings: Map<string, number> }>();
  const add = (key: string, label: string) => {
    const g = groups.get(key) ?? { label, count: 0, spellings: new Map() };
    g.count += 1;
    g.spellings.set(label, (g.spellings.get(label) ?? 0) + 1);
    groups.set(key, g);
  };
  for (const e of events) {
    if (by === 'artist') for (const s of e.seen) add(s.key, s.name);
    if (by === 'venue' && e.venue) add(fold(e.venue), e.venue);
    const city = cityWithRegion(e.city, e.region);
    if (by === 'city' && city) add(fold(city), city);
    if (by === 'companion') for (const c of new Set(e.companions)) add(fold(c), c);
  }
  return [...groups.entries()]
    .map(([key, g]) => {
      const label = [...g.spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      return { key: by === 'artist' ? key : label, label: by === 'artist' ? g.label : label, count: g.count };
    })
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, n);
}

export interface YearReview {
  year: number;
  events: number;
  artists: number;
  newArtists: string[]; // names, first seen this year
  topArtist?: Ranked; // only when seen more than once
  topVenue?: Ranked;
  topCompanion?: Ranked;
  busiestMonth?: { month: number; events: number }; // 1-12, from dated events
  rated: number;
  averageRating?: number;
}

export function yearInReview(events: LoggedEvent[], year: number): YearReview {
  const inYear = events.filter((e) => eventYear(e) === year);
  const first = firstSeen(events);
  const months = new Map<number, number>();
  for (const e of inYear) if (e.startDate) months.set(Number(e.startDate.slice(5, 7)), (months.get(Number(e.startDate.slice(5, 7))) ?? 0) + 1);
  const busiest = [...months.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  const ratings = inYear.flatMap((e) => (typeof e.rating === 'number' ? [e.rating] : []));
  const repeat = (r?: Ranked) => (r && r.count > 1 ? r : undefined);
  return {
    year,
    events: inYear.length,
    artists: new Set(inYear.flatMap((e) => e.seen.map((s) => s.key))).size,
    newArtists: [...first.values()].filter((f) => f.year === year).map((f) => f.name).sort((a, b) => a.localeCompare(b)),
    topArtist: repeat(top(inYear, 'artist', 1)[0]),
    topVenue: repeat(top(inYear, 'venue', 1)[0]),
    topCompanion: top(inYear, 'companion', 1)[0],
    busiestMonth: busiest && busiest[1] > 1 ? { month: busiest[0], events: busiest[1] } : undefined,
    rated: ratings.length,
    averageRating: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : undefined,
  };
}

export interface Facts {
  first?: LoggedEvent; // your earliest dated event
  longestGap?: { days: number; from: LoggedEvent; to: LoggedEvent };
  busiestStretch?: { events: number; from: string; to: string }; // most events within 30 days
  mostSeen?: Ranked;
  actsPerEvent?: { average: number; events: number }; // over events with acts marked
}

export function facts(events: LoggedEvent[]): Facts {
  const dated = events.filter((e) => e.startDate).sort((a, b) => a.startDate!.localeCompare(b.startDate!));
  const out: Facts = {};
  if (dated.length) out.first = dated[0];
  for (let i = 1; i < dated.length; i++) {
    // A multi-day event ends on its last day.
    const gap = days(dated[i - 1].endDate ?? dated[i - 1].startDate!, dated[i].startDate!);
    if (gap > 0 && (!out.longestGap || gap > out.longestGap.days)) out.longestGap = { days: gap, from: dated[i - 1], to: dated[i] };
  }
  let j = 0;
  for (let i = 0; i < dated.length; i++) {
    while (days(dated[j].startDate!, dated[i].startDate!) >= 30) j++;
    const n = i - j + 1;
    if (n > 1 && (!out.busiestStretch || n > out.busiestStretch.events))
      out.busiestStretch = { events: n, from: dated[j].startDate!, to: dated[i].startDate! };
  }
  const most = top(events, 'artist', 1)[0];
  if (most && most.count > 1) out.mostSeen = most;
  const withActs = events.filter((e) => e.seen.length > 0);
  if (withActs.length)
    out.actsPerEvent = {
      average: Math.round((withActs.reduce((a, e) => a + e.seen.length, 0) / withActs.length) * 10) / 10,
      events: withActs.length,
    };
  return out;
}

// Your series (LoggedEvent.series), for fun: how many editions you went to,
// your longest run of years in a row, the cities, and the acts you saw at
// more than one edition. Only your own series names count; nothing is grouped
// that you did not link.
export interface SeriesStat {
  name: string;
  editions: number;
  years: number[]; // years you went, oldest first
  streak?: { years: number; from: number; to: number }; // longest run of years in a row, when 2 or more
  cities: string[];
  acts: number; // distinct acts seen across its editions
  regulars: Array<{ label: string; count: number }>; // acts seen at 2 or more editions, most first
}

export function seriesStats(events: LoggedEvent[]): SeriesStat[] {
  const bySeries = new Map<string, LoggedEvent[]>();
  for (const e of events) if (e.series && !isSideEventFormat(e.editionFormat)) bySeries.set(e.series, [...(bySeries.get(e.series) ?? []), e]);
  const out: SeriesStat[] = [];
  for (const [name, list] of bySeries) {
    const years = [...new Set(list.map(eventYear).filter((y): y is number => y !== null))].sort((a, b) => a - b);
    let streak: SeriesStat['streak'];
    for (let i = 0, start = 0; i < years.length; i++) {
      if (i > 0 && years[i] !== years[i - 1] + 1) start = i;
      const run = i - start + 1;
      if (run > 1 && (!streak || run > streak.years)) streak = { years: run, from: years[start], to: years[i] };
    }
    const cities = [...new Map(list.flatMap((e) => (e.city ? [[fold(e.city), e.city] as const] : []))).values()];
    const regulars = top(list, 'artist', 50)
      .filter((r) => r.count > 1)
      .slice(0, 5)
      .map(({ label, count }) => ({ label, count }));
    out.push({
      name,
      editions: list.length,
      years,
      streak,
      cities,
      acts: new Set(list.flatMap((e) => e.seen.map((s) => s.key))).size,
      regulars,
    });
  }
  return out.sort((a, b) => b.editions - a.editions || (b.streak?.years ?? 0) - (a.streak?.years ?? 0) || a.name.localeCompare(b.name));
}

// The "All time" strip at the top of Stats (docs/archive/quiet-tips-table.md): the totals the Table's summary line
// used to show, counted over events you went to, plus how many cities they were in.
export interface AllTime extends Summary {
  cities: number;
}

export function allTime(events: LoggedEvent[], day = new Date().toISOString().slice(0, 10), fx?: FxTable | null): AllTime {
  const s = summarize(events, day, fx);
  const went = events.filter((e) => attendanceOf(e, day) === 'went');
  const cities = new Set(went.flatMap((e) => cityWithRegion(e.city, e.region)?.toLowerCase() ?? []));
  return { ...s, cities: cities.size };
}

// Format and badges (docs/specs/format-and-badges.md). Pass only events you went to.

export interface Discovery {
  year: number;
  acts: number; // distinct acts seen that year
  newActs: number; // of those, seen for the first time ever
  rate: number; // newActs / acts, 0 to 1
}

// The share of each year's acts that were new to you. Years with no acts marked are left out.
export function discoveryByYear(events: LoggedEvent[]): Discovery[] {
  const first = firstSeen(events);
  const byYear = new Map<number, Set<string>>();
  for (const e of events) {
    const y = eventYear(e);
    if (y === null) continue;
    const set = byYear.get(y) ?? new Set<string>();
    for (const s of e.seen) set.add(s.key);
    byYear.set(y, set);
  }
  return [...byYear.entries()]
    .filter(([, acts]) => acts.size > 0)
    .sort((a, b) => a[0] - b[0])
    .map(([year, acts]) => {
      const newActs = [...acts].filter((k) => first.get(k)?.year === year).length;
      return { year, acts: acts.size, newActs, rate: newActs / acts.size };
    });
}

export interface FormatYear {
  year: number;
  formats: Array<{ label: string; count: number }>; // most first
  unset: number; // events with no Format yet
}

// Each year's events by the edition's Format. Undated events are left out.
export function formatMix(events: LoggedEvent[], labelOf: (e: LoggedEvent) => string | undefined): FormatYear[] {
  const byYear = new Map<number, { counts: Map<string, number>; unset: number }>();
  for (const e of events) {
    const y = eventYear(e);
    if (y === null) continue;
    const row = byYear.get(y) ?? { counts: new Map<string, number>(), unset: 0 };
    const label = labelOf(e);
    if (label) row.counts.set(label, (row.counts.get(label) ?? 0) + 1);
    else row.unset += 1;
    byYear.set(y, row);
  }
  return [...byYear.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([year, r]) => ({
      year,
      formats: [...r.counts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
      unset: r.unset,
    }));
}

export interface Loyalty {
  acts: number; // distinct acts seen
  returned: number; // seen at 2 or more events
  longest?: { key: string; name: string; years: number; from: number; to: number }; // the widest span between first and last time
}

// How many acts you went back to, and the one you have followed the longest.
export function loyalty(events: LoggedEvent[]): Loyalty {
  const seen = new Map<string, { name: string; events: number; from?: number; to?: number }>();
  for (const e of events) {
    const y = eventYear(e);
    for (const key of new Set(e.seen.map((s) => s.key))) {
      const name = e.seen.find((s) => s.key === key)!.name;
      const cur = seen.get(key) ?? { name, events: 0 };
      cur.events += 1;
      if (y !== null) {
        cur.from = cur.from === undefined ? y : Math.min(cur.from, y);
        cur.to = cur.to === undefined ? y : Math.max(cur.to, y);
      }
      seen.set(key, cur);
    }
  }
  let longest: Loyalty['longest'];
  for (const [key, s] of seen) {
    if (s.events < 2 || s.from === undefined || s.to === undefined || s.to === s.from) continue;
    const years = s.to - s.from;
    if (!longest || years > longest.years || (years === longest.years && s.name.localeCompare(longest.name) < 0)) longest = { key, name: s.name, years, from: s.from, to: s.to };
  }
  return { acts: seen.size, returned: [...seen.values()].filter((s) => s.events >= 2).length, longest };
}

export interface WeatherTally {
  withWeather: number; // events with stored weather
  rain: number;
  hot: number;
  cold: number;
}

// Counts the weather badges; badges come from badgesFor over the same log.
export function weatherTally(events: LoggedEvent[], badges: Map<string, Array<{ id: string }>>): WeatherTally {
  const out: WeatherTally = { withWeather: 0, rain: 0, hot: 0, cold: 0 };
  for (const e of events) {
    if (e.weather?.days?.length) out.withWeather += 1;
    for (const b of badges.get(e.id) ?? []) if (b.id === 'rain' || b.id === 'hot' || b.id === 'cold') out[b.id] += 1;
  }
  return out;
}

// Detailed per-year Format mix preserving key and FormatGroup for graphic/pictograph charts and Table deep-links.
const FORMAT_BY_KEY = new Map(FORMATS.map((f) => [f.key, f]));

export interface FormatCountDetailed {
  key: string;
  label: string;
  group: FormatGroup;
  count: number;
}

export interface FormatYearDetailed {
  year: number;
  formats: FormatCountDetailed[]; // most first
  unset: number;
}

export function formatMixDetailed(events: LoggedEvent[]): FormatYearDetailed[] {
  const byYear = new Map<number, { counts: Map<string, number>; unset: number }>();
  for (const e of events) {
    const y = eventYear(e);
    if (y === null) continue;
    const row = byYear.get(y) ?? { counts: new Map<string, number>(), unset: 0 };
    const def = e.editionFormat ? FORMAT_BY_KEY.get(e.editionFormat) : undefined;
    if (def) row.counts.set(def.key, (row.counts.get(def.key) ?? 0) + 1);
    else row.unset += 1;
    byYear.set(y, row);
  }
  return [...byYear.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([year, r]) => ({
      year,
      formats: [...r.counts.entries()]
        .map(([key, count]) => {
          const def = FORMAT_BY_KEY.get(key)!;
          return { key, label: def.label, group: def.group, count };
        })
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
      unset: r.unset,
    }));
}

// Loyalty depth: repeat-count tiers plus full year-span timeline for the longest-followed act.
export interface LoyaltyTiers {
  once: number;
  twice: number;
  threeToFour: number;
  fivePlus: number;
}

export interface LoyaltyDepth {
  acts: number;
  returned: number;
  tiers: LoyaltyTiers;
  longest?: {
    key: string;
    name: string;
    years: number;
    from: number;
    to: number;
    times: number;
    seenYears: number[]; // sorted unique years when seen
  };
}

export function loyaltyDepth(events: LoggedEvent[]): LoyaltyDepth {
  const seen = new Map<string, { name: string; events: number; years: Set<number> }>();
  for (const e of events) {
    const y = eventYear(e);
    for (const key of new Set(e.seen.map((s) => s.key))) {
      const name = e.seen.find((s) => s.key === key)!.name;
      const cur = seen.get(key) ?? { name, events: 0, years: new Set<number>() };
      cur.events += 1;
      if (y !== null) cur.years.add(y);
      seen.set(key, cur);
    }
  }
  const tiers: LoyaltyTiers = { once: 0, twice: 0, threeToFour: 0, fivePlus: 0 };
  let returned = 0;
  let longest: LoyaltyDepth['longest'];

  for (const [key, s] of seen) {
    if (s.events === 1) tiers.once += 1;
    else if (s.events === 2) tiers.twice += 1;
    else if (s.events <= 4) tiers.threeToFour += 1;
    else tiers.fivePlus += 1;
    if (s.events >= 2) returned += 1;

    if (s.events < 2 || s.years.size < 2) continue;
    const seenYears = [...s.years].sort((a, b) => a - b);
    const from = seenYears[0];
    const to = seenYears[seenYears.length - 1];
    const years = to - from;
    if (
      !longest ||
      years > longest.years ||
      (years === longest.years && s.name.localeCompare(longest.name) < 0)
    ) {
      longest = { key, name: s.name, years, from, to, times: s.events, seenYears };
    }
  }
  return { acts: seen.size, returned, tiers, longest };
}

// Setting split (Indoor / Outdoor / Rooftop / On water) derived strictly from Format or venue setting.
const SETTING_ORDER: readonly Setting[] = ['indoor', 'outdoor', 'rooftop', 'water'];

export interface SettingMix {
  withSetting: number;
  unset: number;
  items: Array<{ key: Setting; label: string; count: number }>;
}

export function settingMix(events: LoggedEvent[]): SettingMix {
  const counts = new Map<Setting, number>();
  let withSetting = 0;
  let unset = 0;
  for (const e of events) {
    const s = settingOf(e.editionFormat, e.venueSetting);
    if (s) {
      withSetting += 1;
      counts.set(s, (counts.get(s) ?? 0) + 1);
    } else {
      unset += 1;
    }
  }
  const items = SETTING_ORDER.filter((k) => (counts.get(k) ?? 0) > 0)
    .map((key) => ({ key, label: SETTING_LABELS[key], count: counts.get(key)! }))
    .sort((a, b) => b.count - a.count || SETTING_ORDER.indexOf(a.key) - SETTING_ORDER.indexOf(b.key));
  return { withSetting, unset, items };
}

// Calendar rhythm: weekday counts over show days (daysAttended or startDate..endDate),
// and 12-month seasonality over events (including month-only records, without guessing weekdays).
const WEEKDAY_ORDER: ReadonlyArray<{ day: number; label: string }> = [
  { day: 1, label: 'Mon' },
  { day: 2, label: 'Tue' },
  { day: 3, label: 'Wed' },
  { day: 4, label: 'Thu' },
  { day: 5, label: 'Fri' },
  { day: 6, label: 'Sat' },
  { day: 0, label: 'Sun' },
];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface ShowRhythm {
  showDays: number;
  datedEvents: number;
  weekdays: Array<{ day: number; label: string; count: number }>;
  monthEvents: number;
  months: Array<{ month: number; label: string; count: number }>;
}

export function showRhythm(events: LoggedEvent[]): ShowRhythm {
  const wdCounts = new Map<number, number>();
  const moCounts = new Map<number, number>();
  let showDays = 0;
  let datedEvents = 0;
  let monthEvents = 0;

  for (const e of events) {
    const attended = (e.daysAttended ?? []).filter((d) => ISO_DAY.test(d));
    const eventDays = attended.length > 0 ? [...new Set(attended)] : e.startDate && ISO_DAY.test(e.startDate) ? datesBetween(e.startDate, e.endDate) : [];
    if (eventDays.length > 0) {
      datedEvents += 1;
      for (const d of eventDays) {
        const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
        wdCounts.set(wd, (wdCounts.get(wd) ?? 0) + 1);
        showDays += 1;
      }
    }

    const mo = e.startDate && ISO_DAY.test(e.startDate) ? Number(e.startDate.slice(5, 7)) : e.month && e.month >= 1 && e.month <= 12 ? e.month : null;
    if (mo !== null) {
      monthEvents += 1;
      moCounts.set(mo, (moCounts.get(mo) ?? 0) + 1);
    }
  }

  return {
    showDays,
    datedEvents,
    weekdays: WEEKDAY_ORDER.map((w) => ({ ...w, count: wdCounts.get(w.day) ?? 0 })),
    monthEvents,
    months: MONTH_SHORT.map((label, idx) => ({ month: idx + 1, label, count: moCounts.get(idx + 1) ?? 0 })),
  };
}

// Show habits: behavioral badges earned across attended events.
export const HABIT_BADGE_IDS = [
  'weeknight',
  'marathon',
  'back_to_back',
  'b2b',
  'tour_multi_stop',
  'reunion',
  'special_set',
  'residency',
  'sunrise',
] as const;

export type HabitBadgeId = (typeof HABIT_BADGE_IDS)[number];

const HABIT_SET = new Set<string>(HABIT_BADGE_IDS);

export interface HabitTally {
  totalEvents: number;
  items: Array<{ id: HabitBadgeId; count: number; share: number }>;
}

export function habitTally(events: LoggedEvent[], badges: Map<string, Array<{ id: string }>>): HabitTally {
  const counts = new Map<HabitBadgeId, number>();
  for (const e of events) {
    const seenIds = new Set<HabitBadgeId>();
    for (const b of badges.get(e.id) ?? []) {
      if (HABIT_SET.has(b.id)) seenIds.add(b.id as HabitBadgeId);
    }
    for (const id of seenIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const totalEvents = events.length;
  const items = [...counts.entries()]
    .map(([id, count]) => ({ id, count, share: totalEvents > 0 ? count / totalEvents : 0 }))
    .sort((a, b) => b.count - a.count || HABIT_BADGE_IDS.indexOf(a.id) - HABIT_BADGE_IDS.indexOf(b.id));
  return { totalEvents, items };
}

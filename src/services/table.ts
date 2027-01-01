import type { LineupSummary, LoggedEvent, SeenAct } from '../server/events/types';
import { toUsd, type FxTable } from './money';
import { isCiphertext } from './vault';
import { eventScale, LineupFacts } from '../server/events/scale';
import { eventYear, formatOf, settingLabelOf } from './format';
import { BADGE_LABELS, BADGE_ORDER, badgesFor, type BadgeId } from './badges';
import { eventTitle } from './series';
import { cityWithRegion, NORTH_AMERICA } from '../server/events/regions';
import { attendanceOf, AttendanceState } from '../server/events/attendance';
import { MONTH_NAMES, MONTH_SHORT } from '../server/lineup/months';

// The Table view: filters, sorting and a summary over the event list the app
// already loaded. Read-only; nothing here is stored. An empty field is a gap,
// never a zero, so every "has" filter can also pick events where it is not set.

export type Has = 'any' | 'yes' | 'no';
export type HasField = 'seen' | 'rating' | 'price' | 'companions' | 'lineup';
export const HAS_FIELDS: HasField[] = ['seen', 'rating', 'price', 'companions', 'lineup'];

export type Needs = 'any' | 'date' | 'pick' | 'review';
export type Origin = 'any' | 'typed' | 'email';
export type KindFilter = 'any' | 'concert' | 'festival' | 'unknown';
// 'any' (no filter) leaves out events you didn't go to; 'all' shows every event.
export type WentFilter = 'any' | 'all' | AttendanceState;
export type SortKey = 'date' | 'name' | 'venue' | 'city' | 'seen' | 'rating' | 'price';
// 'none' is the untoggled state: rows stay in the order they came in.
export type SortChoice = SortKey | 'none';

export interface TableFilters {
  q: string;
  yearFrom?: number;
  yearTo?: number;
  venue: string;
  city: string; // "Las Vegas, NV": the city with its state, so two Portlands stay apart
  region: string;
  country: string;
  artist: string; // a seen act's key
  companion: string;
  minRating?: number; // 1-5
  has: Partial<Record<HasField, Has>>;
  needs: Needs;
  origin: Origin;
  kind: KindFilter;
  format: string;
  setting: string;
  badge: string; // a BadgeId: events that earned it
  series: string;
  went: WentFilter; // unset hides didn't go; everything, went, upcoming, waiting for you to confirm, or didn't go
  sort: SortChoice;
  desc: boolean;
}

export const EMPTY_FILTERS: TableFilters = {
  q: '',
  venue: '',
  city: '',
  region: '',
  country: '',
  artist: '',
  companion: '',
  has: {},
  needs: 'any',
  origin: 'any',
  kind: 'any',
  format: '',
  setting: '',
  badge: '',
  series: '',
  went: 'any',
  sort: 'date',
  desc: true,
};

// The city as filters, sorting and counts see it: with its state.
export const cityOf = (e: Pick<LoggedEvent, 'city' | 'region'>) => cityWithRegion(e.city, e.region);

const fold = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// Added from a ticket email; a price an email filled on an event you typed does not count.
export function fromEmail(e: LoggedEvent): boolean {
  if (typeof e.fromEmail === 'boolean') return e.fromEmail;
  return Object.entries(e.sources).some(([f, s]) => f !== 'ticketPrice' && s?.sourceType === 'email');
}

function hasField(e: LoggedEvent, f: HasField): boolean {
  switch (f) {
    case 'seen':
      return e.seen.length > 0;
    case 'rating':
      return e.rating !== undefined && e.rating !== null;
    case 'price':
      return e.ticketPrice !== undefined && e.ticketPrice !== null;
    case 'companions':
      return e.companions.length > 0;
    case 'lineup':
      return Boolean(e.editionId);
  }
}

const MONTHS = MONTH_SHORT;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// A date cell split into parts, so day, month and year line up in their own
// columns down the table. Parts the event does not have stay empty, and the
// note says what is missing; nothing is filled in.
export interface TableDate {
  day?: string;
  month?: string;
  year: string;
  note?: string;
}

const utc = (iso: string) => new Date(`${iso}T12:00:00Z`);

export function tableDate(e: Pick<LoggedEvent, 'startDate' | 'endDate' | 'year' | 'month'>): TableDate | null {
  if (e.startDate) {
    const start = utc(e.startDate);
    const parts = { day: String(start.getUTCDate()), month: MONTHS[start.getUTCMonth()], year: String(start.getUTCFullYear()) };
    if (e.endDate && e.endDate > e.startDate) {
      const end = utc(e.endDate);
      const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
      const year = end.getUTCFullYear() === start.getUTCFullYear() ? '' : ` ${end.getUTCFullYear()}`;
      return { ...parts, note: `${days} days, to ${end.getUTCDate()} ${MONTHS[end.getUTCMonth()]}${year}` };
    }
    return { ...parts, note: WEEKDAYS[start.getUTCDay()] };
  }
  if (e.year && e.month) return { month: MONTHS[e.month - 1], year: String(e.year), note: 'Day not known' };
  if (e.year) return { year: String(e.year), note: 'Month not known' };
  return null;
}

// Acts in the order a cell lists them: headliners first, then your favourite
// set, then the rest as stored.
export function actsInOrder(seen: SeenAct[]): SeenAct[] {
  const rank = (s: SeenAct) => (s.role === 'headliner' ? 0 : s.favourite ? 1 : 2);
  return [...seen].sort((a, b) => rank(a) - rank(b));
}

// What an event still needs, if anything, in the terms of the "needs" filter.
export function needsOf(e: LoggedEvent, lineup?: LineupSummary): Exclude<Needs, 'any'> | null {
  if (e.details.status === 'needs_date' || (!e.startDate && !e.year)) return 'date';
  if (e.details.status === 'choose' || e.details.status === 'candidates') return 'pick';
  if (lineup?.status === 'needs_review' && !e.editionId) return 'review';
  return null;
}

const today = () => new Date().toISOString().slice(0, 10);

export function matches(e: LoggedEvent, f: TableFilters, lineup?: LineupSummary, facts?: LineupFacts, day = today()): boolean {
  const q = fold(f.q);
  if (q) {
    const text = [e.name, e.series, e.venue, e.city, e.region, e.country, isCiphertext(e.notes) ? undefined : e.notes, ...e.seen.map((s) => s.name), ...e.companions]
      .filter(Boolean)
      .map((s) => fold(String(s)))
      .join('\n');
    if (!q.split(/\s+/).every((word) => text.includes(word))) return false;
  }
  if (f.yearFrom !== undefined || f.yearTo !== undefined) {
    const y = eventYear(e);
    if (y === null) return false;
    if (f.yearFrom !== undefined && y < f.yearFrom) return false;
    if (f.yearTo !== undefined && y > f.yearTo) return false;
  }
  if (f.venue && e.venue !== f.venue) return false;
  if (f.city && cityOf(e) !== f.city) return false;
  if (f.region && e.region !== f.region) return false;
  if (f.country && e.country !== f.country) return false;
  if (f.artist && !e.seen.some((s) => s.key === f.artist)) return false;
  if (f.companion && !e.companions.includes(f.companion)) return false;
  if (f.minRating !== undefined && !(typeof e.rating === 'number' && e.rating >= f.minRating)) return false;
  for (const field of HAS_FIELDS) {
    const want = f.has[field] ?? 'any';
    if (want !== 'any' && hasField(e, field) !== (want === 'yes')) return false;
  }
  if (f.needs !== 'any' && needsOf(e, lineup) !== f.needs) return false;
  if (f.origin !== 'any' && fromEmail(e) !== (f.origin === 'email')) return false;
  if (f.kind !== 'any' && (eventScale(e, facts).kind ?? 'unknown') !== f.kind) return false;
  if (f.format && formatOf(e)?.toLowerCase() !== f.format.toLowerCase()) return false;
  if (f.setting && settingLabelOf(e)?.toLowerCase() !== f.setting.toLowerCase()) return false;
  if (f.series && e.series !== f.series) return false;
  if (f.went === 'any' ? attendanceOf(e, day) === 'missed' : f.went !== 'all' && attendanceOf(e, day) !== f.went) return false;
  return true;
}

// The value a column sorts by; undefined sorts last in either direction.
function sortValue(e: LoggedEvent, key: SortKey): string | number | undefined {
  switch (key) {
    case 'date':
      return e.startDate ?? (e.year ? `${e.year}-${String(e.month ?? 0).padStart(2, '0')}` : undefined);
    case 'name':
      return fold(eventTitle(e));
    case 'venue':
      return e.venue ? fold(e.venue) : undefined;
    case 'city':
      return e.city ? fold(cityOf(e)!) : undefined;
    case 'seen':
      return e.seen.length;
    case 'rating':
      return e.rating ?? undefined;
    case 'price':
      return e.ticketPrice ?? undefined;
  }
}

function isFuture(e: LoggedEvent, day: string): boolean {
  const v = sortValue(e, 'date');
  if (v === undefined) return false;
  return String(v) > day;
}

// Where the Today line sits among the rows, or -1 when it should not show
// (sorted by something other than date, outside the filtered year range,
// or no dated rows). Sits between the future and the past; an event on today
// groups with past events, and undated events sort last.
export function todayLineIndex(
  rows: LoggedEvent[],
  filters: Pick<TableFilters, 'sort' | 'desc' | 'yearFrom' | 'yearTo'>,
  day = today(),
): number {
  if (filters.sort !== 'date') return -1;
  const todayYear = Number(day.slice(0, 4));
  if (filters.yearFrom !== undefined && filters.yearFrom > todayYear) return -1;
  if (filters.yearTo !== undefined && filters.yearTo < todayYear) return -1;
  if (!rows.some((e) => sortValue(e, 'date') !== undefined)) return -1;

  if (filters.desc) {
    const idx = rows.findIndex((e) => !isFuture(e, day));
    return idx === -1 ? rows.length : idx;
  }
  const futureIdx = rows.findIndex((e) => isFuture(e, day));
  if (futureIdx !== -1) return futureIdx;
  const undatedIdx = rows.findIndex((e) => sortValue(e, 'date') === undefined);
  return undatedIdx !== -1 ? undatedIdx : rows.length;
}

export function sortRows(events: LoggedEvent[], key: SortKey, desc: boolean): LoggedEvent[] {
  return [...events].sort((a, b) => {
    const va = sortValue(a, key);
    const vb = sortValue(b, key);
    if (va === undefined || vb === undefined) return va === vb ? 0 : va === undefined ? 1 : -1;
    const c = va < vb ? -1 : va > vb ? 1 : 0;
    return (desc ? -c : c) || a.name.localeCompare(b.name);
  });
}

// Dates, seen counts, ratings and prices start with the biggest first; names,
// venues and cities start A to Z.
export function defaultDesc(key: SortKey): boolean {
  return key === 'date' || key === 'seen' || key === 'rating' || key === 'price';
}

// Picking a key cycles it: its usual direction, then the other one, then off.
// Picking a different key starts that key in its usual direction.
export function nextSort(f: Pick<TableFilters, 'sort' | 'desc'>, key: SortKey): Pick<TableFilters, 'sort' | 'desc'> {
  if (f.sort !== key) return { sort: key, desc: defaultDesc(key) };
  if (f.desc === defaultDesc(key)) return { sort: key, desc: !f.desc };
  return { sort: 'none', desc: defaultDesc(key) };
}

export function filterEvents(
  events: LoggedEvent[],
  f: TableFilters,
  lineups: Record<string, LineupSummary> = {},
  editions: Record<string, LineupFacts> = {},
): LoggedEvent[] {
  // Badges need the whole log (a first time is first among all your events), so they are worked out once here.
  const badged = f.badge ? badgesFor(events, { today: today() }) : null;
  const kept = events.filter((e) => matches(e, f, lineups[e.id], editions[e.id]) && (!badged || (badged.get(e.id) ?? []).some((b) => b.id === f.badge)));
  // 'Order added' (the untoggled state): newest added first, ties broken by id so the order is stable.
  if (f.sort === 'none') return [...kept].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  return sortRows(kept, f.sort, f.desc);
}

// The badges someone has earned at least once, in badge order.
function badgeOptions(events: LoggedEvent[]): Array<{ value: BadgeId; label: string }> {
  const earned = new Set<BadgeId>();
  for (const list of badgesFor(events, { today: today() }).values()) for (const b of list) earned.add(b.id);
  return BADGE_ORDER.filter((id) => earned.has(id)).map((id) => ({ value: id, label: BADGE_LABELS[id] }));
}

// The pick lists, built only from values in your own log, most used first.
export interface Options {
  venues: string[];
  cities: string[];
  regions: string[];
  countries: string[];
  artists: Array<{ key: string; name: string }>;
  companions: string[];
  formats: string[];
  settings: string[];
  badges: Array<{ value: BadgeId; label: string }>;
  series: string[];
  years: number[];
}

function byCount(values: string[]): string[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
}

export function filterOptions(events: LoggedEvent[]): Options {
  const names = new Map<string, string>();
  for (const e of events) for (const s of e.seen) if (!names.has(s.key)) names.set(s.key, s.name);
  const years = [...new Set(events.map(eventYear).filter((y): y is number => y !== null))].sort((a, b) => b - a);
  return {
    venues: byCount(events.flatMap((e) => (e.venue ? [e.venue] : []))),
    cities: byCount(events.flatMap((e) => (e.city ? [cityOf(e)!] : []))),
    regions: byCount(events.flatMap((e) => (e.region ? [e.region] : []))),
    countries: byCount(events.flatMap((e) => (e.country ? [e.country] : []))),
    artists: byCount(events.flatMap((e) => e.seen.map((s) => s.key))).map((key) => ({ key, name: names.get(key)! })),
    companions: byCount(events.flatMap((e) => e.companions)),
    formats: byCount(events.flatMap((e) => (formatOf(e) ? [formatOf(e)!] : []))),
    settings: byCount(events.flatMap((e) => (settingLabelOf(e) ? [settingLabelOf(e)!] : []))),
    badges: badgeOptions(events),
    series: byCount(events.flatMap((e) => (e.series ? [e.series] : []))),
    years,
  };
}

export interface WhereSelection {
  country: string;
  region: string;
  city: string;
  venue: string;
}

// Cascading location options: Country -> State -> City -> Venue.
// Top-down selections narrow child lists; unselected parents leave children open.
export function whereOptions(
  events: LoggedEvent[],
  sel: Pick<WhereSelection, 'country' | 'region' | 'city'>,
): { countries: string[]; regions: string[]; cities: string[]; venues: string[] } {
  const countries = byCount(events.flatMap((e) => (e.country ? [e.country] : [])));
  const inCountry = sel.country ? events.filter((e) => fold(e.country ?? '') === fold(sel.country)) : events;
  const regions = byCount(inCountry.flatMap((e) => (e.region ? [e.region] : [])));
  const inRegion = sel.region ? inCountry.filter((e) => fold(e.region ?? '') === fold(sel.region)) : inCountry;
  const cities = byCount(inRegion.flatMap((e) => (e.city ? [cityOf(e)!] : [])));
  const inCity = sel.city ? inRegion.filter((e) => fold(cityOf(e) ?? '') === fold(sel.city)) : inRegion;
  const venues = byCount(inCity.flatMap((e) => (e.venue ? [e.venue] : [])));
  return { countries, regions, cities, venues };
}

// Applies a partial Where change and clears any child selection that no longer
// exists under the newly chosen parent, preventing impossible 0-result states.
export function applyWherePatch(
  events: LoggedEvent[],
  current: WhereSelection,
  patch: Partial<WhereSelection>,
): WhereSelection {
  const next: WhereSelection = { ...current, ...patch };
  const opts = whereOptions(events, { country: next.country, region: '', city: '' });
  if (next.region && !opts.regions.some((r) => fold(r) === fold(next.region))) next.region = '';
  const opts2 = whereOptions(events, { country: next.country, region: next.region, city: '' });
  if (next.city && !opts2.cities.some((c) => fold(c) === fold(next.city))) next.city = '';
  const opts3 = whereOptions(events, { country: next.country, region: next.region, city: next.city });
  if (next.venue && !opts3.venues.some((v) => fold(v) === fold(next.venue))) next.venue = '';
  return next;
}

// The line above the table. Rating and price say how many events they cover.
export interface Summary {
  events: number;
  acts: number; // distinct acts seen
  venues: number;
  firstYear?: number;
  lastYear?: number;
  rated: number;
  averageRating?: number;
  priced: number;
  totalPrice?: number;
  upcoming: number; // not counted above
  toConfirm: number; // over, not counted until you say you went
}

// Counts only events you went to; upcoming ones and ones you haven't
// confirmed are counted apart.
export function summarize(all: LoggedEvent[], day = today(), fx?: FxTable | null): Summary {
  const events = all.filter((e) => attendanceOf(e, day) === 'went');
  const ahead = all.filter((e) => attendanceOf(e, day) === 'upcoming').length;
  const toConfirm = all.filter((e) => attendanceOf(e, day) === 'confirm').length;
  const years = events.map(eventYear).filter((y): y is number => y !== null);
  const ratings = events.flatMap((e) => (typeof e.rating === 'number' ? [e.rating] : []));
  // In US dollars: a price paid in another currency converts at the cached
  // rate, or is left out of the total when there is none.
  const prices = events.flatMap((e) => {
    const usd = typeof e.ticketPrice === 'number' ? toUsd(e.ticketPrice, e.ticketCurrency, fx) : undefined;
    return usd === undefined ? [] : [usd];
  });
  return {
    events: events.length,
    acts: new Set(events.flatMap((e) => e.seen.map((s) => s.key))).size,
    venues: new Set(events.flatMap((e) => (e.venue ? [fold(e.venue)] : []))).size,
    firstYear: years.length ? Math.min(...years) : undefined,
    lastYear: years.length ? Math.max(...years) : undefined,
    rated: ratings.length,
    averageRating: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : undefined,
    priced: prices.length,
    totalPrice: prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) * 100) / 100 : undefined,
    upcoming: ahead,
    toConfirm,
  };
}

// Filters live in the page address so a view can be bookmarked.
export function filtersToQuery(f: TableFilters): string {
  const p = new URLSearchParams();
  if (f.q) p.set('q', f.q);
  if (f.yearFrom !== undefined) p.set('from', String(f.yearFrom));
  if (f.yearTo !== undefined) p.set('to', String(f.yearTo));
  if (f.venue) p.set('venue', f.venue);
  if (f.city) p.set('city', f.city);
  if (f.region) p.set('state', f.region);
  if (f.country) p.set('country', f.country);
  if (f.artist) p.set('artist', f.artist);
  if (f.companion) p.set('with', f.companion);
  if (f.minRating !== undefined) p.set('rating', String(f.minRating));
  for (const field of HAS_FIELDS) {
    const v = f.has[field];
    if (v && v !== 'any') p.set(`has_${field}`, v);
  }
  if (f.needs !== 'any') p.set('needs', f.needs);
  if (f.origin !== 'any') p.set('from_source', f.origin);
  if (f.kind !== 'any') p.set('type', f.kind);
  if (f.format) p.set('format', f.format);
  if (f.setting) p.set('setting', f.setting);
  if (f.badge) p.set('badge', f.badge);
  if (f.series) p.set('series', f.series);
  if (f.went !== 'any') p.set('went', f.went);
  if (f.sort !== 'date' || !f.desc) p.set('sort', f.sort === 'none' ? 'none' : `${f.sort}${f.desc ? '' : ':asc'}`);
  return p.toString();
}

const int = (s: string | null, min: number, max: number) => {
  const n = s === null ? NaN : Number(s);
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined;
};
const oneOf = <T extends string>(s: string | null, values: readonly T[], fallback: T): T =>
  values.includes(s as T) ? (s as T) : fallback;

export function filtersFromQuery(query: string): TableFilters {
  const p = new URLSearchParams(query);
  const has: TableFilters['has'] = {};
  for (const field of HAS_FIELDS) {
    const v = oneOf(p.get(`has_${field}`), ['any', 'yes', 'no'] as const, 'any');
    if (v !== 'any') has[field] = v;
  }
  const [sort, dir] = (p.get('sort') ?? '').split(':');
  return {
    q: p.get('q') ?? '',
    yearFrom: int(p.get('from'), 1900, 3000),
    yearTo: int(p.get('to'), 1900, 3000),
    venue: p.get('venue') ?? '',
    city: p.get('city') ?? '',
    region: p.get('state') ?? '',
    country: p.get('country') ?? '',
    artist: p.get('artist') ?? '',
    companion: p.get('with') ?? '',
    minRating: int(p.get('rating'), 1, 5),
    has,
    needs: oneOf(p.get('needs'), ['any', 'date', 'pick', 'review'] as const, 'any'),
    origin: oneOf(p.get('from_source'), ['any', 'typed', 'email'] as const, 'any'),
    kind: oneOf(p.get('type'), ['any', 'concert', 'festival', 'unknown'] as const, 'any'),
    format: p.get('format') ?? '',
    setting: p.get('setting') ?? '',
    badge: BADGE_ORDER.includes(p.get('badge') as BadgeId) ? (p.get('badge') as BadgeId) : '',
    series: p.get('series') ?? '',
    went: oneOf(p.get('went'), ['any', 'all', 'went', 'upcoming', 'confirm', 'missed'] as const, 'any'),
    sort: oneOf(sort, ['date', 'name', 'venue', 'city', 'seen', 'rating', 'price', 'none'] as const, 'date'),
    desc: dir !== 'asc',
  };
}

export function activeFilterCount(f: TableFilters): number {
  return (
    [f.q, f.venue, f.city, f.region, f.country, f.artist, f.companion, f.format, f.setting, f.badge, f.series].filter(Boolean).length +
    [f.yearFrom, f.yearTo, f.minRating].filter((v) => v !== undefined).length +
    Object.values(f.has).filter((v) => v && v !== 'any').length +
    (f.needs !== 'any' ? 1 : 0) +
    (f.origin !== 'any' ? 1 : 0) +
    (f.kind !== 'any' ? 1 : 0) +
    (f.went !== 'any' ? 1 : 0)
  );
}

// "Fill gaps": what an event is missing, one kind of gap at a time.
export type Gap =
  | 'date'
  | 'venue'
  | 'city'
  | 'place'
  | 'type'
  | 'format'
  | 'seen'
  | 'favourite'
  | 'companions'
  | 'rating'
  | 'price'
  | 'weather'
  | 'review'
  | 'lineup';
// Format is not a typed gap: it is shared on the edition and filled by Fill Formats (docs/specs/format-and-badges.md).
export const GAPS: Gap[] = ['date', 'venue', 'city', 'place', 'type', 'seen', 'review', 'lineup', 'favourite', 'companions', 'rating', 'price', 'weather'];

// Who you saw, your favourite set and a rating wait until you have been.
const AFTER_YOU_WENT: Gap[] = ['seen', 'favourite', 'rating'];

export function hasGap(e: LoggedEvent, gap: Gap, lineup?: LineupSummary, facts?: LineupFacts, offered?: ReadonlySet<string>): boolean {
  if (AFTER_YOU_WENT.includes(gap) && attendanceOf(e, today()) !== 'went') return false;
  switch (gap) {
    case 'date':
      return !e.startDate;
    case 'venue':
      return !e.venue;
    case 'city':
      return !e.city;
    case 'place':
      // A city without its country, or a US or Canadian city without its state.
      return Boolean(e.city) && (!e.country || (!e.region && NORTH_AMERICA.has(fold(e.country))));
    case 'type':
      return !eventScale(e, facts).kind;
    case 'format':
      return !e.editionFormat;
    case 'seen':
      return e.seen.length === 0;
    case 'favourite':
      return e.seen.length > 0 && !e.seen.some((s) => s.favourite);
    case 'companions':
      return e.companions.length === 0;
    case 'rating':
      return typeof e.rating !== 'number';
    case 'price':
      return typeof e.ticketPrice !== 'number';
    case 'weather':
      // Only events it can be looked up for: a past date and a city.
      return !e.weather && Boolean(e.startDate && e.city) && e.startDate! < today();
    case 'review':
      return lineup?.status === 'needs_review' && !e.editionId;
    case 'lineup':
      // The server offers a catalog act named in the edition's name that its lineup lacks.
      return Boolean(e.editionId && offered?.has(e.editionId));
  }
}

export function gapCounts(
  events: LoggedEvent[],
  lineups: Record<string, LineupSummary> = {},
  editions: Record<string, LineupFacts> = {},
  offered?: ReadonlySet<string>,
): Record<Gap, number> {
  const out = Object.fromEntries(GAPS.map((g) => [g, 0])) as Record<Gap, number>;
  for (const e of events) for (const g of GAPS) if (hasGap(e, g, lineups[e.id], editions[e.id], offered)) out[g] += 1;
  return out;
}

// Events that can start a lineup lookup from the Table: dated, no confirmed
// lineup, and no lookup that is running, waiting or ready for review.
export function canFindLineup(e: LoggedEvent, lineup?: LineupSummary): boolean {
  if (e.editionId || (!e.year && !e.startDate)) return false;
  return !lineup || lineup.status === 'failed';
}

// What a state-and-country lookup adds to an event: only the parts it is
// missing, and the city without the state or country written after it.
export function placePatch(
  e: Pick<LoggedEvent, 'city' | 'region' | 'country'>,
  g: { city: string; region?: string; country?: string },
): { city?: string; region?: string; country?: string } | null {
  const patch: { city?: string; region?: string; country?: string } = {};
  if (e.city && e.city !== g.city && e.city.includes(',')) patch.city = g.city;
  if (!e.region && g.region) patch.region = g.region;
  if (!e.country && g.country) patch.country = g.country;
  return Object.keys(patch).length ? patch : null;
}

// Events whose research (a batch run, or "Look again") is waiting for your tap: a year and a city, no full
// date, and candidates the sources found. Nothing is applied until you pick one.
const FULL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function batchResultsWaiting(events: LoggedEvent[]): LoggedEvent[] {
  return events.filter(
    (e) => e.details.status === 'choose' && !FULL_DATE_RE.test(e.startDate ?? '') && Boolean(e.year) && Boolean(e.city) && e.details.candidates.length > 0,
  );
}

export interface MonthEventGroup {
  key: string; // e.g. '2026-10', '2026-00', 'undated'
  month: number | null; // 1..12 or null
  label: string; // 'October', 'Month not known', 'No date yet'
  events: LoggedEvent[];
}

export interface YearEventGroup {
  key: string; // e.g. '2026', 'undated'
  year: number | null;
  label: string; // '2026' or 'No date yet'
  count: number;
  months: MonthEventGroup[];
}

const START_YM_RE = /^(\d{4})-(\d{2})/;

// Extracts { year, month } from startDate first, then explicit year/month fields. Missing parts stay null.
export function eventYearMonth(
  e: Pick<LoggedEvent, 'startDate' | 'year' | 'month'>,
): { year: number | null; month: number | null } {
  const m = e.startDate ? START_YM_RE.exec(e.startDate) : null;
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    return { year, month: month >= 1 && month <= 12 ? month : null };
  }
  if (typeof e.year === 'number') {
    const month = typeof e.month === 'number' && e.month >= 1 && e.month <= 12 ? e.month : null;
    return { year: e.year, month };
  }
  return { year: null, month: null };
}

// Groups rows by Year -> Month in order of first appearance, preserving the input sort order.
export function groupEventsByYearMonth(rows: LoggedEvent[]): YearEventGroup[] {
  const years: YearEventGroup[] = [];
  const yearMap = new Map<string, YearEventGroup>();

  for (const e of rows) {
    const { year, month } = eventYearMonth(e);
    const yKey = year !== null ? String(year) : 'undated';
    let yGroup = yearMap.get(yKey);
    if (!yGroup) {
      yGroup = {
        key: yKey,
        year,
        label: year !== null ? String(year) : 'No date yet',
        count: 0,
        months: [],
      };
      yearMap.set(yKey, yGroup);
      years.push(yGroup);
    }
    yGroup.count += 1;

    const mKey =
      year === null
        ? 'undated'
        : `${year}-${String(month ?? 0).padStart(2, '0')}`;
    let mGroup = yGroup.months.find((g) => g.key === mKey);
    if (!mGroup) {
      const mLabel =
        year === null
          ? 'No date yet'
          : month !== null
            ? MONTH_NAMES[month - 1]
            : 'Month not known';
      mGroup = { key: mKey, month, label: mLabel, events: [] };
      yGroup.months.push(mGroup);
    }
    mGroup.events.push(e);
  }

  return years;
}

export interface SortGroup {
  key: string;
  label: string;
  events: LoggedEvent[];
}

export function priceCluster(price: number | null | undefined): { key: string; label: string } {
  if (price == null) return { key: 'none', label: 'No price' };
  if (price === 0) return { key: 'free', label: 'Free' };
  if (price < 50) return { key: 'under-50', label: 'Under $50' };
  if (price < 100) return { key: '50-99', label: '$50–$99' };
  if (price < 200) return { key: '100-199', label: '$100–$199' };
  if (price < 500) return { key: '200-499', label: '$200–$499' };
  return { key: '500-plus', label: '$500+' };
}

export function ratingGroupLabel(rating: number | null | undefined): { key: string; label: string } {
  if (rating == null) return { key: 'unrated', label: 'Not rated' };
  if (rating === 1) return { key: '1', label: '1 star' };
  return { key: String(rating), label: `${rating} stars` };
}

export function eventLetterGroup(e: LoggedEvent): { key: string; label: string } {
  const first = fold(eventTitle(e)).toUpperCase().charAt(0);
  if (/^[A-Z]$/.test(first)) return { key: first, label: first };
  return { key: '#', label: '#' };
}

function createdYearMonth(createdAt?: string): { year: number | null; month: number | null } {
  const m = createdAt ? START_YM_RE.exec(createdAt) : null;
  if (!m) return { year: null, month: null };
  const year = Number(m[1]);
  const month = Number(m[2]);
  return { year, month: month >= 1 && month <= 12 ? month : null };
}

// Groups rows by Year -> Month using createdAt (for "Order added" sort), preserving input order.
export function groupEventsByCreatedYearMonth(rows: LoggedEvent[]): YearEventGroup[] {
  const years: YearEventGroup[] = [];
  const yearMap = new Map<string, YearEventGroup>();

  for (const e of rows) {
    const { year, month } = createdYearMonth(e.createdAt);
    const yKey = year !== null ? String(year) : 'unknown';
    let yGroup = yearMap.get(yKey);
    if (!yGroup) {
      yGroup = {
        key: yKey,
        year,
        label: year !== null ? String(year) : 'Date added not known',
        count: 0,
        months: [],
      };
      yearMap.set(yKey, yGroup);
      years.push(yGroup);
    }
    yGroup.count += 1;

    const mKey =
      year === null
        ? 'unknown'
        : `${year}-${String(month ?? 0).padStart(2, '0')}`;
    let mGroup = yGroup.months.find((g) => g.key === mKey);
    if (!mGroup) {
      const mLabel =
        year === null
          ? 'Date added not known'
          : month !== null
            ? MONTH_NAMES[month - 1]
            : 'Month not known';
      mGroup = { key: mKey, month, label: mLabel, events: [] };
      yGroup.months.push(mGroup);
    }
    mGroup.events.push(e);
  }

  return years;
}

function sortGroupMeta(e: LoggedEvent, sort: SortChoice): { key: string; label: string } {
  switch (sort) {
    case 'date': {
      const y = eventYear(e);
      return y !== null ? { key: String(y), label: String(y) } : { key: 'undated', label: 'No date yet' };
    }
    case 'name':
      return eventLetterGroup(e);
    case 'venue': {
      const v = e.venue?.trim();
      return v ? { key: fold(v), label: v } : { key: 'none', label: 'Venue not known' };
    }
    case 'city': {
      const c = cityOf(e);
      return c ? { key: fold(c), label: c } : { key: 'none', label: 'City not known' };
    }
    case 'rating':
      return ratingGroupLabel(e.rating);
    case 'price':
      return priceCluster(e.ticketPrice);
    case 'none': {
      const { year, month } = createdYearMonth(e.createdAt);
      if (year === null) return { key: 'unknown', label: 'Date added not known' };
      if (month === null) return { key: `${year}-00`, label: String(year) };
      return { key: `${year}-${String(month).padStart(2, '0')}`, label: `${MONTH_NAMES[month - 1]} ${year}` };
    }
    case 'seen':
      return { key: 'all', label: '' };
  }
}

// Groups contiguous runs of sorted rows for section headers without altering row order.
// Returns null for 'seen' (no grouping).
export function groupEventsForSort(rows: LoggedEvent[], sort: SortChoice): SortGroup[] | null {
  if (sort === 'seen') return null;
  const groups: SortGroup[] = [];
  for (const e of rows) {
    const meta = sortGroupMeta(e, sort);
    const last = groups[groups.length - 1];
    if (last && last.key === meta.key) {
      last.events.push(e);
    } else {
      groups.push({ key: meta.key, label: meta.label, events: [e] });
    }
  }
  return groups;
}

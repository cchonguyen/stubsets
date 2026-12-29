// Gig Poster Studio pure view-model (docs/specs/gig-poster-studio.md).
// Single deterministic source of truth shared by the 4 React DOM templates and
// the Canvas 2D PNG exporter. Browser-safe: zero Node imports, zero I/O.

import type { LoggedEvent } from '../server/events/types';
import type { LogoTreatment } from '../server/lineup/types';
import { eventScale } from '../server/events/scale';
import { cityWithRegion } from '../server/events/regions';
import { MONTH_SHORT } from '../server/lineup/months';
import { FORMATS } from '../shared/formats';
import { eventYear, formatOf } from './format';
import { eventTitle } from './series';
import { pastEvents } from './stats';
import { resolveArtistPortraits, type MemberPortraitsResponse } from './portraits';
import { logoUrlsForKey } from './logoUpload';
import { barcodeBars } from './ticket';
import { parseMode, parseStubStyle, resolveMode } from './theme';
import { isCiphertext } from './vault';

export type PosterTemplateId = 'swiss' | 'riso' | 'tour' | 'thermal';
export type PosterRatio = '4:5' | '9:16';
export type PosterPressId = 'riso_classic' | 'stubsets_native' | 'hatch_ochre' | 'acid_club' | 'thermal_ink';
export type PosterFilter = 'all' | 'festivals' | 'nightlife';
export type PosterScope = { kind: 'year'; year: number } | { kind: 'all_time' };
export type PosterDensity = 'sparse' | 'typical' | 'heavy' | 'overflow';
export type PosterDatePrecision = 'exact' | 'month' | 'year' | 'undated';

export interface PosterTemplateDef {
  id: PosterTemplateId;
  label: string;
}

export const POSTER_TEMPLATES: readonly PosterTemplateDef[] = [
  { id: 'swiss', label: 'Swiss' },
  { id: 'riso', label: 'Riso Bill' },
  { id: 'tour', label: 'Tour Print' },
  { id: 'thermal', label: 'Thermal' },
];

export const POSTER_FILTERS: readonly { id: PosterFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'festivals', label: 'Festivals' },
  { id: 'nightlife', label: 'Nightlife' },
];

export interface PosterPress {
  id: PosterPressId;
  label: string;
  paper: string;
  ink: string;
  inkMuted: string;
  spot1: string;
  spot2: string;
  isDark: boolean;
  blendMode: 'multiply' | 'screen';
}

export const POSTER_PRESSES: readonly PosterPress[] = [
  {
    id: 'riso_classic',
    label: 'Riso Classic',
    paper: '#F4EFE6',
    ink: '#16141A',
    inkMuted: '#57534E',
    spot1: '#1E40AF',
    spot2: '#C81463',
    isDark: false,
    blendMode: 'multiply',
  },
  {
    id: 'stubsets_native',
    label: 'StubSets Native',
    paper: '#0E0E12',
    ink: '#EDEDF0',
    inkMuted: '#A1A1AA',
    spot1: '#A78BFA',
    spot2: '#F472B6',
    isDark: true,
    blendMode: 'screen',
  },
  {
    id: 'hatch_ochre',
    label: 'Hatch Ochre',
    paper: '#EFE7D6',
    ink: '#1C1917',
    inkMuted: '#57534E',
    spot1: '#C2410C',
    spot2: '#0F766E',
    isDark: false,
    blendMode: 'multiply',
  },
  {
    id: 'acid_club',
    label: 'Acid Warehouse',
    paper: '#0A0A0D',
    ink: '#F4F4F5',
    inkMuted: '#A1A1AA',
    spot1: '#C4F82A',
    spot2: '#38BDF8',
    isDark: true,
    blendMode: 'screen',
  },
  {
    id: 'thermal_ink',
    label: 'Thermal Receipt',
    paper: '#F6F5F0',
    ink: '#111113',
    inkMuted: '#52525B',
    spot1: '#DC2626',
    spot2: '#52525B',
    isDark: false,
    blendMode: 'multiply',
  },
];

const PRESS_BY_ID = new Map<PosterPressId, PosterPress>(POSTER_PRESSES.map((p) => [p.id, p]));
const NIGHTLIFE_FORMAT_KEYS = new Set(FORMATS.filter((f) => f.group === 'nightlife').map((f) => f.key));

export function pressById(id: PosterPressId): PosterPress {
  return PRESS_BY_ID.get(id) ?? POSTER_PRESSES[0];
}

export interface GigPosterOptions {
  template: PosterTemplateId;
  ratio: PosterRatio;
  press: PosterPressId;
  scope: PosterScope;
  filter: PosterFilter;
  highlightFavorites: boolean;
  proportionalScale: boolean;
  misregistrationPx: number;
  showGrain: boolean;
  showPortrait: boolean;
  showLogos: boolean;
  shareSafe: boolean;
}

export interface PersistedGigPosterPrefs {
  template: PosterTemplateId;
  press: PosterPressId;
  ratio: PosterRatio;
  showGrain: boolean;
  showPortrait: boolean;
  showLogos: boolean;
}

export const GIG_POSTER_PREFS_KEY = 'livearchive.gigPoster.v1';

export interface PrefStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function defaultPressForTheme(opts?: {
  stubStyle?: string | null;
  themeMode?: string | null;
  resolvedTheme?: 'dark' | 'light' | null;
  systemLight?: boolean;
}): PosterPressId {
  let stub = opts?.stubStyle;
  let theme = opts?.resolvedTheme;
  if (typeof document !== 'undefined') {
    if (stub === undefined) stub = document.documentElement.dataset.stub ?? null;
    if (theme === undefined && !opts?.themeMode) {
      const dt = document.documentElement.dataset.theme;
      if (dt === 'light' || dt === 'dark') theme = dt;
    }
  }
  const parsedStub = parseStubStyle(stub);
  if (parsedStub === 'thermal') return 'thermal_ink';
  if (parsedStub === 'riso') return 'riso_classic';
  if (!theme) {
    const sysLight =
      opts?.systemLight ??
      (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: light)').matches
        : false);
    theme = resolveMode(parseMode(opts?.themeMode), sysLight);
  }
  return theme === 'light' ? 'hatch_ochre' : 'stubsets_native';
}

const VALID_TEMPLATES = new Set<string>(POSTER_TEMPLATES.map((t) => t.id));
const VALID_PRESSES = new Set<string>(POSTER_PRESSES.map((p) => p.id));

export function loadGigPosterPrefs(storage?: PrefStorage | null): Partial<PersistedGigPosterPrefs> {
  const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!s) return {};
  try {
    const raw = s.getItem(GIG_POSTER_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Partial<PersistedGigPosterPrefs> = {};
    if (typeof parsed.template === 'string' && VALID_TEMPLATES.has(parsed.template)) {
      out.template = parsed.template as PosterTemplateId;
    }
    if (typeof parsed.press === 'string' && VALID_PRESSES.has(parsed.press)) {
      out.press = parsed.press as PosterPressId;
    }
    if (parsed.ratio === '4:5' || parsed.ratio === '9:16') {
      out.ratio = parsed.ratio;
    }
    if (typeof parsed.showGrain === 'boolean') out.showGrain = parsed.showGrain;
    if (typeof parsed.showPortrait === 'boolean') out.showPortrait = parsed.showPortrait;
    if (typeof parsed.showLogos === 'boolean') out.showLogos = parsed.showLogos;
    return out;
  } catch {
    return {};
  }
}

export function saveGigPosterPrefs(prefs: PersistedGigPosterPrefs, storage?: PrefStorage | null): void {
  const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!s) return;
  try {
    // Only persist visual preferences; never persist shareSafe.
    const clean: PersistedGigPosterPrefs = {
      template: prefs.template,
      press: prefs.press,
      ratio: prefs.ratio,
      showGrain: Boolean(prefs.showGrain),
      showPortrait: Boolean(prefs.showPortrait),
      showLogos: Boolean(prefs.showLogos),
    };
    s.setItem(GIG_POSTER_PREFS_KEY, JSON.stringify(clean));
  } catch {
    // Blocked or full storage: skip silently.
  }
}

export function posterFileName(scope: PosterScope, template: PosterTemplateId, ratio: PosterRatio): string {
  const scopeSlug = scope.kind === 'year' ? String(scope.year) : 'all-time';
  const ratioSlug = ratio === '9:16' ? '9x16' : '4x5';
  return `stubsets-${scopeSlug}-${template}-${ratioSlug}.png`;
}

export interface PosterLogo {
  logoKey: string;
  url512: string;
  url1024: string;
  width?: number;
  height?: number;
  treatment: LogoTreatment;
  label: string;
  count: number;
}

export interface PosterArtist {
  key: string;
  name: string;
  count: number; // unique attended events (events.length)
  sets: number; // total sets seen
  favourite: boolean;
  headliner: boolean;
  tier: 1 | 2 | 3;
}

export interface PosterPortrait {
  key: string;
  name: string;
  urlLg: string;
}

export interface PosterMonthCell {
  month: number; // 1..12
  short: string;
  count: number;
}

export interface PosterShowRow {
  id: string;
  title: string;
  dateLabel: string;
  datePrecision: PosterDatePrecision;
  venue?: string;
  city?: string;
  format?: string;
  isFestival: boolean;
  logo?: PosterLogo;
  /** Only set when shareSafe === false, tourColumns === 1, and rating === 5. */
  fiveStar?: true;
}

export interface PosterFormatRow {
  label: string;
  count: number;
  share: number;
}

export interface PosterNamedCount {
  label: string;
  count: number;
}

export interface PosterKeepsake {
  topCrew: Array<{ name: string; count: number }>;
  avgRating?: number;
  ratedCount: number;
}

export interface GigPosterModel {
  options: GigPosterOptions;
  press: PosterPress;
  empty: boolean;
  scopeLabel: string;
  filterLabel: string;
  density: PosterDensity;
  totals: {
    shows: number;
    acts: number;
    venues: number;
    cities: number;
    festivals: number;
  };
  months: PosterMonthCell[];
  yearOnlyCount: number;
  undatedCount: number;
  /** Top artists for Swiss roster (up to 12 in 4:5, 14 in 9:16). */
  swissArtists: PosterArtist[];
  /** Tiered lineup for Riso Bill. */
  riso: {
    tier1: PosterArtist[];
    tier2: PosterArtist[];
    tier3: PosterArtist[];
    tight: boolean;
    moreActs: number;
    totalActs: number;
  };
  /** Chronological rows for Tour Print and Thermal. */
  tour: {
    columns: 1 | 2;
    rows: PosterShowRow[];
    moreDates: number;
    totalDates: number;
  };
  /** Format breakdown for Thermal. */
  formats: PosterFormatRow[];
  /** Top cities and venues for Swiss 9:16 expansion zone. */
  topCities: PosterNamedCount[];
  topVenues: PosterNamedCount[];
  /** Deterministic barcode bars for Thermal. */
  barcode: number[];
  /** Resolved #1 artist large portrait (Riso Bill only, null when unavailable or disabled). */
  portrait: PosterPortrait | null;
  hasAvailablePortrait: boolean;
  /** Resolved festival logos (Swiss & Tour Print, empty when unavailable, disabled, or sample mode). */
  logos: PosterLogo[];
  hasAvailableLogos: boolean;
  /** Strictly undefined when shareSafe === true or when no unlocked companions/ratings exist. */
  keepsake?: PosterKeepsake;
}

const fold = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function matchesPosterFilter(e: LoggedEvent, filter: PosterFilter): boolean {
  if (filter === 'all') return true;
  const isFestival =
    eventScale(e).kind === 'festival' ||
    e.editionFormat === 'festival' ||
    e.editionFormat === 'camping_festival';
  if (filter === 'festivals') return isFestival;
  return !isFestival && Boolean(e.editionFormat && NIGHTLIFE_FORMAT_KEYS.has(e.editionFormat));
}

function classifyDate(e: LoggedEvent): {
  precision: PosterDatePrecision;
  month: number | null;
  label: string;
  sortKey: string;
} {
  if (e.startDate && /^\d{4}-\d{2}-\d{2}$/.test(e.startDate)) {
    const m = Number(e.startDate.slice(5, 7));
    const d = Number(e.startDate.slice(8, 10));
    const mon = MONTH_SHORT[m - 1]?.toUpperCase() ?? '';
    return {
      precision: 'exact',
      month: m >= 1 && m <= 12 ? m : null,
      label: mon ? `${mon} ${String(d).padStart(2, '0')}` : e.startDate,
      sortKey: `0:${e.startDate}`,
    };
  }
  if (e.year && e.month && e.month >= 1 && e.month <= 12) {
    const mon = MONTH_SHORT[e.month - 1]?.toUpperCase() ?? '';
    return {
      precision: 'month',
      month: e.month,
      label: mon || `${e.year}-${String(e.month).padStart(2, '0')}`,
      sortKey: `0:${e.year}-${String(e.month).padStart(2, '0')}-99`,
    };
  }
  if (e.year) {
    return {
      precision: 'year',
      month: null,
      label: 'YEAR ONLY',
      sortKey: `1:${e.year}`,
    };
  }
  return {
    precision: 'undated',
    month: null,
    label: 'UNDATED',
    sortKey: '2:',
  };
}

function buildNamedCounts(values: Array<string | undefined>, limit: number): PosterNamedCount[] {
  const map = new Map<string, { count: number; spellings: Map<string, number> }>();
  for (const raw of values) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = fold(trimmed);
    const entry = map.get(key) ?? { count: 0, spellings: new Map() };
    entry.count += 1;
    entry.spellings.set(trimmed, (entry.spellings.get(trimmed) ?? 0) + 1);
    map.set(key, entry);
  }
  return [...map.values()]
    .map((g) => ({
      label: [...g.spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
      count: g.count,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit);
}

export interface BuildGigPosterContext {
  today: string;
  portraits?: Partial<MemberPortraitsResponse> | null;
  sampleMode?: boolean;
}

export function buildGigPosterModel(
  events: LoggedEvent[],
  options: GigPosterOptions,
  ctx: BuildGigPosterContext,
): GigPosterModel {
  const press = pressById(options.press);
  const sampleMode = Boolean(ctx.sampleMode);
  const attended = pastEvents(events, ctx.today);

  const inScope = attended.filter((e) => {
    if (options.scope.kind === 'all_time') return true;
    return eventYear(e) === options.scope.year;
  });
  const filtered = inScope.filter((e) => matchesPosterFilter(e, options.filter));

  const scopeLabel = options.scope.kind === 'year' ? String(options.scope.year) : 'ALL TIME';
  const filterLabel = POSTER_FILTERS.find((f) => f.id === options.filter)?.label ?? 'All';

  const months: PosterMonthCell[] = MONTH_SHORT.map((short, idx) => ({
    month: idx + 1,
    short: short.toUpperCase(),
    count: 0,
  }));

  if (filtered.length === 0) {
    const scopeKey = options.scope.kind === 'year' ? String(options.scope.year) : 'all-time';
    return {
      options,
      press,
      empty: true,
      scopeLabel,
      filterLabel,
      density: 'sparse',
      totals: { shows: 0, acts: 0, venues: 0, cities: 0, festivals: 0 },
      months,
      yearOnlyCount: 0,
      undatedCount: 0,
      swissArtists: [],
      riso: { tier1: [], tier2: [], tier3: [], tight: false, moreActs: 0, totalActs: 0 },
      tour: { columns: 1, rows: [], moreDates: 0, totalDates: 0 },
      formats: [],
      topCities: [],
      topVenues: [],
      barcode: barcodeBars(`gig-poster-${scopeKey}-${options.filter}-0`),
      portrait: null,
      hasAvailablePortrait: false,
      logos: [],
      hasAvailableLogos: false,
    };
  }

  let yearOnlyCount = 0;
  let undatedCount = 0;
  let festivalsCount = 0;
  const venueSet = new Set<string>();
  const citySet = new Set<string>();
  const formatCounts = new Map<string, number>();

  // Collect logos directly from LoggedEvent (suppressed in sample mode).
  const logoMap = new Map<string, PosterLogo>();
  const eventLogoByEventId = new Map<string, PosterLogo>();

  const classified = filtered.map((e) => {
    const date = classifyDate(e);
    if (date.month !== null) months[date.month - 1].count += 1;
    else if (date.precision === 'year') yearOnlyCount += 1;
    else undatedCount += 1;

    const isFestival =
      eventScale(e).kind === 'festival' ||
      e.editionFormat === 'festival' ||
      e.editionFormat === 'camping_festival';
    if (isFestival) festivalsCount += 1;

    if (e.venue?.trim()) venueSet.add(fold(e.venue));
    const city = cityWithRegion(e.city, e.region);
    if (city) citySet.add(fold(city));

    const fmt = formatOf(e);
    if (fmt) formatCounts.set(fmt, (formatCounts.get(fmt) ?? 0) + 1);

    if (!sampleMode && e.logoKey) {
      const urls = logoUrlsForKey(e.logoKey);
      if (urls) {
        const existing = logoMap.get(e.logoKey);
        if (existing) {
          existing.count += 1;
          eventLogoByEventId.set(e.id, existing);
        } else {
          const logo: PosterLogo = {
            logoKey: e.logoKey,
            url512: urls.url512,
            url1024: urls.url1024,
            ...(typeof e.logoWidth === 'number' && e.logoWidth > 0 ? { width: e.logoWidth } : {}),
            ...(typeof e.logoHeight === 'number' && e.logoHeight > 0 ? { height: e.logoHeight } : {}),
            treatment: e.logoTreatment ?? 'full_color',
            label: e.seriesBrand?.trim() || e.series?.trim() || eventTitle(e),
            count: 1,
          };
          logoMap.set(e.logoKey, logo);
          eventLogoByEventId.set(e.id, logo);
        }
      }
    }

    return { event: e, date, city, fmt, isFestival };
  });

  // Sort chronological for Tour Print / Thermal; newest-first for artist name spelling (matching artists.ts).
  const chronological = [...classified].sort(
    (a, b) => a.date.sortKey.localeCompare(b.date.sortKey) || a.event.createdAt.localeCompare(b.event.createdAt),
  );
  const newestFirst = [...classified].sort(
    (a, b) => b.date.sortKey.localeCompare(a.date.sortKey) || b.event.createdAt.localeCompare(a.event.createdAt),
  );

  // Aggregate artists strictly from e.seen (never s.guests).
  const artistAcc = new Map<
    string,
    {
      key: string;
      name: string;
      eventIds: Set<string>;
      sets: number;
      favourite: boolean;
      headliner: boolean;
    }
  >();
  for (const { event: e } of newestFirst) {
    for (const s of e.seen) {
      let a = artistAcc.get(s.key);
      if (!a) {
        a = {
          key: s.key,
          name: s.name,
          eventIds: new Set(),
          sets: 0,
          favourite: false,
          headliner: false,
        };
        artistAcc.set(s.key, a);
      }
      a.eventIds.add(e.id);
      a.sets += 1;
      if (s.favourite) a.favourite = true;
      if (s.role === 'headliner') a.headliner = true;
    }
  }

  const rankedBase = [...artistAcc.values()]
    .map((a) => ({
      key: a.key,
      name: a.name,
      count: a.eventIds.size,
      sets: a.sets,
      favourite: a.favourite,
      headliner: a.headliner,
    }))
    .sort(
      (a, b) =>
        b.count - a.count ||
        b.sets - a.sets ||
        Number(b.favourite) - Number(a.favourite) ||
        Number(b.headliner) - Number(a.headliner) ||
        a.name.localeCompare(b.name),
    );

  // Assign deterministic Riso billing tiers.
  const maxCount = rankedBase[0]?.count ?? 0;
  let tier1TwoCount = 0;
  const tieredArtists: PosterArtist[] = rankedBase.map((a) => {
    let tier: 1 | 2 | 3;
    if (maxCount <= 1) {
      tier = a.favourite || a.headliner ? 1 : 2;
    } else if (maxCount === 2) {
      if (a.count === 2 && tier1TwoCount < 4) {
        tier = 1;
        tier1TwoCount += 1;
      } else if (a.count === 2 || a.favourite || a.headliner) {
        tier = 2;
      } else {
        tier = 3;
      }
    } else {
      if (a.count >= 3) tier = 1;
      else if (a.count === 2 || a.favourite || a.headliner) tier = 2;
      else tier = 3;
    }
    return { ...a, tier };
  });

  const risoCap = options.ratio === '9:16' ? 64 : 48;
  const risoTight = tieredArtists.length > (options.ratio === '9:16' ? 52 : 36);
  const visibleRiso = tieredArtists.slice(0, risoCap);
  const moreActs = Math.max(0, tieredArtists.length - visibleRiso.length);

  // Adaptive density & Tour Print routing.
  const n = filtered.length;
  const density: PosterDensity = n <= 6 ? 'sparse' : n <= 14 ? 'typical' : n <= 32 ? 'heavy' : 'overflow';
  const tourColumns: 1 | 2 = n >= 15 ? 2 : 1;
  const tourThreshold = options.ratio === '9:16' ? 38 : 32;
  const tourCap = options.ratio === '9:16' ? 38 : 30;
  const slicedTour = chronological.length > tourThreshold ? chronological.slice(0, tourCap) : chronological;
  const moreDates = Math.max(0, chronological.length - slicedTour.length);

  const tourRows: PosterShowRow[] = slicedTour.map(({ event: e, date, city, fmt, isFestival }) => {
    const logo = options.showLogos ? eventLogoByEventId.get(e.id) : undefined;
    const showFiveStar = !options.shareSafe && tourColumns === 1 && e.rating === 5;
    return {
      id: e.id,
      title: eventTitle(e),
      dateLabel: date.label,
      datePrecision: date.precision,
      ...(e.venue?.trim() ? { venue: e.venue.trim() } : {}),
      ...(city ? { city } : {}),
      ...(fmt ? { format: fmt } : {}),
      isFestival,
      ...(logo ? { logo } : {}),
      ...(showFiveStar ? { fiveStar: true as const } : {}),
    };
  });

  // Top artist portrait (Riso Bill) via resolveArtistPortraits, mode === 'single' only.
  let availablePortrait: PosterPortrait | null = null;
  if (!sampleMode && tieredArtists[0] && ctx.portraits) {
    const top = tieredArtists[0];
    const resolved = resolveArtistPortraits({ key: top.key, name: top.name }, ctx.portraits, { size: 256 });
    const singleUrlLg = resolved.mode === 'single' ? resolved.items[0]?.urlLg : undefined;
    if (singleUrlLg) {
      availablePortrait = { key: top.key, name: top.name, urlLg: singleUrlLg };
    }
  }

  const allLogos = [...logoMap.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const hasAvailableLogos = !sampleMode && allLogos.length > 0;
  const logos = hasAvailableLogos && options.showLogos ? allLogos.slice(0, 6) : [];

  // Format breakdown for Thermal (omit unset/0 buckets).
  const formats: PosterFormatRow[] = [...formatCounts.entries()]
    .map(([label, count]) => ({ label, count, share: count / filtered.length }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  // Personal Keepsake (strictly omitted when shareSafe === true).
  let keepsake: PosterKeepsake | undefined;
  if (!options.shareSafe) {
    const crewAcc = new Map<string, { count: number; spellings: Map<string, number> }>();
    const ratings: number[] = [];
    for (const e of filtered) {
      if (typeof e.rating === 'number' && Number.isFinite(e.rating) && e.rating > 0) {
        ratings.push(e.rating);
      }
      if (e.peopleLocked) continue;
      const seenOnEvent = new Set<string>();
      for (const raw of e.companions) {
        if (!raw) continue;
        if (isCiphertext(raw as unknown)) continue;
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const k = fold(trimmed);
        if (!k || seenOnEvent.has(k)) continue;
        seenOnEvent.add(k);
        const entry = crewAcc.get(k) ?? { count: 0, spellings: new Map() };
        entry.count += 1;
        entry.spellings.set(trimmed, (entry.spellings.get(trimmed) ?? 0) + 1);
        crewAcc.set(k, entry);
      }
    }
    const topCrew = [...crewAcc.values()]
      .map((g) => ({
        name: [...g.spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
        count: g.count,
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 3);
    const avgRating = ratings.length
      ? Math.round((ratings.reduce((sum, r) => sum + r, 0) / ratings.length) * 10) / 10
      : undefined;
    if (topCrew.length > 0 || avgRating !== undefined) {
      keepsake = {
        topCrew,
        ...(avgRating !== undefined ? { avgRating } : {}),
        ratedCount: ratings.length,
      };
    }
  }

  const scopeKey = options.scope.kind === 'year' ? String(options.scope.year) : 'all-time';

  return {
    options,
    press,
    empty: false,
    scopeLabel,
    filterLabel,
    density,
    totals: {
      shows: filtered.length,
      acts: tieredArtists.length,
      venues: venueSet.size,
      cities: citySet.size,
      festivals: festivalsCount,
    },
    months,
    yearOnlyCount,
    undatedCount,
    swissArtists: tieredArtists.slice(0, options.ratio === '9:16' ? 14 : 12),
    riso: {
      tier1: visibleRiso.filter((a) => a.tier === 1),
      tier2: visibleRiso.filter((a) => a.tier === 2),
      tier3: visibleRiso.filter((a) => a.tier === 3),
      tight: risoTight,
      moreActs,
      totalActs: tieredArtists.length,
    },
    tour: {
      columns: tourColumns,
      rows: tourRows,
      moreDates,
      totalDates: chronological.length,
    },
    formats,
    topCities: buildNamedCounts(
      classified.map((c) => c.city),
      5,
    ),
    topVenues: buildNamedCounts(
      classified.map((c) => c.event.venue),
      5,
    ),
    barcode: barcodeBars(`gig-poster-${scopeKey}-${options.filter}-${filtered.length}`),
    portrait: options.showPortrait ? availablePortrait : null,
    hasAvailablePortrait: availablePortrait !== null,
    logos,
    hasAvailableLogos,
    ...(keepsake ? { keepsake } : {}),
  };
}

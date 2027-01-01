// The header's navigation model: which page is open, which section it sits
// in, and how a page is named in the address (?view=table). Pure logic, so the
// header can read it and the rules can be tested without the browser.

export type Section = 'library' | 'explore' | 'share';

// The four Journey views (Month, Heatmap, River, Map) are pages of their
// own in ?view=, while the Explore strip groups them under one Journey tab.
export const TIMELINE_PAGES = ['month', 'heatmap', 'river', 'map'] as const;
export type TimelinePage = (typeof TIMELINE_PAGES)[number];

export const SHARE_PAGES = ['poster', 'event-card', 'year-genres', 'most-seen', 'public-link'] as const;
export type SharePageId = (typeof SHARE_PAGES)[number];

export type Page =
  | 'home'
  | 'summary'
  | 'table'
  | 'manage'
  | 'log'
  | 'stats'
  | TimelinePage
  | 'artists'
  | 'genres'
  | SharePageId;

export type SubPage = Exclude<Page, 'home' | 'log'>;
export type StripTab = Exclude<SubPage, TimelinePage> | 'journey';

export const isTimelinePage = (page: Page): page is TimelinePage =>
  (TIMELINE_PAGES as readonly string[]).includes(page);

export const isSharePage = (page: Page): page is SharePageId =>
  (SHARE_PAGES as readonly string[]).includes(page);

// Subtabs in the order each section's strip shows them.
export const SECTIONS: Record<Section, { label: string; pages: SubPage[]; first: SubPage }> = {
  library: { label: 'Library', pages: ['summary', 'table', 'manage'], first: 'summary' },
  explore: { label: 'Explore', pages: ['stats', 'month', 'heatmap', 'river', 'map', 'artists', 'genres'], first: 'stats' },
  share: { label: 'Share', pages: ['poster', 'event-card', 'year-genres', 'most-seen', 'public-link'], first: 'poster' },
};

const PAGE_SECTION: Record<SubPage, Section> = {
  summary: 'library',
  table: 'library',
  manage: 'library',
  stats: 'explore',
  month: 'explore',
  heatmap: 'explore',
  river: 'explore',
  map: 'explore',
  artists: 'explore',
  genres: 'explore',
  poster: 'share',
  'event-card': 'share',
  'year-genres': 'share',
  'most-seen': 'share',
  'public-link': 'share',
};

export const PAGES: Page[] = [
  'home',
  'summary',
  'table',
  'manage',
  'log',
  'stats',
  'month',
  'heatmap',
  'river',
  'map',
  'artists',
  'genres',
  'poster',
  'event-card',
  'year-genres',
  'most-seen',
  'public-link',
];

export const PAGE_LABELS: Record<Page, string> = {
  home: 'Home',
  summary: 'Summary',
  table: 'Shows',
  manage: 'Manage',
  log: 'Activity & Trash',
  stats: 'Stats',
  month: 'Month',
  heatmap: 'Heatmap',
  river: 'River',
  map: 'Map',
  artists: 'Artists',
  genres: 'Genres',
  poster: 'Gig Poster',
  'event-card': 'Event Card',
  'year-genres': 'Year in Genres',
  'most-seen': 'Most Seen',
  'public-link': 'Public Link',
};

// One line under each page's title, shown on Home cards and under the title of pages that have a header.
export const PAGE_BLURB: Record<Exclude<Page, 'home'>, string> = {
  summary: 'Upcoming shows, recent additions and what needs attention.',
  table: 'Browse, filter and sort your shows as a table, cards or agenda.',
  manage: 'Rename and merge artists, venues and series.',
  log: 'Every change you have made, and what you deleted.',
  stats: 'Numbers, milestones and patterns from all your years of going out.',
  month: 'One calendar month at a time.',
  heatmap: 'How often you went out, day by day.',
  river: 'Your shows as a flowing timeline.',
  map: 'Every city you have been to.',
  artists: 'Everyone you have seen live, with photos and orbits.',
  genres: 'Genre breakdowns, stories, timelines and constellations.',
  poster: 'Interactive concert posters built from your attended log.',
  'event-card': 'Pick a show you went to and save a shareable ticket card.',
  'year-genres': 'Save a shareable breakdown of your genres for any year.',
  'most-seen': 'Save a shareable card of the artists you have seen most.',
  'public-link': 'Make a read-only link to your concert history.',
};

export const STRIP_LABELS: Record<StripTab, string> = {
  summary: PAGE_LABELS.summary,
  table: PAGE_LABELS.table,
  manage: PAGE_LABELS.manage,
  stats: PAGE_LABELS.stats,
  journey: 'Journey',
  artists: PAGE_LABELS.artists,
  genres: PAGE_LABELS.genres,
  poster: PAGE_LABELS.poster,
  'event-card': PAGE_LABELS['event-card'],
  'year-genres': PAGE_LABELS['year-genres'],
  'most-seen': PAGE_LABELS['most-seen'],
  'public-link': PAGE_LABELS['public-link'],
};

export const STRIP_BLURB: Record<StripTab, string> = {
  summary: PAGE_BLURB.summary,
  table: PAGE_BLURB.table,
  manage: PAGE_BLURB.manage,
  stats: PAGE_BLURB.stats,
  journey: 'Your shows as a calendar, heatmap, river or map.',
  artists: PAGE_BLURB.artists,
  genres: PAGE_BLURB.genres,
  poster: PAGE_BLURB.poster,
  'event-card': PAGE_BLURB['event-card'],
  'year-genres': PAGE_BLURB['year-genres'],
  'most-seen': PAGE_BLURB['most-seen'],
  'public-link': PAGE_BLURB['public-link'],
};

export interface Access {
  canManage: boolean; // members who cannot see Manage get Summary and Shows only in Library
}

// The section a page belongs to, or null for Home and standalone utility pages (Log).
export const sectionOf = (page: Page): Section | null =>
  page === 'home' || page === 'log' ? null : PAGE_SECTION[page];

// Subtabs a section shows for this viewer.
export const subPagesFor = (section: Section, access: Access): SubPage[] =>
  SECTIONS[section].pages.filter((p) => p !== 'manage' || access.canManage);

// Strip tabs a section shows (Explore combines its five Journey views under 'journey').
export const stripTabsFor = (section: Section, access: Access): StripTab[] => {
  if (section === 'library') {
    return (['summary', 'table', 'manage'] as StripTab[]).filter((p) => p !== 'manage' || access.canManage);
  }
  if (section === 'explore') {
    return ['stats', 'journey', 'artists', 'genres'];
  }
  return ['poster', 'event-card', 'year-genres', 'most-seen', 'public-link'];
};

// Which strip tab is active for a given sub-page.
export const stripTabFor = (page: SubPage): StripTab => (isTimelinePage(page) ? 'journey' : page);

// Reads ?view= (and optional legacy ?by= for ?view=ranking). Home has no view.
// Legacy aliases:
//   ?view=share -> poster
//   ?view=agenda -> table (opens Archive > Agenda subheader tab)
//   ?view=ranking -> artists (?by=genres -> genres, ?by=people -> stats)
// A page the viewer cannot see falls back to its section's first page.
export function pageFromView(view: string | null, access: Access, by?: string | null): Page {
  if (!view) return 'home';
  if (view === 'share') return 'poster';
  if (view === 'agenda') return 'table';
  if (view === 'ranking') {
    if (by === 'genres') return 'genres';
    if (by === 'people') return 'stats';
    return 'artists';
  }
  if (!PAGES.includes(view as Page)) return 'home';
  const page = view as Page;
  if (page === 'manage' && !access.canManage) return 'summary';
  return page;
}

// The address for a page. Home is the bare address.
export const viewFor = (page: Page): string => (page === 'home' ? '' : `view=${page}`);

// Where a section tab opens. Remembers the subtab last used in that section
// on this device; the first visit opens the section's first page.
export interface NavStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export const NavStorage = undefined;

export const REMEMBER_KEY = 'liveArchive.subtabs';

type RememberedKey = Section | 'timeline' | 'statsTab' | 'genreTab';

function readRemembered(storage: NavStorage | null): Partial<Record<RememberedKey, string>> {
  try {
    const raw = storage?.getItem(REMEMBER_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Partial<Record<RememberedKey, string>>) : {};
  } catch {
    return {}; // Blocked or corrupt storage: fall back to the first page.
  }
}

function writeRemembered(patch: Partial<Record<RememberedKey, string>>, storage: NavStorage | null): void {
  try {
    storage?.setItem(REMEMBER_KEY, JSON.stringify({ ...readRemembered(storage), ...patch }));
  } catch {
    // Storage full or blocked: the choice is simply not remembered.
  }
}

export function rememberedPage(section: Section, access: Access, storage: NavStorage | null): SubPage {
  const page = readRemembered(storage)[section];
  const allowed = subPagesFor(section, access);
  return allowed.find((p) => p === page) ?? SECTIONS[section].first;
}

export function rememberPage(page: Page, storage: NavStorage | null): void {
  const section = sectionOf(page);
  if (!section) return;
  const patch: Partial<Record<RememberedKey, string>> = { [section]: page };
  if (isTimelinePage(page)) patch.timeline = page;
  writeRemembered(patch, storage);
}

export function rememberedTimelinePage(storage: NavStorage | null): TimelinePage {
  const remembered = readRemembered(storage);
  if (remembered.timeline && (TIMELINE_PAGES as readonly string[]).includes(remembered.timeline)) {
    return remembered.timeline as TimelinePage;
  }
  if (remembered.explore && (TIMELINE_PAGES as readonly string[]).includes(remembered.explore)) {
    return remembered.explore as TimelinePage;
  }
  return 'month';
}

export function openStripTab(tab: StripTab, storage: NavStorage | null): SubPage {
  return tab === 'journey' ? rememberedTimelinePage(storage) : tab;
}

// Secondary sub-tabs inside Stats (?view=stats&tab=...).
export const STATS_TABS = ['overview', 'year', 'rankings', 'patterns'] as const;
export type StatsTab = (typeof STATS_TABS)[number];

export function statsTabFromParam(tab: string | null, by?: string | null): StatsTab | null {
  if (tab && (STATS_TABS as readonly string[]).includes(tab)) return tab as StatsTab;
  if (by === 'people') return 'rankings';
  return null;
}

export function rememberedStatsTab(storage: NavStorage | null): StatsTab {
  const saved = readRemembered(storage).statsTab;
  return saved && (STATS_TABS as readonly string[]).includes(saved) ? (saved as StatsTab) : 'overview';
}

export function rememberStatsTab(tab: StatsTab, storage: NavStorage | null): void {
  writeRemembered({ statsTab: tab }, storage);
}

// Secondary sub-tabs inside Genres (?view=genres&tab=...).
export const GENRE_TABS = ['breakdown', 'story', 'constellation'] as const;
export type GenreTab = (typeof GENRE_TABS)[number];

export function genreTabFromParam(tab: string | null): GenreTab | null {
  return tab && (GENRE_TABS as readonly string[]).includes(tab) ? (tab as GenreTab) : null;
}

export function rememberedGenreTab(storage: NavStorage | null): GenreTab {
  const saved = readRemembered(storage).genreTab;
  return saved && (GENRE_TABS as readonly string[]).includes(saved) ? (saved as GenreTab) : 'breakdown';
}

export function rememberGenreTab(tab: GenreTab, storage: NavStorage | null): void {
  writeRemembered({ genreTab: tab }, storage);
}

// The first visit to a phone's icon-only strip shows a one-line hint, once.
export const HINT_KEY = 'liveArchive.tabHintSeen';

export function hintSeen(storage: NavStorage | null): boolean {
  try {
    return storage?.getItem(HINT_KEY) === '1';
  } catch {
    return true; // Blocked storage: never show the hint rather than show it every visit.
  }
}

export function markHintSeen(storage: NavStorage | null): void {
  try {
    storage?.setItem(HINT_KEY, '1');
  } catch {
    // Not stored: the hint may show again next visit.
  }
}

export * from './manageNav.ts';

// The artist page (docs/specs/artist-photo-showcase.md §3) opens over the page with a hash, so Back closes it.
export const ARTIST_HASH_PREFIX = '#artist=';

export const artistHash = (key: string): string => `${ARTIST_HASH_PREFIX}${encodeURIComponent(key)}`;

export function artistKeyFromHash(hash: string | null | undefined): string | null {
  if (!hash || !hash.startsWith(ARTIST_HASH_PREFIX)) return null;
  try {
    const key = decodeURIComponent(hash.slice(ARTIST_HASH_PREFIX.length)).trim();
    return key || null;
  } catch {
    return null;
  }
}

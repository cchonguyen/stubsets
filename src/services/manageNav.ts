// URL/query parsing and building helpers for Manage navigation (/app?view=manage).
// Supports deep linking into mine vs archive scopes, archive sections,
// canonical editions and artists, and entity inspectors.

import type { NavStorage } from './nav.ts';

export const MANAGE_SCOPES = ['mine', 'archive'] as const;
export type ManageScope = (typeof MANAGE_SCOPES)[number];

export const ARCHIVE_SECTIONS = ['artists', 'photos', 'lookalikes', 'series', 'brands', 'genres', 'editions', 'lookups', 'changes'] as const;
export type ArchiveSection = (typeof ARCHIVE_SECTIONS)[number];

export const EDITION_STATUSES = ['all', 'verified', 'provisional', 'draft'] as const;
export type EditionStatus = (typeof EDITION_STATUSES)[number];

export interface ManageRouteState {
  scope: ManageScope;
  kind?: string;
  id?: string;
  section?: ArchiveSection;
  edition?: string;
  series?: string;
  brand?: string;
  artist?: string;
  status?: EditionStatus;
  q?: string;
}

export const MANAGE_QUERY_STORAGE_KEY = 'liveArchive.manageQuery';

// Parse query parameters for /app?view=manage
export function parseManageParams(search: string): ManageRouteState {
  const query = search.includes('?') ? search.slice(search.indexOf('?') + 1) : search;
  const params = new URLSearchParams(query);

  const rawScope = params.get('scope');
  const scope: ManageScope = rawScope === 'archive' ? 'archive' : 'mine';

  const rawSection = params.get('section');
  const isValidSection = rawSection !== null && (ARCHIVE_SECTIONS as readonly string[]).includes(rawSection);
  let section: ArchiveSection | undefined;
  if (scope === 'archive') {
    section = isValidSection ? (rawSection as ArchiveSection) : 'editions';
  } else if (isValidSection) {
    section = rawSection as ArchiveSection;
  }

  const rawStatus = params.get('status');
  const status: EditionStatus | undefined =
    rawStatus !== null && (EDITION_STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as EditionStatus)
      : undefined;

  const kind = params.get('kind')?.trim() || undefined;
  const id = params.get('id')?.trim() || undefined;
  const edition = params.get('edition')?.trim() || undefined;
  const series = params.get('series')?.trim() || undefined;
  const brand = params.get('brand')?.trim() || undefined;
  const artist = params.get('artist')?.trim() || undefined;
  const q = params.get('q')?.trim() || undefined;

  const state: ManageRouteState = {
    scope,
    ...(section !== undefined ? { section } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(id !== undefined ? { id } : {}),
    ...(edition !== undefined ? { edition } : {}),
    ...(series !== undefined ? { series } : {}),
    ...(brand !== undefined ? { brand } : {}),
    ...(artist !== undefined ? { artist } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(q !== undefined ? { q } : {}),
  };

  return state;
}

// Builds the search string starting with '?view=manage...'
export function buildManageSearch(state: Partial<ManageRouteState> = {}): string {
  const params = new URLSearchParams();
  params.set('view', 'manage');

  if (state.scope === 'archive') {
    params.set('scope', 'archive');
  }

  if (state.kind?.trim()) {
    params.set('kind', state.kind.trim());
  }

  if (state.id?.trim()) {
    params.set('id', state.id.trim());
  }

  if (state.section) {
    params.set('section', state.section);
  }

  if (state.edition?.trim()) {
    params.set('edition', state.edition.trim());
  }

  if (state.series?.trim()) {
    params.set('series', state.series.trim());
  }

  if (state.brand?.trim()) {
    params.set('brand', state.brand.trim());
  }

  if (state.artist?.trim()) {
    params.set('artist', state.artist.trim());
  }

  if (state.status && state.status !== 'all') {
    params.set('status', state.status);
  }

  if (state.q?.trim()) {
    params.set('q', state.q.trim());
  }

  return `?${params.toString()}`;
}

// Alias for search string starting with ?view=manage
export const buildManageQuery = buildManageSearch;

// Builds full URL e.g. '/app?view=manage...'
export function buildManageUrl(state: Partial<ManageRouteState> = {}, pathname = '/app'): string {
  return `${pathname}${buildManageSearch(state)}`;
}

// Deep link to a canonical shared edition
export function editionUrl(id: string, extra?: Partial<ManageRouteState>): string {
  return buildManageUrl({
    scope: 'archive',
    section: 'editions',
    edition: id,
    ...extra,
  });
}

// Deep link to a canonical series
export function seriesUrl(slug: string, extra?: Partial<ManageRouteState>): string {
  return buildManageUrl({
    scope: 'archive',
    section: 'series',
    series: slug,
    ...extra,
  });
}

// Deep link to a canonical brand
export function brandUrl(id: string, extra?: Partial<ManageRouteState>): string {
  return buildManageUrl({
    scope: 'archive',
    section: 'brands',
    brand: id,
    ...extra,
  });
}

// Deep link to a canonical artist
export function canonicalArtistUrl(key: string, extra?: Partial<ManageRouteState>): string {
  return buildManageUrl({
    scope: 'archive',
    section: 'artists',
    artist: key,
    ...extra,
  });
}

// Deep link to a personal/local entity (artist, venue, series)
export function entityUrl(kind: string, id: string, extra?: Partial<ManageRouteState>): string {
  return buildManageUrl({
    kind,
    id,
    ...extra,
  });
}

export type ManageTabId = 'artists' | 'festivals' | 'venues' | 'genres' | 'people' | 'needs' | 'activity';

export interface ManageChip {
  id: string;
  label: string;
  route: { scope: ManageScope; kind?: string; section?: ArchiveSection };
  ownerOnly?: boolean;
}

export interface ManageTab {
  id: ManageTabId;
  label: string;
  chips: ManageChip[];
}

// Each chip opens an existing screen at the URL it always had.
export const MANAGE_TABS: ManageTab[] = [
  { id: 'artists', label: 'Artists', chips: [
    { id: 'all', label: 'All', route: { scope: 'archive', section: 'artists' }, ownerOnly: true },
    { id: 'mine', label: 'Mine', route: { scope: 'mine', kind: 'artist' } },
    { id: 'groups', label: 'Group projects', route: { scope: 'mine', kind: 'groups' } },
    { id: 'photos', label: 'Needs a photo', route: { scope: 'archive', section: 'photos' }, ownerOnly: true },
    { id: 'lookalikes', label: 'Look-alikes', route: { scope: 'archive', section: 'lookalikes' }, ownerOnly: true } ] },
  { id: 'festivals', label: 'Festivals', chips: [
    { id: 'series', label: 'Series', route: { scope: 'archive', section: 'series' }, ownerOnly: true },
    { id: 'brands', label: 'Brands', route: { scope: 'archive', section: 'brands' }, ownerOnly: true },
    { id: 'editions', label: 'Editions', route: { scope: 'archive', section: 'editions' }, ownerOnly: true },
    { id: 'organizers', label: 'Organizers', route: { scope: 'mine', kind: 'organization' } },
    { id: 'mine', label: 'Mine', route: { scope: 'mine', kind: 'series' } } ] },
  { id: 'venues', label: 'Venues', chips: [
    { id: 'venues', label: 'Venues', route: { scope: 'mine', kind: 'venue' } },
    { id: 'places', label: 'Places', route: { scope: 'mine', kind: 'place' } } ] },
  { id: 'genres', label: 'Genres', chips: [ { id: 'genres', label: 'Genres', route: { scope: 'archive', section: 'genres' }, ownerOnly: true } ] },
  { id: 'people', label: 'People', chips: [
    { id: 'people', label: 'People', route: { scope: 'mine', kind: 'person' } },
    { id: 'labels', label: 'Labels', route: { scope: 'mine', kind: 'label' } } ] },
  { id: 'needs', label: 'Needs you', chips: [
    { id: 'review', label: 'To review', route: { scope: 'mine', kind: 'review' }, ownerOnly: true },
    { id: 'health', label: 'Data health', route: { scope: 'mine', kind: 'health' } },
    { id: 'lookups', label: 'Lookups', route: { scope: 'archive', section: 'lookups' }, ownerOnly: true } ] },
  { id: 'activity', label: 'Activity', chips: [
    { id: 'history', label: 'My changes', route: { scope: 'mine', kind: 'history' } },
    { id: 'changes', label: 'Shared changes', route: { scope: 'archive', section: 'changes' }, ownerOnly: true },
    { id: 'reader', label: 'AI reads', route: { scope: 'mine', kind: 'reader' }, ownerOnly: true },
    { id: 'finders', label: 'Finders', route: { scope: 'mine', kind: 'finders' }, ownerOnly: true } ] },
];

const MINE_KINDS: readonly string[] = MANAGE_TABS.flatMap((t) =>
  t.chips.filter((c) => c.route.scope === 'mine').map((c) => c.route.kind ?? ''),
);

// The tab and chip a route shows. Unknown or missing archive sections read as editions, unknown kinds as artists.
export function tabOfRoute(route: Pick<ManageRouteState, 'scope' | 'kind' | 'section'>): { tab: ManageTabId; chip: string } {
  const section: ArchiveSection =
    route.section && (ARCHIVE_SECTIONS as readonly string[]).includes(route.section) ? route.section : 'editions';
  const kind: string = route.kind && MINE_KINDS.includes(route.kind) ? route.kind : 'artist';
  for (const tab of MANAGE_TABS) {
    for (const chip of tab.chips) {
      if (chip.route.scope !== route.scope) continue;
      const hit = route.scope === 'archive' ? chip.route.section === section : chip.route.kind === kind;
      if (hit) return { tab: tab.id, chip: chip.id };
    }
  }
  return { tab: 'artists', chip: 'mine' };
}

// The chips a tab shows; owner-only chips are left out for members.
export function chipsFor(tab: ManageTabId, owner: boolean): ManageChip[] {
  const chips = MANAGE_TABS.find((t) => t.id === tab)?.chips ?? [];
  return chips.filter((c) => owner || !c.ownerOnly);
}

// The route of a chip; a chip that is not in the tab falls back to the tab's first chip.
export function routeOfChip(tab: ManageTabId, chipId: string): ManageChip['route'] {
  const chips = MANAGE_TABS.find((t) => t.id === tab)?.chips ?? [];
  return (chips.find((c) => c.id === chipId) ?? chips[0]).route;
}

export type ManageToolId =
  | 'artist-cleanup'
  | 'portrait-backfill'
  | 'same-artist'
  | 'import-festivals'
  | 'import-tour'
  | 'series-cleanup'
  | 'artist-brand-cleanup'
  | 'tour-names'
  | 'edition-name-gaps'
  | 'venue-fill'
  | 'venue-merge'
  | 'format-fill'
  | 'headliner-fill'
  | 'artist-genres'
  | 'genre-files'
  | 'muse-refresh';

export type ToolArea = 'artists' | 'festivals' | 'venues' | 'genres';

export interface ManageTool {
  id: ManageToolId;
  area: ToolArea;
  label: string;
  ownerOnly: true;
}

// Every bulk tool in Manage, in menu order. Tools open in the side panel, except genre-files (the Genres tab).
export const MANAGE_TOOLS: ManageTool[] = [
  { id: 'artist-cleanup', area: 'artists', label: 'Artist cleanup CSV', ownerOnly: true },
  { id: 'portrait-backfill', area: 'artists', label: 'Backfill missing photos', ownerOnly: true },
  { id: 'same-artist', area: 'artists', label: 'Same artist?', ownerOnly: true },
  { id: 'import-festivals', area: 'festivals', label: 'Import festivals', ownerOnly: true },
  { id: 'import-tour', area: 'festivals', label: 'Import a tour', ownerOnly: true },
  { id: 'series-cleanup', area: 'festivals', label: 'Series cleanup', ownerOnly: true },
  { id: 'artist-brand-cleanup', area: 'festivals', label: 'Clean up artist brands', ownerOnly: true },
  { id: 'tour-names', area: 'festivals', label: 'Tour names', ownerOnly: true },
  { id: 'edition-name-gaps', area: 'festivals', label: 'Edition name gaps', ownerOnly: true },
  { id: 'muse-refresh', area: 'festivals', label: 'Re-read with Muse (free week)', ownerOnly: true },
  { id: 'format-fill', area: 'festivals', label: 'Fill Formats', ownerOnly: true },
  { id: 'headliner-fill', area: 'festivals', label: 'Fill Headliners', ownerOnly: true },
  { id: 'venue-fill', area: 'venues', label: 'Fill locations from venues', ownerOnly: true },
  { id: 'venue-merge', area: 'venues', label: 'Duplicate venues', ownerOnly: true },
  { id: 'artist-genres', area: 'genres', label: 'Artist genres CSV', ownerOnly: true },
  { id: 'genre-files', area: 'genres', label: 'Genre files and links', ownerOnly: true },
];

export const TOOL_AREA_LABEL: Record<ToolArea, string> = {
  artists: 'Artists',
  festivals: 'Festivals',
  venues: 'Venues',
  genres: 'Genres',
};

const TOOL_AREAS: ToolArea[] = ['artists', 'festivals', 'venues', 'genres'];

export interface ToolGroup {
  area: ToolArea;
  label: string;
  here: boolean;
  tools: ManageTool[];
}

// The Tools menu groups: the current tab's area first (here), then the rest in catalog order.
// Members get none. On the Genres tab its own file actions replace genre-files.
export function toolGroups(tab: ManageTabId, owner: boolean): ToolGroup[] {
  if (!owner) return [];
  const groups = TOOL_AREAS.map((area) => ({
    area,
    label: TOOL_AREA_LABEL[area],
    here: area === tab,
    tools: MANAGE_TOOLS.filter((t) => t.area === area && !(tab === 'genres' && t.id === 'genre-files')),
  }));
  return [...groups.filter((g) => g.here), ...groups.filter((g) => !g.here)].filter((g) => g.tools.length > 0);
}

function defaultStorage(): NavStorage | null {
  try {
    if (typeof window !== 'undefined') {
      return window.sessionStorage ?? window.localStorage ?? null;
    }
  } catch {
    // Storage access blocked or restricted
  }
  return null;
}

export function rememberManageSearch(search: string, storage?: NavStorage | null): void {
  const store = storage !== undefined ? storage : defaultStorage();
  try {
    store?.setItem(MANAGE_QUERY_STORAGE_KEY, search);
  } catch {
    // Storage full or blocked
  }
}

export function rememberedManageSearch(storage?: NavStorage | null): string | null {
  const store = storage !== undefined ? storage : defaultStorage();
  try {
    return store?.getItem(MANAGE_QUERY_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export interface ModifierClickEvent {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  button?: number;
}

// Returns true if click has modifier keys or is not standard primary click
export function isModifiedClick(e: ModifierClickEvent): boolean {
  if (e.button !== undefined && e.button !== 0) return true;
  return Boolean(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);
}

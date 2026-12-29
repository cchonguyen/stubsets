import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, History, Layers, MapPin, Mic2, Plus, Tag, Undo2, Users } from 'lucide-react';
import { canonicalApi, entitiesApi, LoggedEvent, syncManageCaches, type LineupStatus } from '../services/lineupApi';
import { ReaderPanel } from './ReaderPanel';
import { FinderReadoutPanel } from './FinderReadoutPanel';
import type { ArtistOrigin, CanonicalArtistSummary } from '../server/entities/canonicalManage';
import { normalizeName } from '../server/lineup/normalizeName';
import { normalizeCountryDisplay, regionCode } from '../server/events/regions';
import type { Entity, EntityAlias, EntityKind, EntityLink, HistoryEntry } from '../server/entities/types';
import { norm } from '../services/listImport';
import { isSampleMode } from '../services/sampleMode';
import { DataHealth } from './DataHealth';
import { ManageEntry } from './ManageEntry';
import { useKeptScroll } from './useKeptScroll';
import { SeriesPanel } from './SeriesPanel';
import { CollaborationsCard } from './CollaborationsCard';
import { Equalizer } from './ui/Equalizer';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { PosterHeading } from './ui/PosterHeading';
import { HintPill } from './ui/HintPill';
import { Ledger } from './ui/Ledger';
import { MenuButton, type MenuOption } from './ui/MenuButton';
import { Pill } from './ui/Pill';
import { Segmented } from './ui/Segmented';
import { Tabs } from './ui/Tabs';
import { CanonicalArchive, type ArchiveSection, type EditionStatus, type PortraitFilter } from './CanonicalArchive';
import { useIsOwner, useMe } from './MeContext';
import { Notice } from './ui/Notice';
import { NeedsYou } from './manage/NeedsYou';
import { loadNeedsYou, type NeedsYouCounts } from '../services/needsYou';
import { ManageList } from './manage/ManageList';
import { ManagePanel } from './manage/ManagePanel';
import { ToolsMenu, ToolPanelBody } from './manage/ManageTools';
import { ManageToolbar, SORT_OPTIONS, type ToolbarAction } from './manage/ManageToolbar';
import { PlacePicker, usePlaceCreate } from './manage/PlacePicker';
import { clampPage, letterPages, pageSlice, sortItems, type ListItem, type SortKey } from '../services/manageList';
import { canPatchManageData, patchManageData, patchManageHistory } from '../services/managePatch';
import {
  parseManageParams,
  buildManageUrl,
  buildManageSearch,
  rememberManageSearch,
  entityUrl,
  isModifiedClick,
  tabOfRoute,
  chipsFor,
  routeOfChip,
  MANAGE_TABS,
  MANAGE_TOOLS,
  type ManageRouteState,
  type ManageToolId,
} from '../services/manageNav';

// A record row on the list kit: the label sorts and pages it, the entity is what it shows.
type MineRow = ListItem & { entity: Entity };

const ORIGIN_BADGE: Record<ArtistOrigin, string> = {
  from_me: 'From me',
  unmanaged_fetch: 'Unmanaged fetch',
  community_import: 'Community import',
};

// The Manage tab: the records behind your events' names (artists, people,
// venues, places, series, organizations, labels), one list per kind. Open one to
// rename it everywhere, merge it into another, give it AKAs or links, and
// undo any change from History. See ARCHITECTURE.md ("Records").

export type ManageKind = EntityKind;

// What to open: a kind, and a name (or ID) to find in it.
export interface ManageTarget {
  kind: ManageKind;
  name?: string;
  id?: string;
}

export interface ManageData {
  entities: Entity[];
  aliases: EntityAlias[];
  links: EntityLink[];
  duplicates: string[][];
}

interface ManageViewProps {
  events: LoggedEvent[];
  target: ManageTarget | null;
  onOpenEvent: (id: string) => void;
  onOpenTable: (query: string) => void;
  onEventsChanged: () => void; // a rename or merge rewrote event names
  onEventChanged: (event: LoggedEvent) => void; // one event saved (Series)
  status?: LineupStatus | null; // the reader status, shown on the AI reads chip (owner)
}

// Screens with no record list: History, Data health, Needs you, AI reads and Finders.
type ScreenKind = 'history' | 'health' | 'review' | 'reader' | 'finders' | 'groups';

export const KINDS: Array<{ kind: ManageKind; label: string; one: string; icon: React.ComponentType<{ className?: string }> }> = [
  { kind: 'artist', label: 'Artists', one: 'artist', icon: Mic2 },
  { kind: 'person', label: 'People', one: 'person', icon: Users },
  { kind: 'venue', label: 'Venues', one: 'venue', icon: Building2 },
  { kind: 'place', label: 'Places', one: 'place', icon: MapPin },
  { kind: 'series', label: 'Series', one: 'series', icon: Layers },
  { kind: 'organization', label: 'Organizations', one: 'organization', icon: Building2 },
  { kind: 'label', label: 'Labels', one: 'label', icon: Tag },
];

const VALID_KINDS: readonly string[] = [
  ...KINDS.map((k) => k.kind),
  'health',
  'history',
  'review',
  'reader',
  'finders',
  'groups',
];

const isManageKind = (k?: string): k is ManageKind | ScreenKind =>
  Boolean(k && VALID_KINDS.includes(k));

// A record kind, not one of the screens that have no record list.
const isRecordKind = (k: ManageKind | ScreenKind): k is ManageKind =>
  k !== 'history' && k !== 'health' && k !== 'review' && k !== 'reader' && k !== 'finders' && k !== 'groups';

const EDITION_STATUS_OPTIONS: MenuOption<EditionStatus>[] = [
  { value: 'all', label: 'All' },
  { value: 'verified', label: 'Verified' },
  { value: 'provisional', label: 'Provisional' },
  { value: 'draft', label: 'Drafts (owner only)' },
];

// "Los Angeles, CA, United States" for a place; the name for the rest.
export const entityLabel = (e: Entity): string =>
  e.kind === 'place' ? [e.attrs.city ?? e.name, e.attrs.region, e.attrs.country].filter(Boolean).join(', ') : e.name;

// The events that point at each record, from the IDs saved on them.
export function eventsByEntity(events: LoggedEvent[]): Map<string, LoggedEvent[]> {
  const out = new Map<string, LoggedEvent[]>();
  const add = (id: string | null | undefined, e: LoggedEvent) => {
    if (!id) return;
    const list = out.get(id) ?? [];
    if (!list.includes(e)) list.push(e);
    out.set(id, list);
  };
  for (const e of events) {
    add(e.refs?.venueId, e);
    add(e.refs?.placeId, e);
    add(e.refs?.seriesId, e);
    e.refs?.companionIds.forEach((id) => add(id, e));
    e.seen.forEach((s) => add(s.artistId, e));
  }
  return out;
}

const control =
  'min-h-11 sm:min-h-9 w-full rounded-control border border-line-strong bg-surface-1 px-2.5 py-1.5 text-sm text-text placeholder:text-text-faint focus:border-accent focus:outline-none';

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export const ManageView: React.FC<ManageViewProps> = ({ events, target, onOpenEvent, onOpenTable, onEventsChanged, onEventChanged, status }) => {
  const [data, setData] = useState<ManageData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const initial = useRef<ManageRouteState | null>(null);
  if (!initial.current) {
    initial.current = parseManageParams(typeof window !== 'undefined' ? window.location.search : '');
  }
  const init = initial.current;

  const [scope, setScope] = useState<'mine' | 'archive'>(init.scope);
  const [archiveSection, setArchiveSection] = useState<ArchiveSection>(init.section ?? 'editions');
  const [artistPortraitFilter, setArtistPortraitFilter] = useState<PortraitFilter | undefined>(undefined);
  const [editionStatus, setEditionStatus] = useState<EditionStatus>(init.status ?? 'all');
  const [kind, setKind] = useState<ManageKind | ScreenKind>(() => {
    if (init.kind && isManageKind(init.kind)) return init.kind;
    return target?.kind ?? 'artist';
  });
  const [openId, setOpenId] = useState<string | null>(init.id ?? target?.id ?? null);
  const [query, setQuery] = useState(init.q ?? '');
  const [sort, setSort] = useState<SortKey>('az');
  const [page, setPage] = useState(1);
  const [actions, setActions] = useState<{ primary?: ToolbarAction; more?: ToolbarAction[] }>({});
  // The open Tools panel, if any.
  const [tool, setTool] = useState<ManageToolId | null>(null);
  useEffect(() => {
    setPage(1);
  }, [kind, scope, archiveSection, query, sort]);
  useEffect(() => {
    setAdding(false);
  }, [kind]);

  const isOwner = useIsOwner();
  const sample = useMe().sample;
  // Needs you: owner only, counted from four existing lists, read when Manage opens and when the tab is opened.
  const [needs, setNeeds] = useState<NeedsYouCounts | null>(null);
  const refreshNeeds = useCallback(() => {
    void loadNeedsYou().then(setNeeds);
  }, []);
  useEffect(() => {
    if (isOwner && !sample) refreshNeeds();
  }, [isOwner, sample, refreshNeeds]);
  // Owner only: where each of my artist names also sits in the shared catalog (origin badges).
  // Populated from CanonicalArchive's own artists load so opening Global Archive never fires a duplicate full-catalog fetch.
  const [origins, setOrigins] = useState<Map<string, CanonicalArtistSummary['origins']>>(new Map());
  const handleArchiveArtistsLoaded = useCallback((list: CanonicalArtistSummary[]) => {
    setOrigins(new Map(list.map((a) => [a.key, a.origins])));
  }, []);
  // Owner-only catalog summaries merged into Manage > Places and Manage > Venues (loaded lazily once).
  const [catalogPV, setCatalogPV] = useState<{
    places: Array<{ key: string; city: string; region?: string; country?: string; editionCount: number }>;
    venues: Array<{ id: string; name: string; nameNormalized: string; city?: string; region?: string; country?: string; editionCount: number }>;
  } | null>(null);
  const catalogPVLoaded = useRef(false);
  const reloadCatalogPV = useCallback(async () => {
    if (!isOwner || isSampleMode()) return;
    try {
      setCatalogPV(await canonicalApi.placesAndVenues());
    } catch {
      setCatalogPV({ places: [], venues: [] });
    }
  }, [isOwner]);
  useEffect(() => {
    if (!isOwner || isSampleMode() || catalogPVLoaded.current) return;
    if (scope === 'archive' || (kind !== 'place' && kind !== 'venue')) return;
    catalogPVLoaded.current = true;
    void reloadCatalogPV();
  }, [isOwner, scope, kind, reloadCatalogPV]);

  // Owner-only Place cleanup preview/apply state (loaded lazily when opened).
  const [placeCleanupPlan, setPlaceCleanupPlan] = useState<import('../server/canon/placeCleanup').PlaceCleanupPlan | null>(null);
  const [placeCleanupBusy, setPlaceCleanupBusy] = useState(false);
  const [placeCleanupNote, setPlaceCleanupNote] = useState<string | null>(null);
  const loadPlaceCleanup = useCallback(async () => {
    setPlaceCleanupBusy(true);
    setPlaceCleanupNote(null);
    try {
      setPlaceCleanupPlan(await canonicalApi.placeCleanupPlan());
    } catch (err) {
      setPlaceCleanupNote(err instanceof Error ? err.message : 'Could not load place cleanup preview.');
    } finally {
      setPlaceCleanupBusy(false);
    }
  }, []);
  const applyPlaceCleanupNow = useCallback(async () => {
    setPlaceCleanupBusy(true);
    setPlaceCleanupNote(null);
    try {
      const res = await canonicalApi.placeCleanupApply();
      setPlaceCleanupNote(
        res.remaining > 0
          ? `Updated ${res.updated} edition${res.updated === 1 ? '' : 's'} (${res.remaining} left — click Apply again to finish).`
          : `Updated ${res.updated} edition${res.updated === 1 ? '' : 's'}. All changes are logged and undoable in Shared changes.`,
      );
      await Promise.all([reloadCatalogPV(), loadPlaceCleanup()]);
    } catch (err) {
      setPlaceCleanupNote(err instanceof Error ? err.message : 'Could not apply place cleanup.');
    } finally {
      setPlaceCleanupBusy(false);
    }
  }, [reloadCatalogPV, loadPlaceCleanup]);

  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [notice, setNotice] = useState<{ text: string; undo?: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newOrg, setNewOrg] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newGroup, setNewGroup] = useState('');
  // The add form for organizations and labels opens from the toolbar.
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await entitiesApi.list());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);
  const loadHistory = useCallback(() => entitiesApi.history().then(setHistory).catch(() => undefined), []);
  useEffect(() => {
    void load();
    void loadHistory();
  }, [load, loadHistory]);

  const placeCanonKey = useCallback((e: Entity): string => {
    const city = String(e.attrs.city ?? e.name).trim();
    const rawRegion = typeof e.attrs.region === 'string' ? e.attrs.region.trim() : undefined;
    const region = rawRegion ? (regionCode(rawRegion) ?? rawRegion) : undefined;
    const country = normalizeCountryDisplay(typeof e.attrs.country === 'string' ? e.attrs.country : undefined);
    return normalizeName([city, region, country].filter(Boolean).join(' '));
  }, []);

  const { catalogPlaces, catalogVenues, catalogPlaceCounts, catalogVenueCounts } = useMemo(() => {
    const pCounts = new Map<string, number>();
    const vCounts = new Map<string, number>();
    if (!isOwner || !catalogPV || !data) {
      return { catalogPlaces: [] as Entity[], catalogVenues: [] as Entity[], catalogPlaceCounts: pCounts, catalogVenueCounts: vCounts };
    }
    const existingPlaceKeys = new Set(
      data.entities.filter((e) => e.kind === 'place' && !e.mergedIntoId).map(placeCanonKey),
    );
    const existingVenueKeys = new Set(
      data.entities.filter((e) => e.kind === 'venue' && !e.mergedIntoId).map((e) => normalizeName(e.name)),
    );
    const extraPlaces: Entity[] = [];
    for (const p of catalogPV.places) {
      pCounts.set(p.key, p.editionCount);
      if (!existingPlaceKeys.has(p.key)) {
        extraPlaces.push({
          id: `catalog:place:${p.key}`,
          kind: 'place',
          name: p.city,
          nameNormalized: p.key,
          attrs: {
            city: p.city,
            ...(p.region ? { region: p.region } : {}),
            ...(p.country ? { country: p.country } : {}),
            catalogOnly: true,
          },
          createdAt: '',
          updatedAt: '',
        });
      }
    }
    const extraVenues: Entity[] = [];
    for (const v of catalogPV.venues) {
      vCounts.set(v.nameNormalized, v.editionCount);
      if (!existingVenueKeys.has(v.nameNormalized)) {
        extraVenues.push({
          id: `catalog:venue:${v.nameNormalized}`,
          kind: 'venue',
          name: v.name,
          nameNormalized: v.nameNormalized,
          attrs: {
            ...(v.city ? { city: v.city } : {}),
            ...(v.region ? { region: v.region } : {}),
            ...(v.country ? { country: v.country } : {}),
            canonicalVenueId: v.id,
            catalogOnly: true,
          },
          createdAt: '',
          updatedAt: '',
        });
      }
    }
    return { catalogPlaces: extraPlaces, catalogVenues: extraVenues, catalogPlaceCounts: pCounts, catalogVenueCounts: vCounts };
  }, [isOwner, catalogPV, data, placeCanonKey]);

  const byId = useMemo(
    () => new Map([...(data?.entities ?? []), ...catalogPlaces, ...catalogVenues].map((e) => [e.id, e])),
    [data, catalogPlaces, catalogVenues],
  );

  // Keep Manage state synchronized with browser Back and Forward navigation
  useEffect(() => {
    const onPop = () => {
      const parsed = parseManageParams(window.location.search);
      setScope(parsed.scope);
      if (parsed.scope === 'archive') {
        setArchiveSection(parsed.section ?? 'editions');
        setEditionStatus(parsed.status ?? 'all');
      } else {
        if (parsed.kind && isManageKind(parsed.kind)) {
          setKind(parsed.kind);
        }
      }
      setOpenId(parsed.id ?? null);
      setQuery(parsed.q ?? '');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const openEntity = useCallback((id: string, targetKind?: ManageKind) => {
    const nextKind = targetKind ?? (byId.get(id)?.kind as ManageKind) ?? (isRecordKind(kind) ? kind : 'artist');
    setKind(nextKind);
    setOpenId(id);
    const route: ManageRouteState = {
      scope: 'mine',
      kind: nextKind,
      id,
    };
    const url = buildManageUrl(route, window.location.pathname);
    window.history.pushState({ fromManageList: true, manageEntity: id }, '', url);
    rememberManageSearch(buildManageSearch(route));
  }, [byId, kind]);

  const closeEntity = useCallback(() => {
    if (window.history.state?.fromManageList) {
      window.history.back();
    } else {
      setOpenId(null);
      const entityKind = openId ? byId.get(openId)?.kind : undefined;
      const targetKind = entityKind ?? (isRecordKind(kind) ? kind : 'artist');
      setKind(targetKind);
      const route: ManageRouteState = {
        scope: 'mine',
        kind: targetKind,
        q: query.trim() || undefined,
      };
      const url = buildManageUrl(route, window.location.pathname);
      window.history.replaceState(null, '', url);
      rememberManageSearch(buildManageSearch(route));
    }
  }, [byId, kind, openId, query]);

  // Open what another tab asked for, once the records are here.
  useEffect(() => {
    if (!target || !data) return;
    // A record lives in My records, so opening one leaves the archive scope.
    setScope('mine');
    setKind(target.kind);
    setQuery('');
    let id = target.id && byId.has(target.id) ? target.id : null;
    if (!id && target.name) {
      const key = norm(target.name);
      const live = data.entities.filter((e) => e.kind === target.kind && !e.mergedIntoId);
      id =
        live.find((e) => e.nameNormalized === key || (e.kind === 'place' && norm(String(e.attrs.city ?? '')) === key))?.id ??
        data.aliases.find((a) => a.kind === target.kind && a.aliasNormalized === key)?.entityId ??
        null;
      const found = id ? byId.get(id) : undefined;
      if (found?.mergedIntoId) id = found.mergedIntoId;
    }
    setOpenId(id);
    if (id) {
      const route: ManageRouteState = {
        scope: 'mine',
        kind: target.kind,
        id,
      };
      const url = buildManageUrl(route, window.location.pathname);
      window.history.replaceState({ manageEntity: id }, '', url);
      rememberManageSearch(buildManageSearch(route));
    }
  }, [target, data, byId]);

  const counts = useMemo(() => eventsByEntity(events), [events]);
  const duplicateOf = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const g of data?.duplicates ?? []) for (const id of g) out.set(id, g.filter((x) => x !== id));
    return out;
  }, [data]);

  // After a change: patch local records and history in place when the server entry carries the delta;
  // fall back to load() only for synthetic vault-only or canonical entries, and refresh events only when names moved.
  const changed = async (entry: HistoryEntry, eventsToo = entry.events.length > 0 || Boolean(entry.eventsChanged)) => {
    setNotice({ text: `${entry.summary}.`, undo: entry.operation === 'create' || !entry.id ? undefined : entry.id });
    if (canPatchManageData(entry)) {
      const nextData = data ? patchManageData(data, entry, 'apply') : null;
      const nextHistory = patchManageHistory(history, entry, 'apply');
      if (nextData) setData(nextData);
      if (nextHistory !== history) setHistory(nextHistory);
      syncManageCaches(nextData, nextHistory);
    } else {
      await load();
      if (entry.id) void loadHistory();
    }
    if (eventsToo) onEventsChanged();
  };

  const undo = async (id: string) => {
    setBusy(`undo:${id}`);
    try {
      const r = await entitiesApi.undo(id);
      const skipped = r.skipped.length
        ? ` ${r.skipped.length} event${r.skipped.length === 1 ? '' : 's'} you changed since stayed as they are: ${r.skipped.map((s) => s.name).join(', ')}.`
        : '';
      setNotice({ text: `Undid: ${r.entry.summary}.${skipped}` });
      if (canPatchManageData(r.entry)) {
        const nextData = data ? patchManageData(data, r.entry, 'undo') : null;
        const nextHistory = patchManageHistory(history, r.entry, 'undo');
        if (nextData) setData(nextData);
        if (nextHistory !== history) setHistory(nextHistory);
        syncManageCaches(nextData, nextHistory);
      } else {
        await load();
        void loadHistory();
      }
      if (r.restored > 0 || r.entry.events.length > 0) onEventsChanged();
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const addOrganization = async () => {
    setBusy('org');
    try {
      const { entity, entry } = await entitiesApi.createOrganization(newOrg);
      setNewOrg('');
      setAdding(false);
      await changed(entry, false);
      openEntity(entity.id, 'organization');
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const { createPlace, busy: creatingPlace } = usePlaceCreate();

  const addPlace = async (raw: string) => {
    setBusy('place');
    try {
      const { id, entry } = await createPlace(raw);
      setAdding(false);
      if (entry) await changed(entry, false);
      openEntity(id, 'place');
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const addLabel = async () => {
    setBusy('label');
    try {
      const { entity, entry } = await entitiesApi.createLabel(newLabel, newGroup.trim() || undefined);
      setNewLabel('');
      setAdding(false);
      await changed(entry, false);
      openEntity(entity.id, 'label');
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  // Series: the record's rename, for the Series panel's "Rename all".
  const renameSeries = async (from: string, to: string) => {
    const record = data?.entities.find((e) => e.kind === 'series' && !e.mergedIntoId && e.nameNormalized === norm(from));
    if (!record) throw new Error(`No series record for “${from}” yet. Reload and try again.`);
    await changed(await entitiesApi.rename(record.id, to), true);
  };

  // A record open over the list: going back puts the list where it was.
  const entryShown = !(scope === 'archive' && isOwner) && Boolean(openId && byId.get(openId)?.kind === kind);
  useKeptScroll(`mine:${kind}`, !entryShown, data !== null);

  // Every tab and chip goes through here: the screen, then the address, as the old menus did.
  const go = (route: ManageRouteState) => {
    setScope(route.scope);
    if (route.scope === 'archive') {
      setArchiveSection(route.section ?? 'editions');
    } else {
      setKind(route.kind as ManageKind | ScreenKind);
    }
    if (isOwner && !sample && tabOfRoute(route).tab === 'needs') refreshNeeds();
    setOpenId(null);
    setQuery('');
    setActions({});
    setTool(null);
    setAdding(false);
    if (!(route.scope === 'archive' && route.section === 'photos')) setArtistPortraitFilter(undefined);
    const next: ManageRouteState =
      route.scope === 'archive'
        ? {
            scope: 'archive',
            section: route.section,
            status: route.section === 'editions' && editionStatus !== 'all' ? editionStatus : undefined,
          }
        : { scope: 'mine', kind: route.kind };
    window.history.replaceState(null, '', buildManageUrl(next, window.location.pathname));
    rememberManageSearch(buildManageSearch(next));
  };

  if (error) {
    return <Notice tone="error">{error}</Notice>;
  }
  if (!data) {
    return (
      <span role="status" aria-label="Loading manage data" className="inline-flex items-center text-text-muted">
        <Equalizer />
      </span>
    );
  }

  const open = openId ? byId.get(openId) : undefined;
  const personalLive = !isRecordKind(kind) ? [] : data.entities.filter((e) => e.kind === kind && !e.mergedIntoId);
  const live =
    isOwner && kind === 'place'
      ? [...personalLive, ...catalogPlaces]
      : isOwner && kind === 'venue'
        ? [...personalLive, ...catalogVenues]
        : personalLive;
  const q = norm(query);
  const matches = (e: Entity) =>
    !q || norm(entityLabel(e)).includes(q) || data.aliases.some((a) => a.entityId === e.id && a.aliasNormalized.includes(q));
  // The count a row shows: linked labels, or the events that point at the record (merged with Global Editions for owner Places & Venues).
  const rowCount = (e: Entity) => {
    if (e.kind === 'label') return data.links.filter((l) => l.toId === e.id && l.role === 'has_label').length;
    const personal = counts.get(e.id)?.length ?? 0;
    if (isOwner && e.kind === 'place') return Math.max(personal, catalogPlaceCounts.get(placeCanonKey(e)) ?? 0);
    if (isOwner && e.kind === 'venue') return Math.max(personal, catalogVenueCounts.get(normalizeName(e.name)) ?? 0);
    return personal;
  };
  const meta = KINDS.find((k) => k.kind === kind);
  const archive = scope === 'archive' && isOwner;
  // The search box belongs to a record list: not on Data health, History or an open record.
  // In the archive it filters the artists or editions; Lookups has no list to search.
  // Only the artists and editions lists in the archive have anything to filter.
  const archiveFilters = archive && (archiveSection === 'artists' || archiveSection === 'photos' || archiveSection === 'series' || archiveSection === 'genres' || archiveSection === 'editions' || archiveSection === 'brands');
  const showSearch = archive ? archiveFilters : isRecordKind(kind) || kind === 'groups';
  const searchPlaceholder = archive
    ? archiveSection === 'artists' || archiveSection === 'photos'
      ? 'Find artists in the archive by name or AKA'
      : archiveSection === 'series'
        ? 'Find series by name, brand or alias'
        : archiveSection === 'brands'
          ? 'Find brands by name or alias'
        : archiveSection === 'genres'
          ? 'Find genres by name or alias'
          : 'Search name, series or venue'
    : kind === 'groups'
      ? 'Find group projects by name or artist'
      : `Find ${meta?.label.toLowerCase()} by name or AKA`;
  // Sort applies to the record lists and to the archive's artists.
  // The sort options each list offers; a sort the list does not offer falls back to its first option.
  const sortOptions: MenuOption<SortKey>[] | undefined = !archive
    ? isRecordKind(kind)
      ? [SORT_OPTIONS.az, SORT_OPTIONS.za, SORT_OPTIONS.count]
      : undefined
    : archiveSection === 'artists' || archiveSection === 'photos'
      ? [SORT_OPTIONS.az, SORT_OPTIONS.za, SORT_OPTIONS.count]
      : archiveSection === 'series'
        ? [SORT_OPTIONS.az, SORT_OPTIONS.za, { ...SORT_OPTIONS.count, label: 'Most editions' }]
        : archiveSection === 'brands'
          ? [
              SORT_OPTIONS.az,
              SORT_OPTIONS.za,
              { value: 'secondaryCount', label: 'Most editions' },
              { ...SORT_OPTIONS.count, label: 'Most series' },
            ]
          : archiveSection === 'genres'
            ? [SORT_OPTIONS.az, SORT_OPTIONS.za, { ...SORT_OPTIONS.count, label: 'Most artists' }]
          : archiveSection === 'editions'
            ? [{ value: 'recent', label: 'Newest year' }, SORT_OPTIONS.az, SORT_OPTIONS.za]
            : undefined;
  const effectiveSort: SortKey = sortOptions && !sortOptions.some((o) => o.value === sort) ? sortOptions[0].value : sort;
  const sorted = sortItems<MineRow>(
    live.filter(matches).map((e) => ({ id: e.id, name: entityLabel(e), count: rowCount(e), entity: e })),
    effectiveSort,
  );
  const pageNow = clampPage(page, sorted.length);
  const rows = pageSlice(sorted, pageNow);
  const letters = effectiveSort === 'az' || effectiveSort === 'za' ? letterPages(sorted) : undefined;

  // The tab row and chip row: the tab and chip the current route shows.
  const { tab, chip } = tabOfRoute({ scope: archive ? 'archive' : 'mine', kind, section: archiveSection });
  // Activity sits at the end of the row as a clock button, not as a tab.
  const tabItems = MANAGE_TABS.filter((t) => t.id !== 'activity' && chipsFor(t.id, isOwner).length > 0).map((t) => ({
    value: t.id,
    label: t.label,
    count: t.id === 'needs' && needs && needs.total > 0 ? needs.total : undefined,
  }));
  const chips = chipsFor(tab, isOwner);
  const chipOptions = chips.map((c) => ({ value: c.id, label: c.label }));

  return (
    <div className="space-y-4">
      <div>
        <PosterHeading as={1} size="lg">Manage</PosterHeading>
        <p className="text-xs text-text-muted">
          Everything behind your events in one place: artists, festivals and series, venues, genres and people. Rename a record to change it
          everywhere, merge look-alikes, and undo any change from Activity.
        </p>
      </div>

      <Tabs
        label="Manage sections"
        variant="underline"
        wrap
        items={tabItems}
        value={tab}
        onChange={(t) => go(routeOfChip(t, chipsFor(t, isOwner)[0].id))}
        end={
          <div className="flex items-center gap-2">
            <ToolsMenu
              tab={tab}
              owner={isOwner && !sample}
              tabActions={actions.more}
              onPick={(id) => (id === 'genre-files' ? go(routeOfChip('genres', 'genres')) : setTool(id))}
            />
            <IconButton
              icon={History}
              label="Activity"
              aria-current={tab === 'activity' ? 'page' : undefined}
              className={tab === 'activity' ? '!text-accent bg-accent-tint' : ''}
              onClick={() => go(routeOfChip('activity', chipsFor('activity', isOwner)[0].id))}
            />
          </div>
        }
      />
      {chips.length > 1 && (
        <Segmented label="Show" compact options={chipOptions} value={chip} onChange={(c) => go(routeOfChip(tab, c))} />
      )}

      {/* The search box and the edition filter share one row. */}
      {(showSearch || (archive && archiveSection === 'editions')) && (
        <ManageToolbar
          query={query}
          onQuery={(nextQ) => {
            setQuery(nextQ);
            const route: ManageRouteState = archive
              ? {
                  scope: 'archive',
                  section: archiveSection,
                  status: archiveSection === 'editions' && editionStatus !== 'all' ? editionStatus : undefined,
                  q: nextQ.trim() || undefined,
                }
              : {
                  scope: 'mine',
                  kind,
                  q: nextQ.trim() || undefined,
                };
            const url = buildManageUrl(route, window.location.pathname);
            window.history.replaceState(null, '', url);
            rememberManageSearch(buildManageSearch(route));
          }}
          placeholder={searchPlaceholder}
          sort={sortOptions ? effectiveSort : undefined}
          sortOptions={sortOptions}
          onSort={setSort}
          primary={
            !archive && kind === 'organization'
              ? { label: adding ? 'Cancel' : 'Add organization', onClick: () => setAdding((v) => !v) }
              : !archive && kind === 'label'
                ? { label: adding ? 'Cancel' : 'Add label', onClick: () => setAdding((v) => !v) }
                : !archive && kind === 'place'
                  ? { label: adding ? 'Cancel' : 'Add place', onClick: () => setAdding((v) => !v) }
                  : actions.primary
          }
        >
          {archive && archiveSection === 'editions' && (
            <MenuButton
              label="Edition status"
              value={editionStatus}
              options={EDITION_STATUS_OPTIONS}
              onChange={(st) => {
                setEditionStatus(st);
                const route: ManageRouteState = {
                  scope: 'archive',
                  section: archiveSection,
                  status: st !== 'all' ? st : undefined,
                  q: query.trim() || undefined,
                };
                const url = buildManageUrl(route, window.location.pathname);
                window.history.replaceState(null, '', url);
                rememberManageSearch(buildManageSearch(route));
              }}
            />
          )}
        </ManageToolbar>
      )}

      {tool && (
        <ManagePanel open title={MANAGE_TOOLS.find((t) => t.id === tool)?.label ?? 'Tools'} onClose={() => setTool(null)}>
          <ToolPanelBody id={tool} events={events} onClose={() => setTool(null)} onDone={() => void load()} />
        </ManagePanel>
      )}

      {notice && (
        <div className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-surface-1 p-2.5 text-sm text-text">
          <span className="min-w-0 flex-1">{notice.text}</span>
          {notice.undo && (
            <Button
              variant="ghost"
              onClick={() => void undo(notice.undo!)}
              disabled={Boolean(busy)}
              className="min-h-11 gap-1 px-1.5 text-accent hover:underline sm:min-h-9"
            >
              <Undo2 className="h-3.5 w-3.5" /> Undo
            </Button>
          )}
          <Button variant="ghost" onClick={() => setNotice(null)} className="min-h-11 px-1.5 text-xs sm:min-h-9">
            Dismiss
          </Button>
        </div>
      )}

      {archive ? (
        <>
          <CanonicalArchive
            section={archiveSection}
            query={query}
            status={editionStatus}
            events={events}
            initialPortraitFilter={artistPortraitFilter}
            onEventsChanged={onEventsChanged}
            onArtistsLoaded={handleArchiveArtistsLoaded}
            sort={effectiveSort}
            onActions={setActions}
          />
        </>
      ) : kind === 'review' ? (
        <NeedsYou
          counts={needs}
          onGo={(chipId) => go(routeOfChip('needs', chipId))}
          onChanged={() => refreshNeeds()}
        />
      ) : kind === 'health' ? (
        <DataHealth
          data={data}
          events={events}
          counts={counts}
          onOpen={(id) => {
            const e = byId.get(id);
            openEntity(id, e?.kind);
          }}
          onChanged={changed}
          onOpenPortraitIssues={(filter) => {
            setArtistPortraitFilter(filter);
            setScope('archive');
            setArchiveSection('photos');
            setOpenId(null);
            setQuery('');
            const route: ManageRouteState = { scope: 'archive', section: 'photos' };
            const url = buildManageUrl(route, window.location.pathname);
            window.history.replaceState(null, '', url);
            rememberManageSearch(buildManageSearch(route));
          }}
        />
      ) : kind === 'reader' ? (
        isOwner ? <ReaderPanel status={status ?? null} /> : null
      ) : kind === 'finders' ? (
        isOwner ? <FinderReadoutPanel /> : null
      ) : kind === 'history' ? (
        <section className="space-y-2">
          {!history ? (
            <span role="status" aria-label="Loading history" className="inline-flex items-center text-text-muted">
              <Equalizer />
            </span>
          ) : !history.length ? (
            <p className="text-sm text-text-muted">No changes yet.</p>
          ) : (
            <Ledger>
              {history.map((h) => (
                <Ledger.Row key={h.id} edge="none" className="min-h-11 justify-between px-3 py-2 text-sm sm:min-h-9">
                  <span className="min-w-0 flex-1">
                    <span className={h.undoneAt ? 'text-text-muted line-through' : 'text-text'}>{h.summary}</span>
                    <span className="block font-mono text-[11px] tabular-nums text-text-muted">
                      {when(h.createdAt)}
                      {h.undoneAt && ` · undone ${when(h.undoneAt)}`}
                    </span>
                  </span>
                  {!h.undoneAt && h.operation !== 'create' && (
                    <Button
                      variant="ghost"
                      onClick={() => void undo(h.id)}
                      disabled={Boolean(busy)}
                      className="min-h-11 shrink-0 gap-1 px-1.5 text-xs hover:text-accent sm:min-h-9"
                    >
                      {busy === `undo:${h.id}` ? <Equalizer size="sm" /> : <Undo2 className="h-3 w-3" />} Undo
                    </Button>
                  )}
                </Ledger.Row>
              ))}
            </Ledger>
          )}
          <p className="text-xs text-text-muted">
            Undo puts names back on every event you haven't changed since. A change can only be undone after the later changes to the same
            records.
          </p>
        </section>
      ) : kind === 'groups' ? (
        <CollaborationsCard
          allArtists={data.entities.filter((e) => e.kind === 'artist' && !e.mergedIntoId).map((e) => ({ id: e.id, name: e.name }))}
          searchQuery={query}
          onOpenArtist={(id) => openEntity(id, 'artist')}
          onChanged={changed}
        />
      ) : (
        <section className="space-y-3">
          {kind === 'series' && (
            <details className="rounded-card border border-line bg-surface-1 p-3">
              <summary className="cursor-pointer text-sm font-semibold text-text">Link the years of a festival or tour</summary>
              <div className="pt-3">
                <SeriesPanel
                  embedded
                  events={events}
                  onChanged={onEventChanged}
                  onRename={renameSeries}
                  onOpen={onOpenEvent}
                  onShow={(series) => onOpenTable(`series=${encodeURIComponent(series)}`)}
                  onClose={() => undefined}
                />
              </div>
            </details>
          )}
          {kind === 'organization' && adding && (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (newOrg.trim()) void addOrganization();
              }}
            >
              <input className={control} value={newOrg} onChange={(e) => setNewOrg(e.target.value)} placeholder="Insomniac, Goldenvoice…" aria-label="New organization" />
              <Button
                variant="primary"
                type="submit"
                disabled={!newOrg.trim() || Boolean(busy)}
                className="min-h-11 shrink-0 sm:min-h-9"
              >
                {busy === 'org' ? <Equalizer size="sm" /> : <Plus className="h-3.5 w-3.5" />} Add
              </Button>
            </form>
          )}
          {kind === 'label' && adding && (
            <form
              className="flex flex-wrap gap-2 sm:flex-nowrap"
              onSubmit={(e) => {
                e.preventDefault();
                if (newLabel.trim()) void addLabel();
              }}
            >
              <input className={control} value={newLabel} onChange={(e) => setNewLabel(e.target.value)} placeholder="Outdoor" aria-label="New label" />
              <input
                className={control}
                value={newGroup}
                onChange={(e) => setNewGroup(e.target.value)}
                placeholder="Group (optional): Indoor/Outdoor"
                aria-label="Label group"
                list="label-groups"
              />
              <datalist id="label-groups">
                {[...new Set(data.entities.filter((e) => e.kind === 'label' && typeof e.attrs.group === 'string').map((e) => String(e.attrs.group)))].map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
              <Button
                variant="primary"
                type="submit"
                disabled={!newLabel.trim() || Boolean(busy)}
                className="min-h-11 shrink-0 sm:min-h-9"
              >
                {busy === 'label' ? <Equalizer size="sm" /> : <Plus className="h-3.5 w-3.5" />} Add
              </Button>
            </form>
          )}
          {kind === 'place' && isOwner && !isSampleMode() && (
            <details
              className="rounded-card border border-line bg-surface-1 p-3"
              onToggle={(e) => {
                if ((e.currentTarget as HTMLDetailsElement).open && !placeCleanupPlan && !placeCleanupBusy) {
                  void loadPlaceCleanup();
                }
              }}
            >
              <summary className="cursor-pointer text-sm font-semibold text-text">Clean up &amp; normalize places</summary>
              <div className="space-y-2.5 pt-3 text-xs text-text-muted">
                <p>
                  Normalizes ISO country codes (US → United States, NL → Netherlands), US/CA state codes, redundant city=region rows, and fills
                  partial places when other editions for that city unanimously agree. Every write is logged and undoable.
                </p>
                {placeCleanupNote && <p className="text-text">{placeCleanupNote}</p>}
                {placeCleanupBusy && !placeCleanupPlan && <Equalizer size="sm" />}
                {placeCleanupPlan && (
                  placeCleanupPlan.changes.length === 0 ? (
                    <p className="text-good">All {placeCleanupPlan.totalEditions} shared editions already have tidy places.</p>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-text">
                          {placeCleanupPlan.changes.length} edition{placeCleanupPlan.changes.length === 1 ? '' : 's'} can be cleaned up
                        </span>
                        <Button
                          variant="primary"
                          disabled={placeCleanupBusy}
                          onClick={() => void applyPlaceCleanupNow()}
                          className="min-h-9"
                        >
                          {placeCleanupBusy ? <Equalizer size="sm" /> : 'Apply cleanup'}
                        </Button>
                      </div>
                      <ul className="max-h-56 space-y-1 overflow-y-auto rounded-control border border-line bg-surface-2 p-2 font-mono text-[11px] text-text">
                        {placeCleanupPlan.changes.slice(0, 30).map((c) => {
                          const fromLabel = [c.from.city, c.from.region, c.from.country].filter(Boolean).join(', ');
                          const toLabel = [c.to.city, c.to.region, c.to.country].filter(Boolean).join(', ');
                          return (
                            <li key={c.editionId} className="truncate">
                              <span className="text-text-muted">{c.editionName}:</span> {fromLabel} → {toLabel}
                            </li>
                          );
                        })}
                        {placeCleanupPlan.changes.length > 30 && (
                          <li className="text-text-muted">…and {placeCleanupPlan.changes.length - 30} more</li>
                        )}
                      </ul>
                    </div>
                  )
                )}
              </div>
            </details>
          )}
          {kind === 'place' && adding && (
            <PlacePicker
              places={live}
              placeholder="Toronto, Ontario, CA"
              label="New place"
              showAddButton
              busy={busy === 'place' || creatingPlace}
              disabled={Boolean(busy) || creatingPlace}
              onPick={(p) => {
                setAdding(false);
                openEntity(p.id, 'place');
              }}
              onCreate={(raw) => void addPlace(raw)}
            />
          )}
          <div className={open && open.kind === kind ? 'lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start lg:gap-4' : ''}>
            <ManageList
              items={rows}
              total={sorted.length}
              page={pageNow}
              onPage={(p) => {
                setPage(p);
                window.scrollTo({ top: 0 });
              }}
              noun={{ one: meta?.one ?? 'record', many: meta?.label.toLowerCase() ?? 'records' }}
              letters={letters}
              grouped={effectiveSort === 'az' || effectiveSort === 'za'}
              renderRow={(item) => {
                const e = item.entity;
                const akas = data.aliases.filter((a) => a.entityId === e.id).length;
                const hosts = e.kind === 'series' ? data.links.filter((l) => l.fromId === e.id && l.role === 'hosted_by').length : 0;
                const hasDup = duplicateOf.has(e.id);
                const isOpen = open?.id === e.id && open.kind === kind;
                return (
                  <Ledger.Row edge={hasDup ? 'needs' : 'none'} selected={isOpen} className="row-hover hover:border-l-4">
                    <a
                      href={entityUrl(kind, e.id)}
                      onClick={(ev) => {
                        if (isModifiedClick(ev)) return;
                        ev.preventDefault();
                        if (isOpen) closeEntity();
                        else openEntity(e.id);
                      }}
                      className="flex w-full items-baseline gap-3 px-3 py-2.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                    >
                      <span className="min-w-0 flex-1 truncate text-sm text-text">{entityLabel(e)}</span>
                      {Boolean(e.attrs.catalogOnly) && <Pill tone="neutral">Catalog</Pill>}
                      {hasDup && (
                        <span title="Another record looks like the same one">
                          <HintPill tone="needs">Look-alike</HintPill>
                        </span>
                      )}
                      {e.kind === 'artist' &&
                        (origins.get(normalizeName(e.name)) ?? []).map((o) => (
                          <Pill key={o} tone="neutral">
                            {ORIGIN_BADGE[o]}
                          </Pill>
                        ))}
                      {akas > 0 && <span className="shrink-0 font-mono text-[11px] tabular-nums text-text-muted">{akas} AKA</span>}
                      {hosts > 0 && <span className="shrink-0 text-[11px] text-text-muted">hosted</span>}
                      {e.kind === 'label' && typeof e.attrs.group === 'string' && <span className="shrink-0 text-[11px] text-text-muted">{e.attrs.group}</span>}
                      <span className="w-10 shrink-0 text-right font-mono text-xs tabular-nums text-text-muted">{e.kind === 'organization' ? '' : item.count}</span>
                    </a>
                  </Ledger.Row>
                );
              }}
              empty={
                <p className="text-sm text-text-muted">
                  {live.length
                    ? 'Nothing matches.'
                    : kind === 'organization'
                      ? 'No organizations yet. Add the promoters and record labels that put on your series.'
                      : kind === 'label'
                        ? 'No labels yet. Add one, such as Outdoor with the group Indoor/Outdoor, then put it on venues and series.'
                        : `No ${meta?.label.toLowerCase()} yet. They appear here from the names on your events.`}
                </p>
              }
            />
            {open && open.kind === kind && (
              <ManagePanel open title={entityLabel(open)} onClose={closeEntity}>
                <ManageEntry
                  key={open.id}
                  entity={open}
                  data={data}
                  events={counts.get(open.id) ?? []}
                  allEvents={events}
                  duplicates={(duplicateOf.get(open.id) ?? []).map((id) => byId.get(id)!).filter(Boolean)}
                  onBack={closeEntity}
                  onOpen={(id) => openEntity(id)}
                  onOpenEvent={onOpenEvent}
                  onOpenTable={onOpenTable}
                  onChanged={changed}
                  onCatalogChanged={reloadCatalogPV}
                  catalogVenues={catalogVenues}
                  canonicalVenues={catalogPV?.venues}
                />
              </ManagePanel>
            )}
          </div>
        </section>
      )}
    </div>
  );
};

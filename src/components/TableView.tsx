import React, { useEffect, useMemo, useState } from 'react';
import { BulkFormat } from './BulkFormat';
import {
  ArrowDown,
  ArrowUp,
  Building2,
  Calendar,
  CalendarClock,
  CircleCheck,
  Clock,
  DollarSign,
  Download,
  Eye,
  FileUp,
  Heart,
  Layers,
  LayoutGrid,
  ListOrdered,
  Mail,
  MapPin,
  Mic,
  Music,
  Sparkles,
  Star,
  Table2,
  Tent,
  TriangleAlert,
  Users,
  X,
} from 'lucide-react';
import type { LineupFacts, LineupSummary, LoggedEvent } from '../services/lineupApi';
import { DateStack } from './ui/DateStack';
import { priceLabel } from '../services/money';
import { useFx } from './useFx';
import { artistsOf, formatOf, isGuessedFormat, kindLabel, whenLabel } from '../services/format';
import { exportCsv } from './DataActions';
import { useToast } from './ui/Toast';
import { BackToTop } from './ui/BackToTop';
import { MenuButton, type MenuOption } from './ui/MenuButton';
import { Ledger, type LedgerEdge } from './ui/Ledger';
import { type EventKind } from './ui/KindPill';
import { IconBadge } from './ui/IconBadge';
import { Tooltip } from './ui/Tooltip';
import { HintPill } from './ui/HintPill';
import { Segmented } from './ui/Segmented';
import { Tabs, type TabItem } from './ui/Tabs';
import { Stars } from './ui/Stars';
import { TableCardGrid } from './TableCardGrid';
import { AgendaView } from './timeline/AgendaView';
import { buildTimelineModel } from '../services/timeline';
import { FilterButton, FilterGroup, FilterPanel, FilterRange, FilterSelect, FilterToggle, WhereFilter } from './ui/FilterControls';
import {
  activeFilterCount,
  actsInOrder,
  applyWherePatch,
  cityOf,
  EMPTY_FILTERS,
  filterEvents,
  filterOptions,
  filtersFromQuery,
  filtersToQuery,
  fromEmail,
  groupEventsForSort,
  Has,
  HasField,
  HAS_FIELDS,
  needsOf,
  nextSort,
  SortChoice,
  SortKey,
  summarize,
  tableDate,
  TableFilters,
  todayLineIndex,
  whereOptions,
} from '../services/table';
import { FillGaps } from './FillGaps';
import { EventTitle } from './EventTitle';
import { SET_LABELS, seenSlots, slotId } from '../server/events/seen';
import { ATTENDANCE_LABELS, attendanceOf, AttendanceState } from '../server/events/attendance';
import { PersonName } from './PersonName';
import { nameForms } from '../services/people';
import { joinNames, NameSep } from './ui/NameList';

interface TableViewProps {
  events: LoggedEvent[];
  lineups: Record<string, LineupSummary>;
  editions: Record<string, LineupFacts>;
  focusEventId?: string | null;
  requestedLayout?: { layout: 'table' | 'cards' | 'agenda'; seq: number } | null;
  onOpen: (id: string) => void;
  onChanged: (event: LoggedEvent) => void;
  // Series live in the Manage tab; without it, the Series panel opens here.
  onImport: () => void; // the same Import as the Menu and Quick add
  onRefresh: () => void; // reload events after a fill-in
  today?: string;
}

const control =
  'min-h-11 sm:min-h-9 w-full rounded-control border border-line-strong bg-surface-1 px-3 py-1.5 text-sm text-text placeholder:text-text-faint focus:border-accent focus:outline-none';

const WENT_FILTER_LABELS: Record<Exclude<TableFilters['went'], 'any'>, string> = {
  all: 'Everything',
  went: 'Went',
  upcoming: 'Upcoming',
  confirm: 'To confirm',
  missed: "Didn't go",
};

// Each "has" chip: its name, then what it reads when set to yes or no.
const HAS_LABELS: Record<HasField, [string, string, string]> = {
  seen: ['Acts seen?', 'Has acts seen', 'No acts seen'],
  rating: ['Rated?', 'Rated', 'Not rated'],
  price: ['Priced?', 'Has a price', 'No price'],
  companions: ['With someone?', 'Went with someone', 'No one listed'],
  lineup: ['Lineup confirmed?', 'Lineup confirmed', 'Lineup not confirmed'],
};

const NEEDS_LABELS = { date: 'A date', pick: 'A pick', review: 'Lineup review' } as const;

// One header per column; a column can sort by more than one key (Where sorts
// by venue or city). Details does not sort: its parts are in the sort menu
// instead, with Rating and Price.
const COLUMNS: Array<{ label: string; sorts?: Array<{ key: SortKey; label: string }>; className?: string }> = [
  { label: 'Date', sorts: [{ key: 'date', label: 'Date' }], className: 'w-32' },
  { label: 'Event', sorts: [{ key: 'name', label: 'Event' }], className: 'w-[22%]' },
  { label: 'Where', sorts: [{ key: 'venue', label: 'Venue' }, { key: 'city', label: 'City' }], className: 'w-[18%]' },
  { label: 'Seen', sorts: [{ key: 'seen', label: 'Seen' }], className: 'w-[30%]' },
  { label: 'Details', className: 'w-[22%]' },
];

// The sort menu lists every key, so Rating and Price stay reachable with no column.
const SORT_OPTIONS: Array<{ value: SortKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { value: 'date', label: 'Date', icon: Calendar },
  { value: 'name', label: 'Event', icon: Music },
  { value: 'venue', label: 'Venue', icon: Building2 },
  { value: 'city', label: 'City', icon: MapPin },
  { value: 'seen', label: 'Seen', icon: Users },
  { value: 'rating', label: 'Rating', icon: Star },
  { value: 'price', label: 'Price', icon: DollarSign },
];
// The arrow on the sorted key says which way it runs; picking it again flips it, then turns sorting off.
const sortLabel = (label: string, f: { sort: SortChoice; desc: boolean }, key: SortKey) =>
  f.sort === key ? `${label} ${f.desc ? '↓' : '↑'}` : label;



const readQuery = () => filtersFromQuery(typeof window === 'undefined' ? '' : window.location.search);

type TableLayout = 'table' | 'cards' | 'agenda';

const ARCHIVE_TABS: Array<TabItem<TableLayout>> = [
  { value: 'table', label: 'Table', icon: Table2 },
  { value: 'cards', label: 'Cards', icon: LayoutGrid },
  { value: 'agenda', label: 'Agenda', icon: ListOrdered },
];

const LAYOUT_KEY = 'table.layout.v1';
const CARD_GROUPED_KEY = 'table.cardGrouping.v1';
const CARD_MINIMAL_KEY = 'table.cardDetails.v1';
const MOBILE_COLS_KEY = 'table.cardCols.mobile.v1';
const DESKTOP_COLS_KEY = 'table.cardCols.desktop.v1';

const readInitialLayout = (): TableLayout => {
  if (typeof window === 'undefined') return 'table';
  const params = new URLSearchParams(window.location.search);
  if (params.get('view') === 'agenda') return 'agenda';
  const param = params.get('layout');
  if (param === 'cards' || param === 'table' || param === 'agenda') return param;
  try {
    const saved = localStorage.getItem(LAYOUT_KEY);
    if (saved === 'cards' || saved === 'table' || saved === 'agenda') return saved;
  } catch {
    // ignore storage errors
  }
  return 'table';
};

const readCardGrouped = (): boolean => {
  if (typeof window !== 'undefined') {
    const param = new URLSearchParams(window.location.search).get('grouped');
    if (param === '0') return false;
    if (param === '1') return true;
  }
  try {
    return localStorage.getItem(CARD_GROUPED_KEY) !== '0';
  } catch {
    return true;
  }
};

const readCardMinimal = (): boolean => {
  if (typeof window !== 'undefined') {
    const param = new URLSearchParams(window.location.search).get('details');
    if (param === 'minimal') return true;
    if (param === 'full') return false;
  }
  try {
    return localStorage.getItem(CARD_MINIMAL_KEY) === 'minimal';
  } catch {
    return false;
  }
};

const readMobileCols = (): 1 | 2 => {
  try {
    return localStorage.getItem(MOBILE_COLS_KEY) === '1' ? 1 : 2;
  } catch {
    return 2;
  }
};

const readDesktopCols = (): 4 | 8 => {
  try {
    return localStorage.getItem(DESKTOP_COLS_KEY) === '8' ? 8 : 4;
  } catch {
    return 4;
  }
};

export function nextRowId(
  events: { id: string }[],
  currentId: string,
  key: 'ArrowUp' | 'ArrowDown' | 'Home' | 'End',
): string | null {
  if (events.length === 0) return null;
  const index = events.findIndex((e) => e.id === currentId);
  if (index === -1) return null;
  switch (key) {
    case 'ArrowDown':
      return events[Math.min(events.length - 1, index + 1)].id;
    case 'ArrowUp':
      return events[Math.max(0, index - 1)].id;
    case 'Home':
      return events[0].id;
    case 'End':
      return events[events.length - 1].id;
  }
}

const dash = <span className="text-text-faint">–</span>;

// Day, month and year in mono tabular figures, with weekday or missing-part note underneath.
const DateCell: React.FC<{ e: LoggedEvent }> = ({ e }) => {
  const d = tableDate(e);
  if (!d) return <span className="font-mono text-xs italic text-text-muted">No date yet</span>;
  return (
    <div title={whenLabel(e) ?? undefined}>
      <div className="flex items-baseline gap-1.5 font-mono text-xs font-medium tabular-nums text-text">
        {d.day && <span className="w-5 text-right">{d.day}</span>}
        {d.month && <span className="w-7">{d.month}</span>}
        <span className="text-text-muted">{d.year}</span>
      </div>
      {d.note && <div className="mt-0.5 font-mono text-[11px] text-text-muted">{d.note}</div>}
    </div>
  );
};

const toEventKind = (kind: string): EventKind =>
  kind === 'Festival' ? 'festival' : kind === 'Concert' ? 'show' : 'unknown';

const FormatChip: React.FC<{ value: string; inferred?: string }> = ({ value, inferred }) => (
  <span
    className={`inline-flex items-center gap-1 rounded-control bg-surface-3 px-1.5 py-0.5 text-[11px] text-text-muted${inferred ? ' italic' : ''}`}
    title={inferred ? `Inferred: ${inferred}` : undefined}
    aria-label={inferred ? `${value} (Inferred: ${inferred})` : undefined}
  >
    {inferred && <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />}
    <span>{value}</span>
  </span>
);

const DetailsCell: React.FC<{
  e: LoggedEvent;
  eventKind: EventKind;
  state: AttendanceState;
  needs: keyof typeof NEEDS_LABELS | null;
  confirmed: boolean;
  expandLabels: boolean;
  onFilterSeries?: (series: string) => void;
}> = ({ e, eventKind, state, needs, confirmed, expandLabels, onFilterSeries }) => {
  const formats = formatOf(e) ? [formatOf(e)!] : [];
  const hasPrice = e.ticketPrice !== undefined && e.ticketPrice !== null;
  const email = fromEmail(e);
  const hasKind = eventKind === 'festival' || eventKind === 'show';
  if (!e.rating && !hasPrice && !email && !needs && !confirmed && state === 'went' && formats.length === 0 && !hasKind && !e.series) return dash;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {state === 'upcoming' && (
        <IconBadge icon={CalendarClock} label={ATTENDANCE_LABELS.upcoming} tooltip="Upcoming" tone="neutral" expanded={expandLabels} />
      )}
      {eventKind === 'festival' && (
        <IconBadge icon={Tent} label="Festival" tooltip="Festival" tone="accent" expanded={expandLabels} />
      )}
      {eventKind === 'show' && (
        <IconBadge icon={Mic} label="Show" tooltip="Show" tone="neutral" expanded={expandLabels} />
      )}
      {e.series && (
        <IconBadge
          icon={Layers}
          label={e.series}
          tooltip={`Series: ${e.series}`}
          tone="neutral"
          expanded={expandLabels}
          onClick={
            onFilterSeries
              ? (ev) => {
                  ev.stopPropagation();
                  onFilterSeries(e.series!);
                }
              : undefined
          }
        />
      )}
      {confirmed && (
        <IconBadge icon={CircleCheck} label="Confirmed" tooltip="Lineup confirmed" tone="good" expanded={expandLabels} />
      )}
      {email && (
        <IconBadge icon={Mail} label="Email" tooltip="Added from a ticket email" tone="neutral" expanded={expandLabels} />
      )}
      {e.rating ? <Stars value={e.rating} size="sm" /> : null}
      {hasPrice && (
        <span className="font-mono text-xs tabular-nums text-text-muted" title={`Ticket price: ${priceLabel(e.ticketPrice!, e.ticketCurrency)}`}>
          {priceLabel(e.ticketPrice!, e.ticketCurrency)}
        </span>
      )}
      {needs && <HintPill tone="needs">{NEEDS_LABELS[needs]}</HintPill>}
      {state !== 'went' && state !== 'upcoming' && (
        <HintPill tone={state === 'confirm' ? 'needs' : 'info'}>{ATTENDANCE_LABELS[state]}</HintPill>
      )}
      {formats.map((f) => (
        <FormatChip key={f} value={f} inferred={isGuessedFormat(e.editionFormatReason) ? e.editionFormatReason?.reason : undefined} />
      ))}
    </div>
  );
};

// At most a few names in a cell; the full list is in the tooltip.
// Headliners come first, in bold, then your favourite set, with a heart.
// A B2B counts as one slot ("A b2b B"); DJ and live sets are tagged, and
// the solo set of an act also in a B2B is its own slot, tagged solo.
const Acts: React.FC<{ seen: LoggedEvent['seen']; muted?: boolean }> = ({ seen, muted }) => {
  const slots = seenSlots(actsInOrder(seen));
  const shown = slots.slice(0, 3);
  const tag = (set: string) => {
    const isDj = set.toLowerCase() === 'dj' || set.toLowerCase() === 'dj set';
    const isLive = set.toLowerCase() === 'live' || set.toLowerCase() === 'live set';
    const label = isDj ? 'DJ' : isLive ? 'Live' : set;
    return (
      <span className={`ml-1 font-mono text-[10px] ${isDj || isLive ? 'uppercase' : ''} text-text-muted`} title={SET_LABELS[set] || set}>
        {label}
      </span>
    );
  };
  return (
    <span className={muted ? 'text-text-muted' : 'text-text'}>
      {shown.map((slot, i) => {
        const set = new Set(slot.map((s) => s.set)).size === 1 ? slot[0].set : undefined;
        return (
          <React.Fragment key={slotId(slot)}>
            {i > 0 && <NameSep />}
            {slot.some((s) => s.favourite) && <Heart className="mr-0.5 inline h-3 w-3 -translate-y-px fill-bad text-bad" aria-hidden="true" />}
            {slot.map((s, j) => (
              <React.Fragment key={s.key}>
                {j > 0 && <span className="font-mono text-[10px] uppercase text-accent"> b2b </span>}
                {s.role === 'headliner' ? (
                  <span className="font-semibold text-text" title="Headliner">
                    {s.name}
                  </span>
                ) : (
                  s.name
                )}
                {s.asSolo && <span className="ml-1 font-mono text-[10px] uppercase text-accent">solo</span>}
                {!set && s.set && tag(s.set)}
              </React.Fragment>
            ))}
            {set && tag(set)}
          </React.Fragment>
        );
      })}
      {slots.length > 3 && <span className="font-mono text-xs text-text-muted"> +{slots.length - 3}</span>}
    </span>
  );
};

const TodayIndicator: React.FC = () => (
  <div className="today-line px-4 py-1.5">Today</div>
);

// Every event as a row you can filter, sort and export. A row opens the usual
// event panel for editing; "Import a list" adds events from a CSV you kept.
export const TableView: React.FC<TableViewProps> = ({
  events,
  lineups,
  editions,
  focusEventId = null,
  requestedLayout = null,
  onOpen,
  onChanged,
  onImport,
  onRefresh,
  today: todayProp,
}) => {
  const [filling, setFilling] = useState(false);
  const toast = useToast();
  const [filters, setFilters] = useState<TableFilters>(readQuery);
  const [layout, setLayoutState] = useState<TableLayout>(readInitialLayout);
  const [cardGrouped, setCardGroupedState] = useState<boolean>(readCardGrouped);
  const [cardMinimal, setCardMinimalState] = useState<boolean>(readCardMinimal);
  const [mobileCols, setMobileColsState] = useState<1 | 2>(readMobileCols);
  const [desktopCols, setDesktopColsState] = useState<4 | 8>(readDesktopCols);
  const [showFilters, setShowFilters] = useState(() => activeFilterCount(readQuery()) > 0);
  const setLayout = (next: TableLayout) => {
    setLayoutState(next);
    try {
      localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      // ignore storage errors
    }
  };
  useEffect(() => {
    if (requestedLayout) setLayout(requestedLayout.layout);
  }, [requestedLayout]);
  const setCardGrouped = (next: boolean) => {
    setCardGroupedState(next);
    try {
      localStorage.setItem(CARD_GROUPED_KEY, next ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  };
  const setCardMinimal = (next: boolean) => {
    setCardMinimalState(next);
    try {
      localStorage.setItem(CARD_MINIMAL_KEY, next ? 'minimal' : 'full');
    } catch {
      // ignore storage errors
    }
  };
  const setMobileCols = (next: 1 | 2) => {
    setMobileColsState(next);
    try {
      localStorage.setItem(MOBILE_COLS_KEY, String(next));
    } catch {
      // ignore storage errors
    }
  };
  const setDesktopCols = (next: 4 | 8) => {
    setDesktopColsState(next);
    try {
      localStorage.setItem(DESKTOP_COLS_KEY, String(next));
    } catch {
      // ignore storage errors
    }
  };
  const [expandLabels, setExpandLabels] = useState<boolean>(() => {
    try {
      return localStorage.getItem('table.detailsLabels') === '1';
    } catch {
      return false;
    }
  });
  const toggleExpandLabels = () => {
    setExpandLabels((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('table.detailsLabels', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  useEffect(() => {
    const q = filtersToQuery(filters);
    const layoutParam = layout === 'table' ? '' : `&layout=${layout}`;
    const cardParams =
      layout === 'cards'
        ? `${cardGrouped ? '' : '&grouped=0'}${cardMinimal ? '&details=minimal' : ''}`
        : '';
    const url = `${window.location.pathname}?view=table${layoutParam}${cardParams}${q ? `&${q}` : ''}`;
    window.history.replaceState(null, '', url);
  }, [filters, layout, cardGrouped, cardMinimal]);

  const options = useMemo(() => filterOptions(events), [events]);
  const whereOpts = useMemo(
    () => whereOptions(events, { country: filters.country, region: filters.region, city: filters.city }),
    [events, filters.country, filters.region, filters.city],
  );
  const setWhere = (patch: Partial<{ country: string; region: string; city: string; venue: string }>) => {
    setFilters((f) => ({
      ...f,
      ...applyWherePatch(events, { country: f.country, region: f.region, city: f.city, venue: f.venue }, patch),
    }));
  };
  const rows = useMemo(() => filterEvents(events, filters, lineups, editions), [events, filters, lineups, editions]);
  const fx = useFx(rows);
  const summary = useMemo(() => summarize(rows, undefined, fx), [rows, fx]);
  // Events you didn't go to that the other filters would show; hidden until you ask for them.
  const hiddenMissed = useMemo(
    () => (filters.went === 'any' ? filterEvents(events, { ...filters, went: 'missed' }, lineups, editions).length : 0),
    [events, filters, lineups, editions],
  );
  const today = todayProp ?? new Date().toISOString().slice(0, 10);
  const todayLine = useMemo(() => todayLineIndex(rows, filters, today), [rows, filters, today]);
  const timelineModel = useMemo(
    () => (layout === 'agenda' ? buildTimelineModel(rows, today, editions) : null),
    [layout, rows, today, editions],
  );
  const active = activeFilterCount(filters);
  // The Table's filter shortcuts (upcoming, to confirm, hidden): small chips, shown only when above zero.
  const shortcut = 'inline-flex min-h-8 items-center gap-1.5 rounded-control bg-neutral-soft px-2.5 py-1 text-xs font-semibold text-text-muted transition-colors hover:text-text hover:bg-row-hover motion-reduce:transition-none';
  const confirmShortcut = 'inline-flex min-h-8 items-center gap-1.5 rounded-full bg-warn px-2.5 py-1 text-xs font-semibold text-on-warn transition-colors hover:brightness-110 motion-reduce:transition-none';
  const set = (patch: Partial<TableFilters>) => setFilters((f) => ({ ...f, ...patch }));
  const setHas = (field: HasField, v: Has) => setFilters((f) => ({ ...f, has: { ...f.has, [field]: v } }));
  // A column header and the sort menu both cycle: the usual direction, the other, then off.
  const sortBy = (key: SortKey) => setFilters((f) => ({ ...f, ...nextSort(f, key) }));
  const pickSort = (choice: SortChoice) => (choice === 'none' ? setFilters((f) => ({ ...f, sort: 'none' })) : sortBy(choice));
  const sortOptions: MenuOption<SortChoice>[] = [
    ...SORT_OPTIONS.map((o) => ({ value: o.value, label: sortLabel(o.label, filters, o.value), icon: o.icon })),
    { value: 'none', label: 'Order added', icon: Clock, hint: 'Sort by order added (newest first)' },
  ];
  const year = (s: string) => (s ? Number(s) : undefined);
  const list = (values: string[]) => values.map((v) => ({ value: v, label: v }));

  const activeChips: Array<{ key: string; label: string; icon?: React.ReactNode; onRemove: () => void }> = [];
  if (filters.q) activeChips.push({ key: 'q', label: `Search: ${filters.q}`, onRemove: () => set({ q: '' }) });
  if (filters.yearFrom !== undefined) activeChips.push({ key: 'yearFrom', label: `From ${filters.yearFrom}`, onRemove: () => set({ yearFrom: undefined }) });
  if (filters.yearTo !== undefined) activeChips.push({ key: 'yearTo', label: `To ${filters.yearTo}`, onRemove: () => set({ yearTo: undefined }) });
  if (filters.kind !== 'any') {
    const kindText = filters.kind === 'concert' ? 'Concerts' : filters.kind === 'festival' ? 'Festivals' : 'Type not known';
    activeChips.push({ key: 'kind', label: kindText, onRemove: () => set({ kind: 'any' }) });
  }
  if (filters.format) activeChips.push({ key: 'format', label: `Format: ${filters.format}`, onRemove: () => set({ format: '' }) });
  if (filters.setting) activeChips.push({ key: 'setting', label: `Setting: ${filters.setting}`, onRemove: () => set({ setting: '' }) });
  if (filters.badge) activeChips.push({ key: 'badge', label: `Badge: ${options.badges.find((b) => b.value === filters.badge)?.label ?? filters.badge}`, onRemove: () => set({ badge: '' }) });
  if (filters.series) {
    activeChips.push({
      key: 'series',
      label: filters.series,
      icon: <Layers className="h-3 w-3 shrink-0" aria-hidden="true" />,
      onRemove: () => set({ series: '' }),
    });
  }
  if (filters.artist) {
    const artistName = options.artists.find((a) => a.key === filters.artist)?.name ?? filters.artist;
    activeChips.push({ key: 'artist', label: `Saw: ${artistName}`, onRemove: () => set({ artist: '' }) });
  }
  if (filters.companion) activeChips.push({ key: 'companion', label: `With: ${filters.companion}`, onRemove: () => set({ companion: '' }) });
  if (filters.venue) activeChips.push({ key: 'venue', label: `Venue: ${filters.venue}`, onRemove: () => set({ venue: '' }) });
  if (filters.city) activeChips.push({ key: 'city', label: `City: ${filters.city}`, onRemove: () => set({ city: '' }) });
  if (filters.region) activeChips.push({ key: 'region', label: `State: ${filters.region}`, onRemove: () => set({ region: '' }) });
  if (filters.country) activeChips.push({ key: 'country', label: `Country: ${filters.country}`, onRemove: () => set({ country: '' }) });
  if (filters.minRating !== undefined) {
    activeChips.push({
      key: 'minRating',
      label: filters.minRating === 5 ? '5 stars' : `${filters.minRating}+ stars`,
      onRemove: () => set({ minRating: undefined }),
    });
  }
  for (const field of HAS_FIELDS) {
    const v = filters.has[field];
    if (v && v !== 'any') {
      activeChips.push({
        key: `has-${field}`,
        label: HAS_LABELS[field][v === 'yes' ? 1 : 2],
        onRemove: () => setHas(field, 'any'),
      });
    }
  }
  if (filters.needs !== 'any') {
    activeChips.push({
      key: 'needs',
      label: `Needs ${NEEDS_LABELS[filters.needs].toLowerCase()}`,
      onRemove: () => set({ needs: 'any' }),
    });
  }
  if (filters.went !== 'any') {
    activeChips.push({
      key: 'went',
      label: WENT_FILTER_LABELS[filters.went],
      onRemove: () => set({ went: 'any' }),
    });
  }
  if (filters.origin !== 'any') {
    activeChips.push({
      key: 'origin',
      label: filters.origin === 'typed' ? 'Typed by you' : 'From ticket emails',
      onRemove: () => set({ origin: 'any' }),
    });
  }

  const importButton = (
    <button onClick={onImport} className="inline-flex items-center gap-1.5 hover:text-text">
      <FileUp className="h-3.5 w-3.5" /> Import a list
    </button>
  );
  const fillButton = (
    <button
      onClick={() => setFilling(true)}
      className="btn-pop btn-layer inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-control px-3 text-sm font-semibold text-text sm:min-h-9"
    >
      <Sparkles className="h-3.5 w-3.5 text-second" aria-hidden="true" /> Fill gaps
    </button>
  );

  if (!events.length) {
    return (
      <div className="space-y-2 rounded-card border border-dashed border-line-strong bg-surface-1 p-6 text-center text-sm text-text-muted">
        <p>Nothing to show yet. Events you add appear here as rows.</p>
        <p className="flex justify-center gap-4 text-xs text-text-muted">
          {importButton}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {filling && (
        <FillGaps
          events={rows}
          all={events}
          lineups={lineups}
          editions={editions}
          onChanged={onChanged}
          onRefresh={onRefresh}
          onOpen={(id) => {
            setFilling(false);
            onOpen(id);
          }}
          onClose={() => setFilling(false)}
        />
      )}
      <Tabs
        label="Shows views"
        variant="underline"
        wrap
        items={ARCHIVE_TABS}
        value={layout}
        onChange={setLayout}
      />
      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="Search events, venues, acts, people, notes"
          value={filters.q}
          onChange={(e) => set({ q: e.target.value })}
          placeholder="Search events, venues, acts, people, notes"
          className={`${control} sm:w-auto sm:min-w-0 sm:flex-1`}
        />
        <MenuButton
          label="Sort rows"
          value={filters.sort}
          options={sortOptions}
          onChange={pickSort}
          className="[&>button]:h-auto [&>button]:min-h-11 [&>button]:sm:min-h-9 [&>button]:rounded-control [&>button]:border-line-strong [&>button]:bg-surface-1 [&>button]:text-text [&>button]:hover:border-accent-tint-line [&>button]:focus-visible:outline-accent"
        />
        <div className="[&>button]:h-auto [&>button]:min-h-11 [&>button]:sm:min-h-9 [&>button]:rounded-control [&>button[aria-expanded=false]]:border-line-strong [&>button[aria-expanded=false]]:bg-surface-1 [&>button]:text-text [&>button[aria-expanded=false]]:hover:border-accent-tint-line">
          <FilterButton open={showFilters} count={active} onClick={() => setShowFilters((s) => !s)} />
        </div>
        {layout === 'table' && (
          <Tooltip
            label={expandLabels ? 'Show compact icons in Details' : 'Expand icons with text labels in Details'}
            className="md:hidden"
          >
            <button
              type="button"
              onClick={toggleExpandLabels}
              aria-pressed={expandLabels}
              aria-label={expandLabels ? 'Show compact icons in Details' : 'Expand icons with text labels in Details'}
              className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-control border px-3 text-sm sm:min-h-9 ${
                expandLabels
                  ? 'border-accent-tint-line bg-accent-tint font-medium text-text'
                  : 'border-line-strong bg-surface-1 text-text-muted hover:border-accent-tint-line hover:text-text'
              }`}
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{expandLabels ? 'Compact' : 'Expand labels'}</span>
            </button>
          </Tooltip>
        )}
        {fillButton}
      </div>

      {layout === 'cards' && (
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Card grouping"
            value={cardGrouped ? 'grouped' : 'cascade'}
            onChange={(v) => setCardGrouped(v === 'grouped')}
            compact
            options={[
              { value: 'grouped', label: 'Grouped' },
              { value: 'cascade', label: 'Cascade' },
            ]}
          />
          <Segmented
            label="Card details"
            value={cardMinimal ? 'minimal' : 'full'}
            onChange={(v) => setCardMinimal(v === 'minimal')}
            compact
            options={[
              { value: 'full', label: 'Full' },
              { value: 'minimal', label: 'Title only' },
            ]}
          />
          <div className="lg:hidden">
            <Segmented
              label="Mobile grid density"
              value={String(mobileCols) as '1' | '2'}
              onChange={(v) => setMobileCols(v === '1' ? 1 : 2)}
              compact
              options={[
                { value: '1', label: '1' },
                { value: '2', label: '2' },
              ]}
            />
          </div>
          <div className="hidden lg:inline-flex">
            <Segmented
              label="Desktop grid density"
              value={String(desktopCols) as '4' | '8'}
              onChange={(v) => setDesktopCols(v === '8' ? 8 : 4)}
              compact
              options={[
                { value: '4', label: '4' },
                { value: '8', label: '8' },
              ]}
            />
          </div>
        </div>
      )}

      {/* On desktop the count lives in the Event column header; phones have no header, so the count stays here there. */}
      {(activeChips.length > 0 || rows.length < events.length) && (
        <div className={`flex flex-wrap items-center gap-1.5 ${activeChips.length === 0 ? 'md:hidden' : ''}`}>
          <span className="inline-flex min-h-7 items-center rounded-control border border-line bg-surface-2 px-2 py-0.5 font-mono text-xs tabular-nums text-text-muted md:hidden">
            {rows.length} of {events.length}
          </span>
          {activeChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={chip.onRemove}
              aria-label={`Remove filter ${chip.label}`}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-control bg-accent-tint px-2.5 py-1 text-xs text-text hover:bg-row-hover"
            >
              {chip.icon}
              <span>{chip.label}</span>
              <X className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
            </button>
          ))}
          {active > 0 && rows.length > 0 && (
            <button
              type="button"
              onClick={() => {
                exportCsv(rows, editions);
                toast({ message: `Exported ${rows.length} ${rows.length === 1 ? 'show' : 'shows'} as CSV` });
              }}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-control px-2 py-1 text-xs text-accent hover:underline"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" /> Export these {rows.length}
            </button>
          )}
          {active > 0 && rows.length > 0 && <BulkFormat rows={rows} onDone={onRefresh} />}
          {active > 0 && (
            <button
              type="button"
              onClick={() => setFilters({ ...EMPTY_FILTERS, sort: filters.sort, desc: filters.desc })}
              className="inline-flex min-h-8 items-center gap-1 rounded-control px-2 py-1 text-xs text-text-muted hover:text-text"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" /> Clear all
            </button>
          )}
        </div>
      )}

      {showFilters && (
        <FilterPanel>
          <div className="flex flex-wrap items-start gap-2">
            <FilterGroup label="When">
              <FilterRange
                active={filters.yearFrom !== undefined || filters.yearTo !== undefined}
                from={
                  <FilterSelect
                    bare
                    name="From year"
                    value={filters.yearFrom ? String(filters.yearFrom) : ''}
                    onChange={(v) => set({ yearFrom: year(v) })}
                    options={options.years.map((y) => ({ value: String(y), label: `From ${y}` }))}
                  />
                }
                to={
                  <FilterSelect
                    bare
                    name="To year"
                    value={filters.yearTo ? String(filters.yearTo) : ''}
                    onChange={(v) => set({ yearTo: year(v) })}
                    options={options.years.map((y) => ({ value: String(y), label: `To ${y}` }))}
                  />
                }
              />
            </FilterGroup>

            <FilterGroup label="Event">
              <FilterSelect
                name="Type"
                value={filters.kind === 'any' ? '' : filters.kind}
                onChange={(v) => set({ kind: (v || 'any') as TableFilters['kind'] })}
                options={[
                  { value: 'concert', label: 'Concerts' },
                  { value: 'festival', label: 'Festivals' },
                  { value: 'unknown', label: 'Type not known' },
                ]}
              />
              {options.formats.length > 0 && <FilterSelect name="Format" value={filters.format} onChange={(v) => set({ format: v })} options={list(options.formats)} />}
              {options.settings.length > 0 && <FilterSelect name="Setting" value={filters.setting} onChange={(v) => set({ setting: v })} options={list(options.settings)} />}
              {options.badges.length > 0 && <FilterSelect name="Badge" value={filters.badge} onChange={(v) => set({ badge: v })} options={options.badges} />}
              {options.series.length > 0 && <FilterSelect name="Series" value={filters.series} onChange={(v) => set({ series: v })} options={list(options.series)} />}
            </FilterGroup>

            <FilterGroup label="Where">
              <WhereFilter
                country={filters.country}
                region={filters.region}
                city={filters.city}
                venue={filters.venue}
                countries={whereOpts.countries}
                regions={whereOpts.regions}
                cities={whereOpts.cities}
                venues={whereOpts.venues}
                onChange={setWhere}
              />
            </FilterGroup>

            <FilterGroup label="People & Rating">
              {options.artists.length > 0 && (
                <FilterSelect name="Saw" value={filters.artist} onChange={(v) => set({ artist: v })} options={options.artists.map((a) => ({ value: a.key, label: a.name }))} />
              )}
              {options.companions.length > 0 && (
                <FilterSelect name="Went with" value={filters.companion} onChange={(v) => set({ companion: v })} options={list(options.companions)} />
              )}
              <FilterSelect
                name="Rating"
                value={filters.minRating ? String(filters.minRating) : ''}
                onChange={(v) => set({ minRating: v ? Number(v) : undefined })}
                options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: n === 5 ? '5 stars' : `${n}+ stars` }))}
              />
            </FilterGroup>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 border-t border-line pt-2.5">
            {HAS_FIELDS.map((field) => {
              const [name, yes, no] = HAS_LABELS[field];
              return <FilterToggle key={field} name={name} yes={yes} no={no} value={filters.has[field] ?? 'any'} onChange={(v) => setHas(field, v)} />;
            })}
            <FilterSelect
              name="Needs"
              value={filters.needs === 'any' ? '' : filters.needs}
              onChange={(v) => set({ needs: (v || 'any') as TableFilters['needs'] })}
              options={Object.entries(NEEDS_LABELS).map(([value, l]) => ({ value, label: `Needs ${l.toLowerCase()}` }))}
            />
            <FilterSelect
              name="Went"
              value={filters.went === 'any' ? '' : filters.went}
              onChange={(v) => set({ went: (v || 'any') as TableFilters['went'] })}
              options={[
                { value: 'all', label: "Everything, with ones you didn't go to" },
                { value: 'went', label: 'Went' },
                { value: 'upcoming', label: 'Upcoming' },
                { value: 'confirm', label: 'Did you go? (to confirm)' },
                { value: 'missed', label: "Didn't go" },
              ]}
            />
            <FilterSelect
              name="Added from"
              value={filters.origin === 'any' ? '' : filters.origin}
              onChange={(v) => set({ origin: (v || 'any') as TableFilters['origin'] })}
              options={[
                { value: 'typed', label: 'Typed by you' },
                { value: 'email', label: 'From ticket emails' },
              ]}
            />
          </div>
        </FilterPanel>
      )}

      {(summary.upcoming > 0 || summary.toConfirm > 0 || hiddenMissed > 0) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {summary.upcoming > 0 && (
            <button type="button" onClick={() => set({ went: 'upcoming' })} className={shortcut}>
              <span className="font-mono tabular-nums">{summary.upcoming}</span> upcoming
            </button>
          )}
          {summary.toConfirm > 0 && (
            <button type="button" onClick={() => set({ went: 'confirm' })} className={confirmShortcut}>
              <TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="font-mono tabular-nums">{summary.toConfirm}</span> to confirm
            </button>
          )}
          {hiddenMissed > 0 && (
            <button type="button" onClick={() => set({ went: 'all' })} className={shortcut}>
              <span className="font-mono tabular-nums">{hiddenMissed}</span> didn't go, hidden · Show
            </button>
          )}
        </div>
      )}

      {rows.length === 0 ? (
        <p className="rounded-card border border-dashed border-line-strong bg-surface-1 p-6 text-center text-sm text-text-muted">No events match these filters.</p>
      ) : layout === 'cards' ? (
        <TableCardGrid
          rows={rows}
          lineups={lineups}
          editions={editions}
          sort={filters.sort}
          grouped={cardGrouped}
          minimal={cardMinimal}
          todayLine={todayLine}
          today={today}
          mobileCols={mobileCols}
          desktopCols={desktopCols}
          onOpen={onOpen}
        />
      ) : layout === 'agenda' && timelineModel ? (
        <AgendaView
          model={timelineModel}
          size="large"
          range={{ kind: 'all' }}
          selectedEventId={focusEventId}
          onOpen={onOpen}
          controlledOrder={filters.desc ? 'newest' : 'oldest'}
          sort={filters.sort}
          sortedRows={rows}
          allEvents={events}
          editions={editions}
          today={today}
        />
      ) : (
        <>
          <div
            className="relative hidden max-h-[calc(100vh-11rem)] overflow-auto border border-line-strong bg-surface-1 md:block"
            onKeyDown={(k) => {
              if (k.key !== 'ArrowUp' && k.key !== 'ArrowDown' && k.key !== 'Home' && k.key !== 'End') return;
              const target = k.target;
              if (!(target instanceof HTMLElement) || target.tagName !== 'BUTTON') return;
              const currentId = target.getAttribute('data-event-id');
              if (!currentId) return;
              const nextId = nextRowId(rows, currentId, k.key);
              if (!nextId) return;
              k.preventDefault();
              const nextRow = k.currentTarget.querySelector<HTMLElement>(`button[data-event-id="${CSS.escape(nextId)}"]`);
              nextRow?.focus();
            }}
          >
            <div className="sticky top-0 z-10 grid grid-cols-[8rem_minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.15fr)] gap-3 border-b border-line bg-surface-2 px-4 py-2.5 pl-[19px] font-mono text-[11px] uppercase tracking-wider text-text-faint">
              {COLUMNS.map((c) => (
                <div key={c.label} className="whitespace-nowrap">
                  {c.sorts ? (
                    <span className="inline-flex items-center gap-2">
                      {c.sorts.map((s, i) => {
                        const activeSort = filters.sort === s.key;
                        return (
                          <React.Fragment key={s.key}>
                            {i > 0 && <span aria-hidden="true" className="text-line-strong">/</span>}
                            <button
                              onClick={() => sortBy(s.key)}
                              title="Sorts by this column; press again to reverse it, and a third time to stop sorting."
                              className={`inline-flex items-center gap-1 font-mono uppercase tracking-wider hover:text-text ${activeSort ? 'font-semibold text-text' : 'text-text-faint'}`}
                            >
                              {s.label}
                              {activeSort &&
                                (filters.desc ? (
                                  <ArrowDown className="h-3 w-3 text-accent" aria-hidden="true" />
                                ) : (
                                  <ArrowUp className="h-3 w-3 text-accent" aria-hidden="true" />
                                ))}
                            </button>
                          </React.Fragment>
                        );
                      })}
                      {c.label === 'Event' && (
                        <span
                          className="normal-case tracking-normal tabular-nums text-text-muted"
                          aria-label={rows.length < events.length ? `${rows.length} of ${events.length} events shown` : `${events.length} events`}
                        >
                          <span aria-hidden="true">· {rows.length < events.length ? `${rows.length} of ${events.length}` : events.length}</span>
                        </span>
                      )}
                    </span>
                  ) : c.label === 'Details' ? (
                    <span className="flex items-center justify-between gap-2">
                      <span>{c.label}</span>
                      <Tooltip label={expandLabels ? 'Show compact icons' : 'Expand icons with text labels'}>
                        <button
                          type="button"
                          onClick={toggleExpandLabels}
                          aria-pressed={expandLabels}
                          className={`inline-flex items-center gap-1 rounded-control border px-1.5 py-0.5 font-sans text-[11px] font-medium normal-case tracking-normal transition-colors ${
                            expandLabels
                              ? 'border-accent-tint-line bg-accent-tint text-text'
                              : 'border-line bg-surface-1 text-text-muted hover:border-line-strong hover:text-text'
                          }`}
                        >
                          <Eye className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span>{expandLabels ? 'Compact' : 'Expand labels'}</span>
                        </button>
                      </Tooltip>
                    </span>
                  ) : (
                    c.label
                  )}
                </div>
              ))}
            </div>
            <Ledger bare>
              {(() => {
                const groups = groupEventsForSort(rows, filters.sort);
                const renderRow = (e: LoggedEvent, i: number) => {
                  const needs = needsOf(e, lineups[e.id]);
                  const state = attendanceOf(e, today);
                  const artists = artistsOf(e.seen);
                  const kind = kindLabel(e, editions[e.id]);
                  const eventKind = toEventKind(kind);
                  const edge: LedgerEdge = needs || state === 'confirm' ? 'needs' : eventKind === 'festival' ? 'festival' : eventKind === 'show' ? 'show' : 'none';
                  return (
                    <React.Fragment key={e.id}>
                      {i === todayLine && <TodayIndicator />}
                      <Ledger.Row
                        edge={edge}
                        onOpen={() => onOpen(e.id)}
                        data-event-id={e.id}
                        className="grid grid-cols-[8rem_minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.15fr)] items-start gap-3 px-4 py-3 text-sm"
                      >
                        <div className="whitespace-nowrap">
                          <DateCell e={e} />
                        </div>
                        <div className="min-w-0">
                          <div className="font-medium text-text">
                            <EventTitle event={e} />
                          </div>
                        </div>
                        <div className="min-w-0">
                          {e.venue || e.city ? (
                            <>
                              <div className="text-text">{e.venue ?? <span className="text-text-muted">Venue not known</span>}</div>
                              {e.city && (
                                <div className="mt-0.5 flex items-center gap-1 text-xs text-text-muted">
                                  <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" /> {cityOf(e)}
                                </div>
                              )}
                            </>
                          ) : (
                            dash
                          )}
                        </div>
                        <div className="min-w-0" title={joinNames(e.seen.map((s) => s.name))}>
                          {e.seen.length ? (
                            <div className="flex items-start gap-2">
                              <span className="mt-px shrink-0 rounded-control bg-surface-3 px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-text-muted">
                                {e.seen.length}
                              </span>
                              <div className="min-w-0 space-y-0.5">{artists.length > 0 && <Acts seen={artists} />}</div>
                            </div>
                          ) : (
                            dash
                          )}
                        </div>
                        <div className="min-w-0">
                          <DetailsCell
                            e={e}
                            eventKind={eventKind}
                            state={attendanceOf(e, today)}
                            needs={needs}
                            confirmed={Boolean(e.editionId)}
                            expandLabels={expandLabels}
                            onFilterSeries={(s) => set({ series: s })}
                          />
                        </div>
                      </Ledger.Row>
                    </React.Fragment>
                  );
                };
                if (!groups) return rows.map((e, i) => renderRow(e, i));
                let idx = 0;
                return groups.map((group) => (
                  <React.Fragment key={`${group.key}-${group.events[0]?.id ?? ''}`}>
                    <Ledger.Separator label={group.label} count={group.events.length} />
                    {group.events.map((e) => {
                      const rowIdx = idx++;
                      return renderRow(e, rowIdx);
                    })}
                  </React.Fragment>
                ));
              })()}
              {todayLine === rows.length && todayLine > 0 && <TodayIndicator />}
            </Ledger>
          </div>

          <div className="md:hidden">
            <Ledger>
              {(() => {
                const groups = groupEventsForSort(rows, filters.sort);
                const renderRow = (e: LoggedEvent, i: number) => {
                  const needs = needsOf(e, lineups[e.id]);
                  const state = attendanceOf(e, today);
                  const kind = kindLabel(e, editions[e.id]);
                  const eventKind = toEventKind(kind);
                  const edge: LedgerEdge = needs || state === 'confirm' ? 'needs' : eventKind === 'festival' ? 'festival' : eventKind === 'show' ? 'show' : 'none';
                  return (
                    <React.Fragment key={e.id}>
                      {i === todayLine && <TodayIndicator />}
                      <Ledger.Row edge={edge} onOpen={() => onOpen(e.id)} className="items-start px-3 py-3">
                        <div className="w-12 shrink-0">
                          <DateStack e={e} />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="truncate font-medium text-text">
                            <EventTitle event={e} />
                          </div>
                          {(e.venue || e.city) && (
                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
                              <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                <MapPin className="h-3 w-3 shrink-0 text-text-muted" aria-hidden="true" />
                                {[e.venue, cityOf(e)].filter(Boolean).join(' · ')}
                              </span>
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                            {e.seen.length > 0 && <span className="font-mono tabular-nums">{e.seen.length} seen</span>}
                            <DetailsCell
                              e={e}
                              eventKind={eventKind}
                              state={attendanceOf(e, today)}
                              needs={needs}
                              confirmed={Boolean(e.editionId)}
                              expandLabels={expandLabels}
                              onFilterSeries={(s) => set({ series: s })}
                            />
                          </div>
                        </div>
                      </Ledger.Row>
                    </React.Fragment>
                  );
                };
                if (!groups) return rows.map((e, i) => renderRow(e, i));
                let idx = 0;
                return groups.map((group) => (
                  <React.Fragment key={`${group.key}-${group.events[0]?.id ?? ''}`}>
                    <Ledger.Separator label={group.label} count={group.events.length} />
                    {group.events.map((e) => {
                      const rowIdx = idx++;
                      return renderRow(e, rowIdx);
                    })}
                  </React.Fragment>
                ));
              })()}
              {todayLine === rows.length && todayLine > 0 && <TodayIndicator />}
            </Ledger>
          </div>
        </>
      )}
      <BackToTop />
    </div>
  );
};

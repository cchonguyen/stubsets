import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, Search, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { LoggedEvent } from '../services/lineupApi';
import type { ArtistGenres } from '../services/genres';
import { formatSets } from '../services/genres';
import { scrollBehavior } from '../services/motion';
import type { GenreVocabulary } from '../server/events/genreTypes';
import { levelOf } from '../server/events/genreVocabulary';
import {
  BRIDGE_MIN_WEIGHT,
  bridgeEdgeColor,
  buildGenreConstellation,
  CONSTELLATION_VIEW_H,
  CONSTELLATION_VIEW_W,
  matchingConstellationKeys,
  type ConstellationLimit,
  type ConstellationNode,
  type ConstellationTheme,
} from '../services/genreConstellation';
import { Button } from './ui/Button';
import { Segmented } from './ui/Segmented';

export interface GenreConstellationProps {
  events: LoggedEvent[];
  byArtist: Map<string, ArtistGenres>;
  vocabulary?: GenreVocabulary;
  onClose?: () => void;
  onOpenEvent?: (id: string) => void;
  onOpenArtistsWithGenre?: (filterValue: string) => void;
}

const LIMIT_OPTIONS: Array<{ value: `${ConstellationLimit}`; label: string }> = [
  { value: '40', label: 'Top 40' },
  { value: '60', label: 'Top 60' },
  { value: 'all', label: 'All' },
];

function readDomTheme(): ConstellationTheme {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function fmtDate(d: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    return new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }
  if (/^\d{4}-\d{2}$/.test(d)) {
    return new Date(`${d}-01T12:00:00Z`).toLocaleDateString(undefined, {
      timeZone: 'UTC',
      month: 'short',
      year: 'numeric',
    });
  }
  return d || 'Date not set';
}

interface PaletteTokens {
  cardBg: string;
  cardBorder: string;
  canvasBg: string;
  canvasBorder: string;
  legendBg: string;
  legendBorder: string;
  title: string;
  subtitle: string;
  labelStrong: string;
  labelMuted: string;
  controlBg: string;
  controlBorder: string;
  controlText: string;
  activeBg: string;
  tooltipBg: string;
  tooltipBorder: string;
  ringStroke: string;
  mutedText: string;
  hoverBg: string;
  circleStroke: string;
  bridgeBaseOpacity: number;
  intraBaseOpacity: number;
}

function tokensFor(theme: ConstellationTheme): PaletteTokens {
  if (theme === 'dark') {
    return {
      cardBg: '#12151f',
      cardBorder: '#272c3d',
      canvasBg: '#0e1017',
      canvasBorder: '#232838',
      legendBg: '#161a26',
      legendBorder: '#282e42',
      title: '#f3f5fa',
      subtitle: '#98a2b8',
      labelStrong: '#f3f5fa',
      labelMuted: '#a2adc4',
      controlBg: '#191d2b',
      controlBorder: '#2d3347',
      controlText: '#e4e8f2',
      activeBg: '#2b3148',
      tooltipBg: 'rgba(18, 21, 31, 0.96)',
      tooltipBorder: '#353d56',
      ringStroke: '#ffffff',
      mutedText: '#9aa4b8',
      hoverBg: 'rgba(255,255,255,0.06)',
      circleStroke: 'rgba(255,255,255,0.14)',
      bridgeBaseOpacity: 0.62,
      intraBaseOpacity: 0.48,
    };
  }
  return {
    cardBg: '#ffffff',
    cardBorder: '#e2e5ed',
    canvasBg: '#f8f9fc',
    canvasBorder: '#dcdfe8',
    legendBg: '#ffffff',
    legendBorder: '#e2e5ed',
    title: '#18181b',
    subtitle: '#52525b',
    labelStrong: '#18181b',
    labelMuted: '#52525b',
    controlBg: '#f4f5f8',
    controlBorder: '#d8dbe5',
    controlText: '#18181b',
    activeBg: '#e4e7f0',
    tooltipBg: 'rgba(255, 255, 255, 0.97)',
    tooltipBorder: '#cfd4e2',
    ringStroke: '#18181b',
    mutedText: '#52525b',
    hoverBg: 'rgba(0,0,0,0.05)',
    circleStroke: 'rgba(0,0,0,0.16)',
    bridgeBaseOpacity: 0.72,
    intraBaseOpacity: 0.52,
  };
}

export const GenreConstellation: React.FC<GenreConstellationProps> = ({
  events,
  byArtist,
  vocabulary,
  onClose,
  onOpenEvent,
  onOpenArtistsWithGenre,
}) => {
  const [theme, setTheme] = useState<ConstellationTheme>(readDomTheme);
  const [limit, setLimit] = useState<ConstellationLimit>(60);
  const [includeUnseen, setIncludeUnseen] = useState(false);
  const [search, setSearch] = useState('');
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const [hoveredFamily, setHoveredFamily] = useState<string | null>(null);
  const [isolatedFamily, setIsolatedFamily] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const inspectorMobileRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    panX: number;
    panY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, panX: 0, panY: 0 });
  const [tooltipPos, setTooltipPos] = useState<{ left: number; top: number } | null>(null);

  // Sync live with app Light/Dark theme attribute on <html>.
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const sync = () => setTheme(readDomTheme());
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  const hasTaxonomy = (vocabulary?.genres ?? []).some((g) => levelOf(g) === 'macro');
  const model = useMemo(
    () =>
      hasTaxonomy
        ? buildGenreConstellation(events, byArtist, vocabulary, {
            limit,
            includeUnseenBridges: includeUnseen,
            theme,
          })
        : null,
    [events, byArtist, vocabulary, hasTaxonomy, limit, includeUnseen, theme],
  );

  // Clear stale selection if the node disappeared after a cap/toggle change.
  useEffect(() => {
    if (!model) return;
    if (pinnedKey && !model.nodeByKey.has(pinnedKey)) setPinnedKey(null);
    if (hoveredKey && !model.nodeByKey.has(hoveredKey)) setHoveredKey(null);
    if (isolatedFamily && !model.families.some((f) => f.key === isolatedFamily)) setIsolatedFamily(null);
  }, [model, pinnedKey, hoveredKey, isolatedFamily]);

  // Escape closes pinned inspector -> clears family isolation -> calls onClose.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      if (pinnedKey !== null) setPinnedKey(null);
      else if (isolatedFamily !== null) setIsolatedFamily(null);
      else if (onClose) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [pinnedKey, isolatedFamily, onClose]);

  const tokens = tokensFor(theme);
  const bridgeColor = bridgeEdgeColor(theme);

  const searchMatch = useMemo(
    () => (model ? matchingConstellationKeys(model, search) : { matchedGenreKeys: new Set<string>(), matchedArtistName: null }),
    [model, search],
  );

  const focusState = useMemo(() => {
    if (!model) return { mode: 'all' as const, focusKey: null as string | null, litNodes: null as Set<string> | null };
    const focusKey = pinnedKey && model.nodeByKey.has(pinnedKey) ? pinnedKey : hoveredKey && model.nodeByKey.has(hoveredKey) ? hoveredKey : null;
    if (focusKey) {
      const lit = new Set<string>([focusKey]);
      for (const nb of model.neighborsByKey.get(focusKey) ?? []) lit.add(nb.key);
      return { mode: 'node' as const, focusKey, litNodes: lit };
    }
    if (searchMatch.matchedGenreKeys.size > 0) {
      return { mode: 'search' as const, focusKey: null, litNodes: searchMatch.matchedGenreKeys };
    }
    const activeFam = isolatedFamily ?? hoveredFamily;
    if (activeFam) {
      const lit = new Set<string>(model.nodes.filter((n) => n.familyKey === activeFam).map((n) => n.key));
      return { mode: 'family' as const, focusKey: null, litNodes: lit };
    }
    return { mode: 'all' as const, focusKey: null, litNodes: null };
  }, [model, pinnedKey, hoveredKey, searchMatch, isolatedFamily, hoveredFamily]);

  const hoveredNode = model && hoveredKey ? model.nodeByKey.get(hoveredKey) ?? null : null;
  const pinnedNode = model && pinnedKey ? model.nodeByKey.get(pinnedKey) ?? null : null;

  // Compute clamped floating tooltip coordinates inside the canvas container.
  useEffect(() => {
    if (!hoveredNode || isDragging || !shellRef.current) {
      setTooltipPos(null);
      return;
    }
    const shell = shellRef.current;
    const rect = shell.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const sx = rect.width / CONSTELLATION_VIEW_W;
    const sy = rect.height / CONSTELLATION_VIEW_H;
    const px = (hoveredNode.x * zoom + pan.x) * sx;
    const py = (hoveredNode.y * zoom + pan.y) * sy;

    const tipW = tooltipRef.current?.offsetWidth ?? 240;
    const tipH = tooltipRef.current?.offsetHeight ?? 112;

    let left = px + 14;
    let top = py - tipH - 14;
    if (left + tipW > rect.width - 10) left = px - tipW - 14;
    if (left < 10) left = 10;
    if (top < 10) top = py + 16;
    if (top + tipH > rect.height - 10) top = Math.max(10, rect.height - tipH - 10);

    setTooltipPos({ left: Math.round(left), top: Math.round(top) });
  }, [hoveredNode, zoom, pan, isDragging]);

  // Ctrl / Meta + wheel zooms toward cursor without hijacking normal page scroll.
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>): void => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const rect = shellRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cx = (e.clientX - rect.left) * (CONSTELLATION_VIEW_W / rect.width);
    const cy = (e.clientY - rect.top) * (CONSTELLATION_VIEW_H / rect.height);
    const factor = e.deltaY < 0 ? 1.14 : 0.88;
    setZoom((curZoom) => {
      const nextZoom = Math.max(0.65, Math.min(3.2, curZoom * factor));
      const ratio = nextZoom / curZoom;
      setPan((curPan) => ({
        x: cx - (cx - curPan.x) * ratio,
        y: cy - (cy - curPan.y) * ratio,
      }));
      return nextZoom;
    });
  };

  const zoomBy = (factor: number): void => {
    const cx = CONSTELLATION_VIEW_W / 2;
    const cy = CONSTELLATION_VIEW_H / 2;
    setZoom((curZoom) => {
      const nextZoom = Math.max(0.65, Math.min(3.2, curZoom * factor));
      const ratio = nextZoom / curZoom;
      setPan((curPan) => ({
        x: cx - (cx - curPan.x) * ratio,
        y: cy - (cy - curPan.y) * ratio,
      }));
      return nextZoom;
    });
  };

  const resetView = (): void => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    const target = e.target as Element | null;
    if (target?.closest('[data-constellation-node="true"]')) return;
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      panX: pan.x,
      panY: pan.y,
    };
    setIsDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current.active || !shellRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.hypot(dx, dy) > 5) dragRef.current.moved = true;
    const rect = shellRef.current.getBoundingClientRect();
    setPan({
      x: dragRef.current.panX + dx * (CONSTELLATION_VIEW_W / rect.width),
      y: dragRef.current.panY + dy * (CONSTELLATION_VIEW_H / rect.height),
    });
  };

  // On mobile viewports, scroll the pinned inspector into view when a node is tapped.
  useEffect(() => {
    if (!pinnedKey || typeof window === 'undefined') return;
    if (window.matchMedia && window.matchMedia('(min-width: 768px)').matches) return;
    inspectorMobileRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
  }, [pinnedKey]);

  const endDrag = (): void => {
    dragRef.current.active = false;
    setIsDragging(false);
    window.setTimeout(() => {
      dragRef.current.moved = false;
    }, 0);
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    const target = e.target as Element | null;
    if (dragRef.current.moved) {
      dragRef.current.moved = false;
      return;
    }
    if (target?.closest('[data-constellation-node="true"]')) return;
    if (pinnedKey || isolatedFamily) {
      setPinnedKey(null);
      setIsolatedFamily(null);
    }
  };

  const toggleNodePin = (node: ConstellationNode): void => {
    setPinnedKey((cur) => (cur === node.key ? null : node.key));
  };

  const clearFilters = (): void => {
    setPinnedKey(null);
    setIsolatedFamily(null);
    setSearch('');
  };

  if (!hasTaxonomy || !model) {
    return (
      <div className="space-y-3 rounded-card border border-line bg-surface-1 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-text-muted">The Constellation</h3>
          {onClose && (
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          )}
        </div>
        <p className="text-sm text-text-muted">The Constellation needs the genre tree.</p>
      </div>
    );
  }

  const scopeLabel =
    limit === 'all' || model.shownSeenGenres >= model.totalSeenGenres
      ? `All ${model.shownSeenGenres} Active ${model.shownSeenGenres === 1 ? 'Genre' : 'Genres'}`
      : `Top ${model.shownSeenGenres} Active Genres`;
  const hasActiveFilter = Boolean(pinnedKey || isolatedFamily || search.trim());
  const seenNodesForTable = [...model.nodes]
    .filter((n) => n.seen)
    .sort((a, b) => b.artistCount - a.artistCount || b.sets - a.sets || a.name.localeCompare(b.name));

  const pinnedNeighbors = pinnedNode ? model.neighborsByKey.get(pinnedNode.key) ?? [] : [];
  const intraNeighbors = pinnedNeighbors.filter((nb) => nb.kind === 'intra');
  const bridgeNeighbors = pinnedNeighbors.filter((nb) => nb.kind === 'bridge');

  const inspectorHeader = pinnedNode ? (
    <div
      className="flex flex-wrap items-start justify-between gap-2 border-b pb-2.5"
      style={{ borderColor: tokens.legendBorder }}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center gap-2">
          <span
            className="inline-block h-3 w-3 shrink-0 rounded-full"
            style={{ backgroundColor: pinnedNode.color }}
          />
          <h4 className="truncate text-sm font-semibold capitalize sm:text-base" style={{ color: tokens.title }}>
            {pinnedNode.name}
          </h4>
        </div>
        <p className="text-xs" style={{ color: tokens.mutedText }}>
          {pinnedNode.familyName} &middot; {pinnedNode.macroName}
          {pinnedNode.unseenBridge
            ? ' · Unseen bridge genre'
            : ` · ${pinnedNode.artistCount} ${pinnedNode.artistCount === 1 ? 'artist' : 'artists'} seen · ${formatSets(
                pinnedNode.sets,
              )} ${Math.round(pinnedNode.sets) === 1 ? 'set' : 'sets'}`}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {!pinnedNode.unseenBridge && onOpenArtistsWithGenre && (
          <button
            type="button"
            onClick={() => onOpenArtistsWithGenre(`s:${pinnedNode.key}`)}
            className="min-h-11 rounded-control border px-2 py-1 text-xs font-medium hover:opacity-85 sm:min-h-7"
            style={{
              borderColor: tokens.controlBorder,
              backgroundColor: tokens.controlBg,
              color: tokens.title,
            }}
          >
            See all in Artists &rarr;
          </button>
        )}
        <button
          type="button"
          onClick={() => setPinnedKey(null)}
          aria-label="Close inspector"
          className="inline-flex min-h-11 items-center gap-1 rounded-control border px-2 py-1 text-xs font-medium hover:opacity-85 sm:min-h-7"
          style={{ borderColor: tokens.controlBorder, color: tokens.mutedText }}
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          Close
        </button>
      </div>
    </div>
  ) : null;

  const inspectorBody = pinnedNode ? (
    <div className="space-y-4">
      {/* Artists List */}
      <div className="space-y-2">
        <h5 className="font-mono text-xs font-semibold uppercase tracking-wider" style={{ color: tokens.mutedText }}>
          {pinnedNode.unseenBridge ? 'Artists' : `Artists you've seen (${pinnedNode.artistCount})`}
        </h5>
        {pinnedNode.unseenBridge ? (
          <p className="text-xs" style={{ color: tokens.mutedText }}>
            You haven&apos;t seen an artist in this genre live yet. Explore connected genres to bridge into it.
          </p>
        ) : (
          <ul className="space-y-2 pr-1">
            {pinnedNode.artists.map((artist) => (
              <li
                key={artist.key}
                className="flex flex-col gap-1 border-b pb-2 last:border-b-0"
                style={{ borderColor: tokens.legendBorder }}
              >
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="font-medium" style={{ color: tokens.title }}>
                    {artist.name}
                  </span>
                  <span className="shrink-0 font-mono tabular-nums" style={{ color: tokens.mutedText }}>
                    {artist.sets} {artist.sets === 1 ? 'set' : 'sets'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {artist.events.map((ev) =>
                    onOpenEvent ? (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => onOpenEvent(ev.id)}
                        className="inline-flex items-center rounded-control border px-1.5 py-0.5 text-left text-xs hover:opacity-85"
                        style={{
                          borderColor: tokens.controlBorder,
                          backgroundColor: tokens.controlBg,
                          color: tokens.mutedText,
                        }}
                      >
                        {ev.name} &middot; {fmtDate(ev.date)}
                      </button>
                    ) : (
                      <span
                        key={ev.id}
                        className="inline-flex items-center rounded-control border px-1.5 py-0.5 text-xs"
                        style={{
                          borderColor: tokens.controlBorder,
                          backgroundColor: tokens.controlBg,
                          color: tokens.mutedText,
                        }}
                      >
                        {ev.name} &middot; {fmtDate(ev.date)}
                      </span>
                    ),
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Connected Genres */}
      <div className="space-y-3">
        <div className="space-y-1.5">
          <h5 className="font-mono text-xs font-semibold uppercase tracking-wider" style={{ color: tokens.mutedText }}>
            Same family ({intraNeighbors.length})
          </h5>
          <div className="flex flex-wrap gap-1.5">
            {intraNeighbors.length === 0 ? (
              <span className="text-xs" style={{ color: tokens.mutedText }}>
                None in current view.
              </span>
            ) : (
              intraNeighbors.map((nb) => {
                const other = model.nodeByKey.get(nb.key);
                if (!other) return null;
                return (
                  <button
                    key={other.key}
                    type="button"
                    onClick={() => setPinnedKey(other.key)}
                    className="inline-flex items-center gap-1.5 rounded-control border px-2 py-1 text-xs hover:opacity-85"
                    style={{
                      borderColor: tokens.controlBorder,
                      backgroundColor: tokens.controlBg,
                      color: tokens.title,
                    }}
                  >
                    <span
                      className="inline-block h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: other.color }}
                    />
                    <span className="capitalize">{other.name}</span>
                    <span className="font-mono tabular-nums" style={{ color: tokens.mutedText }}>
                      {nb.weight.toFixed(2)}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <h5 className="font-mono text-xs font-semibold uppercase tracking-wider" style={{ color: bridgeColor }}>
            Cross-family bridges ({bridgeNeighbors.length})
          </h5>
          <div className="flex flex-wrap gap-1.5">
            {bridgeNeighbors.length === 0 ? (
              <span className="text-xs" style={{ color: tokens.mutedText }}>
                None &ge; {BRIDGE_MIN_WEIGHT.toFixed(2)} in current view.
              </span>
            ) : (
              bridgeNeighbors.map((nb) => {
                const other = model.nodeByKey.get(nb.key);
                if (!other) return null;
                return (
                  <button
                    key={other.key}
                    type="button"
                    onClick={() => setPinnedKey(other.key)}
                    className="inline-flex items-center gap-1.5 rounded-control border px-2 py-1 text-xs hover:opacity-85"
                    style={{
                      borderColor: bridgeColor,
                      backgroundColor: tokens.controlBg,
                      color: tokens.title,
                    }}
                  >
                    <span
                      className="inline-block h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: other.color }}
                    />
                    <span className="capitalize">{other.name}</span>
                    <span className="font-mono tabular-nums" style={{ color: tokens.mutedText }}>
                      {nb.weight.toFixed(2)}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <section
      className="space-y-3 rounded-card border p-3 sm:p-5 transition-colors motion-reduce:transition-none"
      style={{ backgroundColor: tokens.cardBg, borderColor: tokens.cardBorder }}
    >
      {/* Header */}
      <header className="relative flex flex-col items-center gap-1 text-center">
        {onClose && (
          <div className="w-full flex justify-end sm:absolute sm:right-0 sm:top-0 sm:w-auto">
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        )}
        <h3 className="text-base font-semibold tracking-tight sm:text-xl" style={{ color: tokens.title }}>
          Empirical Genre Association Network ({scopeLabel} from Your {model.totalSeenArtists.toLocaleString()}{' '}
          {model.totalSeenArtists === 1 ? 'Artist' : 'Artists'})
        </h3>
        <p className="text-xs" style={{ color: tokens.subtitle }}>
          Node size = seen artist count | Solid edges = intra-family affinity | Dashed gold edges = cross-family
          live-scene bridges (affinity &ge; {BRIDGE_MIN_WEIGHT.toFixed(2)})
        </p>
      </header>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="relative min-w-[200px] max-w-[320px] flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
            style={{ color: tokens.mutedText }}
            aria-hidden="true"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search genre or seen artist..."
            aria-label="Search genre or seen artist"
            className="min-h-11 w-full rounded-control border pl-8 pr-7 text-xs outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent sm:min-h-8"
            style={{
              backgroundColor: tokens.controlBg,
              borderColor: tokens.controlBorder,
              color: tokens.controlText,
            }}
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-control p-1 opacity-70 hover:opacity-100"
              style={{ color: tokens.controlText }}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {searchMatch.matchedArtistName && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-control border px-2 py-1 text-xs font-medium sm:min-h-8"
              style={{
                backgroundColor: tokens.activeBg,
                borderColor: bridgeColor,
                color: tokens.title,
              }}
            >
              Highlighting {searchMatch.matchedGenreKeys.size} genres for {searchMatch.matchedArtistName}
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}

          {model.totalSeenGenres > 40 && (
            <Segmented
              compact
              label="Genre cap"
              options={LIMIT_OPTIONS}
              value={String(limit) as `${ConstellationLimit}`}
              onChange={(v) => setLimit(v === 'all' ? 'all' : (Number(v) as 40 | 60))}
            />
          )}

          {model.availableUnseenCount > 0 && (
            <button
              type="button"
              role="switch"
              aria-checked={includeUnseen}
              onClick={() => setIncludeUnseen((cur) => !cur)}
              className="inline-flex min-h-11 items-center gap-2 rounded-control border px-2.5 py-1 text-xs font-medium sm:min-h-8"
              style={{
                backgroundColor: includeUnseen ? tokens.activeBg : tokens.controlBg,
                borderColor: includeUnseen ? bridgeColor : tokens.controlBorder,
                color: tokens.controlText,
              }}
            >
              <span>Unseen bridges</span>
              <span className="font-mono opacity-75">{includeUnseen ? 'On' : 'Off'}</span>
            </button>
          )}

          <div
            className="inline-flex items-center rounded-control border p-0.5"
            style={{ backgroundColor: tokens.controlBg, borderColor: tokens.controlBorder }}
            aria-label="Zoom controls"
          >
            <button
              type="button"
              onClick={() => zoomBy(1.2)}
              aria-label="Zoom in"
              title="Zoom in"
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-control hover:opacity-80 sm:min-h-7 sm:min-w-7"
              style={{ color: tokens.controlText }}
            >
              <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => zoomBy(0.83)}
              aria-label="Zoom out"
              title="Zoom out"
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-control hover:opacity-80 sm:min-h-7 sm:min-w-7"
              style={{ color: tokens.controlText }}
            >
              <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={resetView}
              aria-label="Reset view"
              title="Reset view"
              className="inline-flex min-h-9 items-center gap-1 rounded-control px-2 text-xs font-medium hover:opacity-80 sm:min-h-7"
              style={{ color: tokens.controlText }}
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Reset
            </button>
          </div>
        </div>
      </div>

      {/* Hint / Clear Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs" style={{ color: tokens.mutedText }}>
        <span>
          Hover a node to highlight connections &middot; Click a node to inspect seen artists &amp; shows &middot; Drag
          to pan &middot; Ctrl/pinch-scroll to zoom
        </span>
        {hasActiveFilter && (
          <button
            type="button"
            onClick={clearFilters}
            className="font-medium underline underline-offset-2"
            style={{ color: tokens.title }}
          >
            Clear selection
          </button>
        )}
      </div>

      {model.totalSeenGenres === 0 ? (
        <div
          className="rounded-card border border-dashed p-10 text-center text-sm"
          style={{ backgroundColor: tokens.canvasBg, borderColor: tokens.canvasBorder, color: tokens.mutedText }}
        >
          No genres yet. The map lights up as your seen artists get genres.
        </div>
      ) : (
        <>
          {/* Interactive SVG Network Stage */}
          <div
            ref={shellRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onClick={handleCanvasClick}
            onWheel={handleWheel}
            className={`relative overflow-hidden rounded-control border select-none transition-colors motion-reduce:transition-none ${
              isDragging ? 'cursor-grabbing' : 'cursor-grab'
            }`}
            style={{
              backgroundColor: tokens.canvasBg,
              borderColor: tokens.canvasBorder,
              touchAction: 'pan-y',
            }}
          >
            <svg
              viewBox={`0 0 ${CONSTELLATION_VIEW_W} ${CONSTELLATION_VIEW_H}`}
              role="group"
              aria-label="Empirical genre association network"
              className="block h-auto w-full"
            >
              <g transform={`translate(${pan.x.toFixed(1)} ${pan.y.toFixed(1)}) scale(${zoom.toFixed(3)})`}>
                {/* Edges */}
                <g>
                  {model.edges.map((ed) => {
                    const a = model.nodeByKey.get(ed.source);
                    const b = model.nodeByKey.get(ed.target);
                    if (!a || !b) return null;
                    const isBridge = ed.kind === 'bridge';
                    let opacity: number;
                    if (focusState.mode === 'all') {
                      opacity = isBridge ? tokens.bridgeBaseOpacity : tokens.intraBaseOpacity;
                    } else if (focusState.mode === 'node') {
                      const incident = ed.source === focusState.focusKey || ed.target === focusState.focusKey;
                      opacity = incident ? 0.96 : 0.07;
                    } else {
                      const both = Boolean(
                        focusState.litNodes?.has(ed.source) && focusState.litNodes?.has(ed.target),
                      );
                      opacity = both ? 0.88 : 0.08;
                    }
                    return (
                      <line
                        key={ed.id}
                        x1={a.x.toFixed(1)}
                        y1={a.y.toFixed(1)}
                        x2={b.x.toFixed(1)}
                        y2={b.y.toFixed(1)}
                        stroke={ed.color}
                        strokeWidth={isBridge ? 1.1 + ed.weight * 2.0 : 1.0 + ed.weight * 2.4}
                        strokeDasharray={isBridge ? '6 5' : undefined}
                        opacity={opacity}
                        className="transition-opacity duration-150 motion-reduce:transition-none"
                      />
                    );
                  })}
                </g>

                {/* Nodes */}
                <g>
                  {model.nodes.map((n) => {
                    const isLit = !focusState.litNodes || focusState.litNodes.has(n.key);
                    const isFocused = n.key === focusState.focusKey || n.key === pinnedKey;
                    const label = n.unseenBridge
                      ? `${n.name}: unseen bridge genre`
                      : `${n.name}: ${n.artistCount} ${n.artistCount === 1 ? 'artist' : 'artists'} seen, ${formatSets(n.sets)} ${
                          Math.round(n.sets) === 1 ? 'set' : 'sets'
                        }`;
                    return (
                      <g
                        key={n.key}
                        data-constellation-node="true"
                        role="button"
                        tabIndex={0}
                        aria-label={label}
                        aria-pressed={pinnedKey === n.key}
                        style={{ scale: 'none' }}
                        className="cursor-pointer focus:outline-none"
                        onPointerDown={(ev) => {
                          ev.stopPropagation();
                        }}
                        onPointerEnter={() => {
                          if (!isDragging) setHoveredKey(n.key);
                        }}
                        onPointerLeave={() => {
                          setHoveredKey((cur) => (cur === n.key ? null : cur));
                        }}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          toggleNodePin(n);
                        }}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter' || ev.key === ' ') {
                            ev.preventDefault();
                            toggleNodePin(n);
                          }
                        }}
                      >
                        {n.unseenBridge && (
                          <circle
                            cx={n.x.toFixed(1)}
                            cy={n.y.toFixed(1)}
                            r={(n.r + 3.5).toFixed(1)}
                            fill="none"
                            stroke={n.color}
                            strokeWidth={1.2}
                            opacity={isLit ? 0.75 : 0.14}
                            className="motion-safe:animate-pulse"
                            pointerEvents="none"
                          />
                        )}
                        <circle
                          cx={n.x.toFixed(1)}
                          cy={n.y.toFixed(1)}
                          r={(n.r + 4.5).toFixed(1)}
                          fill="none"
                          stroke={tokens.ringStroke}
                          strokeWidth={2}
                          opacity={isFocused ? 0.95 : 0}
                          pointerEvents="none"
                        />
                        <circle
                          cx={n.x.toFixed(1)}
                          cy={n.y.toFixed(1)}
                          r={n.r.toFixed(1)}
                          fill={n.unseenBridge ? tokens.canvasBg : n.color}
                          stroke={n.unseenBridge ? n.color : tokens.circleStroke}
                          strokeWidth={n.unseenBridge ? 2 : 1}
                          strokeDasharray={n.unseenBridge ? '3 2' : undefined}
                          opacity={isLit ? 1 : 0.14}
                          className="transition-opacity duration-150 motion-reduce:transition-none"
                          pointerEvents="none"
                        />
                        <circle
                          cx={n.x.toFixed(1)}
                          cy={n.y.toFixed(1)}
                          r={Math.max(n.r + 4, 14).toFixed(1)}
                          fill="transparent"
                        />
                      </g>
                    );
                  })}
                </g>

                {/* Labels */}
                <g pointerEvents="none">
                  {model.nodes.map((n) => {
                    const isLit = !focusState.litNodes || focusState.litNodes.has(n.key);
                    return (
                      <text
                        key={`lbl-${n.key}`}
                        x={n.labelX.toFixed(1)}
                        y={n.labelY.toFixed(1)}
                        textAnchor={n.labelAnchor}
                        fontSize={n.prominent ? 12.5 : 11.2}
                        fontWeight={n.prominent ? 700 : 400}
                        fill={n.prominent ? tokens.labelStrong : tokens.labelMuted}
                        opacity={isLit ? 1 : 0.14}
                        className="transition-opacity duration-150 motion-reduce:transition-none"
                      >
                        {n.name}
                      </text>
                    );
                  })}
                </g>
              </g>
            </svg>

            {/* Clamped Hover Tooltip (suppressed for already-pinned node) */}
            {hoveredNode && hoveredNode.key !== pinnedKey && !isDragging && (
              <div
                ref={tooltipRef}
                role="status"
                aria-live="polite"
                className="pointer-events-none absolute z-20 min-w-[210px] max-w-[280px] rounded-control border px-3 py-2.5 shadow-lg transition-opacity duration-100 motion-reduce:transition-none"
                style={{
                  backgroundColor: tokens.tooltipBg,
                  borderColor: tokens.tooltipBorder,
                  color: tokens.title,
                  left: tooltipPos?.left ?? 10,
                  top: tooltipPos?.top ?? 10,
                  visibility: tooltipPos ? 'visible' : 'hidden',
                }}
              >
                <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold capitalize">
                  <span
                    className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${hoveredNode.unseenBridge ? 'border-2' : ''}`}
                    style={
                      hoveredNode.unseenBridge
                        ? { borderColor: hoveredNode.color }
                        : { backgroundColor: hoveredNode.color }
                    }
                  />
                  {hoveredNode.name}
                </div>
                {hoveredNode.unseenBridge ? (
                  <>
                    <div className="mb-1 text-xs" style={{ color: tokens.mutedText }}>
                      {hoveredNode.familyName} &middot; Not seen yet
                    </div>
                    <div className="text-xs" style={{ color: tokens.mutedText }}>
                      Connected to:{' '}
                      <span style={{ color: tokens.title }}>
                        {(model.neighborsByKey.get(hoveredNode.key) ?? [])
                          .map((nb) => model.nodeByKey.get(nb.key)?.name)
                          .filter(Boolean)
                          .slice(0, 3)
                          .join(', ') || 'None'}
                      </span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="mb-1.5 text-xs" style={{ color: tokens.mutedText }}>
                      {hoveredNode.familyName} &middot;{' '}
                      <span className="font-mono tabular-nums">{hoveredNode.artistCount}</span>{' '}
                      {hoveredNode.artistCount === 1 ? 'artist' : 'artists'} &middot;{' '}
                      <span className="font-mono tabular-nums">{formatSets(hoveredNode.sets)}</span>{' '}
                      {Math.round(hoveredNode.sets) === 1 ? 'set' : 'sets'}
                    </div>
                    <div className="text-xs leading-relaxed" style={{ color: tokens.title }}>
                      {hoveredNode.artists
                        .slice(0, 5)
                        .map((a) => a.name)
                        .join(', ')}
                      {hoveredNode.artistCount > 5 && (
                        <span style={{ color: tokens.mutedText }}> +{hoveredNode.artistCount - 5} more</span>
                      )}
                    </div>
                    <div className="mt-1.5 text-xs italic" style={{ color: tokens.mutedText }}>
                      Click to inspect all artists &amp; shows
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Desktop In-Viewport Inspector Drawer */}
            {pinnedNode && (
              <aside
                role="region"
                aria-label={`Your artists and shows in ${pinnedNode.name}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onWheel={(e) => e.stopPropagation()}
                className="hidden md:flex absolute inset-y-3 right-3 z-30 w-[340px] max-w-[44%] flex-col overflow-hidden rounded-control border p-3.5 shadow-2xl select-text cursor-default"
                style={{
                  backgroundColor: tokens.tooltipBg,
                  borderColor: tokens.tooltipBorder,
                  color: tokens.title,
                }}
              >
                <div className="shrink-0">{inspectorHeader}</div>
                <div className="mt-3 min-h-0 flex-1 overflow-y-auto pr-1">{inspectorBody}</div>
              </aside>
            )}
          </div>

          {/* Mobile Pinned Genre Inspector Panel (above bottom legend) */}
          {pinnedNode && (
            <div
              ref={inspectorMobileRef}
              role="region"
              aria-label={`Your artists and shows in ${pinnedNode.name}`}
              className="space-y-3 rounded-control border p-4 md:hidden"
              style={{
                backgroundColor: tokens.legendBg,
                borderColor: tokens.legendBorder,
                color: tokens.title,
              }}
            >
              {inspectorHeader}
              {inspectorBody}
            </div>
          )}

          {/* Interactive Multi-Column Family Legend */}
          <div
            className="rounded-control border p-3"
            style={{ backgroundColor: tokens.legendBg, borderColor: tokens.legendBorder }}
          >
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {model.families.map((f) => {
                const active = isolatedFamily === f.key;
                return (
                  <button
                    key={f.key}
                    type="button"
                    onPointerEnter={() => setHoveredFamily(f.key)}
                    onPointerLeave={() => setHoveredFamily((cur) => (cur === f.key ? null : cur))}
                    onClick={() => {
                      setIsolatedFamily((cur) => (cur === f.key ? null : f.key));
                      setPinnedKey(null);
                    }}
                    className="flex min-h-8 items-center gap-2 rounded-control border px-1.5 py-1 text-left transition-opacity motion-reduce:transition-none"
                    style={{
                      opacity: isolatedFamily && !active ? 0.42 : 1,
                      borderColor: active ? f.color : 'transparent',
                      backgroundColor: active ? tokens.hoverBg : 'transparent',
                    }}
                  >
                    <span className="inline-block h-2.5 w-5 shrink-0 rounded-[1px]" style={{ backgroundColor: f.color }} />
                    <span className="truncate" style={{ color: tokens.title }}>
                      {f.name}
                    </span>
                  </button>
                );
              })}
              <div className="flex min-h-8 items-center gap-2 px-1.5 py-1 text-xs">
                <span className="inline-block w-5 shrink-0 border-t-2 border-dashed" style={{ borderColor: bridgeColor }} />
                <span className="truncate" style={{ color: tokens.subtitle }}>
                  Cross-family bridge edge
                </span>
              </div>
            </div>
          </div>
        </>
      )}

      <table className="sr-only">
        <caption>Your genres: family, macro, seen artists and sets</caption>
        <thead>
          <tr>
            <th scope="col">Genre</th>
            <th scope="col">Family</th>
            <th scope="col">Macro</th>
            <th scope="col">Seen artists</th>
            <th scope="col">Sets</th>
          </tr>
        </thead>
        <tbody>
          {seenNodesForTable.map((n) => (
            <tr key={n.key}>
              <td>{n.name}</td>
              <td>{n.familyName}</td>
              <td>{n.macroName}</td>
              <td>{n.artistCount}</td>
              <td>{formatSets(n.sets)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
};

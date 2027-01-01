import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { genresApi, type GenresList } from '../../services/lineupApi';
import { genresByArtist } from '../../services/genres';
import { shareGroup } from '../../server/events/genreVocabulary';
import { isFestivalCard } from '../../services/agendaRhythm';
import { placeLabel } from '../../services/format';
import { dateChip, RIVER_ZOOMS, riverLayout, RiverItem, riverStretch, TimelineSpan, TimelineViewProps } from '../../services/timeline';
import { Popover } from '../ui/Popover';
import { Switch } from '../ui/Switch';

// River: events along a vertical top-to-bottom time axis you drag or scroll
// through, zoomed from about a decade down to a month, with a light grid in
// the background. Concerts are dots, runs of days are vertical bars, sized in
// steps by acts you logged (none logged draws like one act) with concentric
// pulse rings as size grows, spread from left to right across the full width,
// with a line for today. Names show beside the marks once zoomed in. A mark
// opens a short list of the events on its days (hover with a mouse, tap on a
// touch screen, Enter on a keyboard); the marks also carry the browser's
// title as the screen-reader name.

const AXIS_X = 92;
const PAD_Y = 24;
const GRID_SIZE = 24;
const RING_GAP = 6;

const ATTENDANCE_LABEL: Record<TimelineSpan['attendance'], string> = {
  went: 'Went',
  confirm: 'Did you go?',
  upcoming: 'Upcoming',
};

interface RiverProps extends TimelineViewProps {
  onShowInAgenda?: (eventId: string) => void; // "and N more": Agenda opens at this event
}

interface PlacedItem {
  item: RiverItem;
  cx: number;
  cy: number;
  vr: number;
  barH: number;
  rings: number;
  outerPad: number;
}

const MARK_CLASS = (item: RiverItem) => {
  if (item.span.attendance === 'confirm') return 'fill-transparent stroke-warn';
  if (item.span.attendance === 'upcoming') return 'fill-transparent stroke-accent';
  return isFestivalCard(item.span.event, item.span.kind) ? 'fill-second' : 'fill-accent-fill';
};

const RING_STROKE_CLASS = (item: RiverItem) => {
  if (item.span.attendance === 'confirm') return 'stroke-warn';
  if (item.span.attendance === 'upcoming') return 'stroke-accent';
  return isFestivalCard(item.span.event, item.span.kind) ? 'stroke-second' : 'stroke-accent-fill';
};

const RIVER_GENRE_KEY = 'liveArchive.riverColorByGenre';
const GENRE_PALETTE = ['#e11d48', '#38bdf8', '#34d399', '#f59e0b', '#a78bfa', '#f472b6', '#2dd4bf', '#fb923c'];

type GenreData = Pick<GenresList, 'genres' | 'vocabulary' | 'map'>;
const NO_GENRES: GenreData = { genres: [], vocabulary: { genres: [] }, map: [] };

function readColorByGenre(): boolean {
  try {
    return window.localStorage.getItem(RIVER_GENRE_KEY) === '1';
  } catch {
    return false;
  }
}

export const RiverView: React.FC<RiverProps> = ({ model, onOpen, onShowInAgenda }) => {
  const [zoom, setZoom] = useState(1);
  const [containerWidth, setContainerWidth] = useState(800);
  const [colorByGenre, setColorByGenre] = useState(readColorByGenre);
  const [genreData, setGenreData] = useState<GenreData>(NO_GENRES);
  useEffect(() => {
    genresApi
      .list()
      .then((r) => setGenreData({ genres: r.genres, vocabulary: r.vocabulary, map: r.map }))
      .catch(() => setGenreData(NO_GENRES));
  }, []);
  const byArtist = useMemo(
    () => genresByArtist(genreData.genres, genreData.vocabulary, genreData.map),
    [genreData],
  );
  const toggleColorByGenre = (next: boolean) => {
    setColorByGenre(next);
    try {
      window.localStorage.setItem(RIVER_GENRE_KEY, next ? '1' : '0');
    } catch {
      // Storage blocked or full: still works for this session.
    }
  };
  const gridId = useId();
  const layout = useMemo(() => riverLayout(model, RIVER_ZOOMS[zoom]), [model, zoom]);
  const box = useRef<HTMLDivElement>(null);
  const centre = useRef<number | null>(null); // the share of the height at the middle of the screen, kept across zooms
  const drag = useRef<{ y: number; top: number } | null>(null);
  const moved = useRef(false); // you scrolled or dragged; until then zooming stays on today

  const hasLayout = Boolean(layout);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const sync = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(sync);
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasLayout]);

  const totalHeight = layout ? layout.width + PAD_Y * 2 : 0;

  // Open on today; after a zoom, keep the same moment in the middle.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !layout) return;
    const share = centre.current ?? (PAD_Y + layout.todayX) / totalHeight;
    el.scrollTop = share * totalHeight - el.clientHeight / 2;
  }, [layout, totalHeight]);

  const zoomTo = (next: number) => {
    const el = box.current;
    if (el && layout) {
      centre.current = moved.current
        ? (el.scrollTop + el.clientHeight / 2) / totalHeight
        : (PAD_Y + layout.todayX) / totalHeight;
    }
    setZoom(Math.max(0, Math.min(RIVER_ZOOMS.length - 1, next)));
  };

  const placed = useMemo<PlacedItem[]>(() => {
    if (!layout) return [];
    const hasLabels = layout.items.some((i) => i.label);
    const plotLeft = AXIS_X + 28;
    const plotRight = Math.max(containerWidth - 28, plotLeft + 180);
    const plotWidth = plotRight - plotLeft;
    const cols = hasLabels
      ? Math.max(1, Math.floor(plotWidth / 190))
      : Math.max(2, Math.min(10, Math.floor(plotWidth / 76)));
    const colWidth = plotWidth / cols;
    const colBottoms = new Array<number>(cols).fill(-Infinity);
    let nextCol = 0;

    return layout.items.map((item) => {
      const vr = Math.round(item.r * 1.75 + 2);
      const step = Math.max(1, Math.min(4, Math.round((item.r - 2) / 2)));
      const rings = step - 1;
      const outerPad = rings * RING_GAP;
      const cy = PAD_Y + item.x;
      const barH = Math.max(item.w, vr * 2);

      let chosen = -1;
      for (let offset = 0; offset < cols; offset++) {
        const c = (nextCol + offset) % cols;
        if (colBottoms[c] < cy - outerPad - 6) {
          chosen = c;
          break;
        }
      }
      if (chosen < 0) {
        chosen = 0;
        for (let c = 1; c < cols; c++) {
          if (colBottoms[c] < colBottoms[chosen]) chosen = c;
        }
      }

      colBottoms[chosen] = cy + barH + outerPad;
      nextCol = (chosen + 1) % cols;

      const cx = hasLabels
        ? plotLeft + chosen * colWidth + vr + outerPad + 8
        : plotLeft + (chosen + 0.5) * colWidth;

      return { item, cx, cy, vr, barH, rings, outerPad };
    });
  }, [layout, containerWidth]);

  const { topGroupByEventId, legendGroups, colorForGroup } = useMemo(() => {
    const topByEvent = new Map<string, string>();
    const counts = new Map<string, number>();
    for (const { item } of placed) {
      const e = item.span.event;
      const weights = new Map<string, number>();
      for (const s of e.seen) {
        const g = byArtist.get(s.key);
        if (!g?.genres.length) continue;
        for (const x of g.genres) {
          const grp = shareGroup(x);
          weights.set(grp, (weights.get(grp) ?? 0) + x.weight);
        }
      }
      if (!weights.size) continue;
      const top = [...weights.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
      topByEvent.set(e.id, top);
      counts.set(top, (counts.get(top) ?? 0) + 1);
    }
    const ordered = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([g]) => g);
    const colorMap = new Map(ordered.map((g, i) => [g, GENRE_PALETTE[i % GENRE_PALETTE.length]]));
    return { topGroupByEventId: topByEvent, legendGroups: ordered, colorForGroup: colorMap };
  }, [placed, byArtist]);

  if (!layout) return <p className="py-10 text-center text-sm text-text-muted">No dated events match these filters.</p>;

  const todayY = PAD_Y + layout.todayX;
  const showGenreColors = colorByGenre && legendGroups.length > 0;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
        <span>Drag or scroll up and down. Tap a mark to open it.</span>
        <span className="flex flex-wrap items-center gap-2">
          {legendGroups.length > 0 && (
            <Switch checked={colorByGenre} onChange={toggleColorByGenre} label="Colour by genre" />
          )}
          <span className="flex items-center gap-1">
          <button
            onClick={() => zoomTo(zoom - 1)}
            disabled={zoom === 0}
            aria-label="Zoom out"
            className="flex min-h-11 min-w-11 items-center justify-center rounded-control border border-line-strong bg-surface-1 text-text-muted hover:border-accent-tint-line hover:text-text disabled:opacity-40 sm:min-h-9 sm:min-w-9"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => zoomTo(zoom + 1)}
            disabled={zoom === RIVER_ZOOMS.length - 1}
            aria-label="Zoom in"
            className="flex min-h-11 min-w-11 items-center justify-center rounded-control border border-line-strong bg-surface-1 text-text-muted hover:border-accent-tint-line hover:text-text disabled:opacity-40 sm:min-h-9 sm:min-w-9"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          </span>
        </span>
      </div>
      {showGenreColors ? (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-muted">
          {legendGroups.map((g) => (
            <span key={g} className="inline-flex items-center gap-1.5">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: colorForGroup.get(g) }}
                aria-hidden="true"
              />
              <span>{g}</span>
            </span>
          ))}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-second" aria-hidden="true" />
            Festival
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-accent-fill" aria-hidden="true" />
            Concert
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border border-dashed border-accent" aria-hidden="true" />
            Upcoming
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border border-dashed border-warn" aria-hidden="true" />
            Did you go?
          </span>
          <span className="text-text-faint">· Rings = acts logged</span>
        </div>
      )}
      <div
        ref={box}
        className="h-[65vh] min-h-[420px] max-h-[760px] cursor-grab overflow-x-hidden overflow-y-auto rounded-card border border-line-strong bg-surface-1 active:cursor-grabbing"
        onWheel={() => (moved.current = true)}
        onTouchStart={() => (moved.current = true)}
        onPointerDown={(e) => {
          moved.current = true;
          if (e.pointerType !== 'mouse' || (e.target as Element).closest('[data-mark]')) return;
          drag.current = { y: e.clientY, top: e.currentTarget.scrollTop };
        }}
        onPointerMove={(e) => {
          if (drag.current) e.currentTarget.scrollTop = drag.current.top - (e.clientY - drag.current.y);
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerLeave={() => (drag.current = null)}
      >
        <div className="relative w-full" style={{ height: totalHeight }}>
          <svg
            width="100%"
            height={totalHeight}
            className="block select-none"
            role="img"
            aria-label="Events along a vertical time axis"
          >
            <defs>
              <pattern id={gridId} width={GRID_SIZE} height={GRID_SIZE} patternUnits="userSpaceOnUse">
                <path
                  d={`M ${GRID_SIZE} 0 L 0 0 0 ${GRID_SIZE}`}
                  fill="none"
                  className="stroke-line"
                  strokeWidth={1}
                  strokeOpacity={0.35}
                />
              </pattern>
            </defs>
            <rect x={AXIS_X} y={0} width="100%" height={totalHeight} fill={`url(#${gridId})`} />
            <line x1={AXIS_X} x2={AXIS_X} y1={0} y2={totalHeight} className="stroke-line" strokeWidth={1} />
            {layout.ticks.map((t) => {
              const ty = PAD_Y + t.x;
              return (
                <g key={`${t.label}-${t.x}`}>
                  <line
                    x1={AXIS_X}
                    x2="100%"
                    y1={ty}
                    y2={ty}
                    className={t.major ? 'stroke-line-strong' : 'stroke-line'}
                    strokeWidth={1}
                  />
                  <text
                    x={AXIS_X - 10}
                    y={t.major ? ty + 8 : ty + 3}
                    textAnchor="end"
                    className={t.major ? 'fill-text font-poster text-[24px] tracking-wide' : 'fill-text-faint font-mono text-[9px] uppercase'}
                  >
                    {t.label}
                  </text>
                </g>
              );
            })}
            <line x1={AXIS_X} x2="100%" y1={todayY} y2={todayY} className="stroke-accent" strokeWidth={1.5} strokeDasharray="3 3" />
            <text x={AXIS_X - 10} y={todayY - 5} textAnchor="end" className="fill-accent font-mono text-[9px] font-bold uppercase">
              Today
            </text>
            {placed.map(({ item, cx, cy, vr, barH, rings, outerPad }) => {
              const outlined = item.span.attendance !== 'went';
              const grp = showGenreColors ? topGroupByEventId.get(item.span.event.id) : undefined;
              const genreColor = grp ? colorForGroup.get(grp) : undefined;
              const common = {
                className: `${MARK_CLASS(item)} cursor-pointer hover:brightness-110`,
                strokeWidth: outlined ? 2 : 0,
                strokeDasharray: outlined ? '4 3' : undefined,
                style: genreColor ? (outlined ? { stroke: genreColor } : { fill: genreColor }) : undefined,
              };
              const ringClass = RING_STROKE_CLASS(item);
              const ringIndices = Array.from({ length: rings }, (_, idx) => rings - idx);
              return (
                <g key={item.span.id}>
                  <title>
                    {item.span.title}
                    {item.span.attendance === 'confirm' ? ' (did you go?)' : item.span.attendance === 'upcoming' ? ' (upcoming)' : ''}
                  </title>
                  {ringIndices.map((i) => {
                    const ringPad = i * RING_GAP;
                    const opacity = Number((0.48 - (i - 1) * 0.13).toFixed(2));
                    return item.w > 0 ? (
                      <rect
                        key={i}
                        x={cx - vr - ringPad}
                        y={cy - ringPad}
                        width={(vr + ringPad) * 2}
                        height={barH + ringPad * 2}
                        rx={vr + ringPad}
                        fill="none"
                        className={ringClass}
                        style={genreColor ? { stroke: genreColor } : undefined}
                        strokeWidth={1.5}
                        strokeOpacity={opacity}
                      />
                    ) : (
                      <circle
                        key={i}
                        cx={cx}
                        cy={cy + vr}
                        r={vr + ringPad}
                        fill="none"
                        className={ringClass}
                        style={genreColor ? { stroke: genreColor } : undefined}
                        strokeWidth={1.5}
                        strokeOpacity={opacity}
                      />
                    );
                  })}
                  {item.w > 0 ? (
                    <rect x={cx - vr} y={cy} width={vr * 2} height={barH} rx={vr} {...common} />
                  ) : (
                    <circle cx={cx} cy={cy + vr} r={vr} {...common} />
                  )}
                  {item.label && (
                    <text x={cx + vr + outerPad + 8} y={cy + vr + 4} className="pointer-events-none fill-text text-xs">
                      {item.span.attendance === 'confirm' ? '? ' : ''}
                      {item.span.title}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
          {placed.map(({ item, cx, cy, vr, barH }) => {
            const pad = 4;
            const { shown, more } = riverStretch(model, item.span);
            return (
              <div
                key={item.span.id}
                data-mark
                className="absolute"
                style={{ left: cx - vr - pad, top: cy - pad, width: vr * 2 + pad * 2, height: barH + pad * 2 }}
              >
                <Popover
                  label={`${item.span.title}, ${dateChip(item.span)}`}
                  className="h-full w-full"
                  content={<Stretch shown={shown} more={more} onOpen={onOpen} onMore={() => onShowInAgenda?.(item.span.id)} />}
                >
                  <span className="block h-full w-full" />
                </Popover>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

// The list under a mark: the events on its days, each one tap to open.
const Stretch: React.FC<{ shown: TimelineSpan[]; more: number; onOpen: (id: string) => void; onMore: () => void }> = ({ shown, more, onOpen, onMore }) => (
  <div className="space-y-1.5">
    <ul className="space-y-0.5">
      {shown.map((s) => {
        const place = placeLabel(s.event);
        return (
          <li key={s.id}>
            <button type="button" onClick={() => onOpen(s.id)} className="w-full rounded-control px-1.5 py-1 text-left row-hover">
              <span className="block truncate font-medium text-text">{s.title}</span>
              <span className="block truncate font-mono text-xs tabular-nums text-text-muted">
                {dateChip(s)}
                {place ? ` · ${place}` : ''}
              </span>
              <span className="block text-xs text-text-muted">{ATTENDANCE_LABEL[s.attendance]}</span>
            </button>
          </li>
        );
      })}
    </ul>
    {more > 0 && (
      <button type="button" onClick={onMore} className="px-1.5 text-xs font-medium text-accent hover:underline">
        and {more} more
      </button>
    )}
  </div>
);

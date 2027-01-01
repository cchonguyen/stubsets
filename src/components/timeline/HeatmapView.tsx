import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, X } from 'lucide-react';
import { isFestivalCard, yearMonthDensity } from '../../services/agendaRhythm';
import { placeLabel } from '../../services/format';
import {
  DayState,
  heatmapRows,
  heatmapYear,
  MONTH_NAMES,
  TimelineViewProps,
  WEEKDAY_SHORT,
  weekday,
} from '../../services/timeline';
import { formatGroupOf } from '../../shared/formats';
import { EventTitle } from '../EventTitle';
import { BackToTop } from '../ui/BackToTop';
import { FORMAT_GROUP_COLOR, FormatPictograph } from '../ui/ConcertIcons';
import { HintPill } from '../ui/HintPill';
import { Popover, POPOVER_PANEL } from '../ui/Popover';
import { ConfirmMark, Rating } from './parts';

// Heatmap: framed Anton year panels, newest first, a square per day.
// Dual-accent coding matches Agenda, Month, and River: festivals pop in
// --la-second, concerts in --la-accent-fill, upcoming dashed, confirm dotted.

const CELL = 11;
const STEP = 13;
const TOP = 14; // room for month labels

const STATE_CLASS: Record<DayState | 'empty', string> = {
  festival: 'fill-second',
  show: 'fill-accent-fill',
  upcoming: 'fill-transparent stroke-accent',
  confirm: 'fill-transparent stroke-warn',
  empty: 'fill-surface-3',
};

const STROKE: Record<DayState | 'empty', { width: number; dash?: string }> = {
  festival: { width: 0 },
  show: { width: 0 },
  upcoming: { width: 1.5, dash: '2.5 1.5' },
  confirm: { width: 1.5, dash: '1 1.25' },
  empty: { width: 0 },
};

type Hover = { date: string; x: number; y: number } | null;

const STATE_LABEL: Record<DayState, string> = {
  festival: 'Festival',
  show: 'Concert',
  upcoming: 'Upcoming',
  confirm: 'Did you go?',
};

const longDate = (iso: string) =>
  `${WEEKDAY_SHORT[weekday(iso)]} ${Number(iso.slice(8))} ${MONTH_NAMES[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

const YearGrid: React.FC<{
  year: number;
  model: TimelineViewProps['model'];
  selectedDate?: string | null;
  onSelectDate?: (date: string | null) => void;
  onHover?: (date: string | null, cell?: DOMRect) => void;
}> = ({ year, model, selectedDate, onSelectDate, onHover }) => {
  const grid = useMemo(() => heatmapYear(year), [year]);
  const width = grid.weeks * STEP;
  const height = TOP + 7 * STEP;
  const onClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const date = (e.target as Element).getAttribute('data-date');
    if (!date) return;
    onSelectDate?.(model.days[date] && date !== selectedDate ? date : null);
  };
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="block w-full min-w-[540px]"
      role="img"
      aria-label={`Days with events in ${year}`}
      onClick={onClick}
      onMouseMove={(e) => {
        const el = e.target as Element;
        const date = el.getAttribute('data-date');
        onHover?.(date, date ? el.getBoundingClientRect() : undefined);
      }}
      onMouseLeave={() => onHover?.(null)}
    >
      {grid.months.map((m) => (
        <text key={m.month} x={m.week * STEP} y={10} className="fill-text-faint font-mono text-[9px] uppercase">
          {MONTH_NAMES[m.month - 1].slice(0, 3)}
        </text>
      ))}
      {grid.cells.map((c) => {
        const day = model.days[c.date];
        const state = day?.state ?? 'empty';
        const stroke = STROKE[state];
        const ring = c.date === selectedDate ? 'stroke-text' : c.date === model.today ? 'stroke-text-muted' : '';
        return (
          <rect
            key={c.date}
            data-date={c.date}
            x={c.week * STEP}
            y={TOP + c.dow * STEP}
            width={CELL}
            height={CELL}
            rx={1.5}
            strokeWidth={ring ? 1.5 : stroke.width}
            strokeDasharray={!ring ? stroke.dash : undefined}
            className={`${STATE_CLASS[state]} ${ring} ${day ? 'cursor-pointer' : ''}`}
          />
        );
      })}
    </svg>
  );
};

const DayPanel: React.FC<{
  date: string;
  model: TimelineViewProps['model'];
  onOpen: (id: string) => void;
  onClose: () => void;
}> = ({ date, model, onOpen, onClose }) => {
  const day = model.days[date];
  if (!day) return null;
  return (
    <div className="mt-3 space-y-2 border-t border-dashed border-perf pt-2.5">
      <div className="flex items-center justify-between font-mono text-[11px] font-semibold uppercase tracking-wider text-text-muted">
        <span>{longDate(date)}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="inline-flex min-h-9 items-center px-1 text-text-muted hover:text-text"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <ul className="space-y-1.5">
        {day.events.map((s) => {
          const isFest = isFestivalCard(s.event, s.kind);
          const group = formatGroupOf(s.event.editionFormat) ?? (isFest ? 'shows' : 'unset');
          const place = placeLabel(s.event);
          return (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => onOpen(s.id)}
                className={`flex min-h-11 w-full items-center gap-3 rounded-card border border-line-strong border-l-[3px] bg-surface-2 px-3 py-2 text-left row-hover sm:min-h-9 ${
                  s.attendance === 'confirm'
                    ? 'border-l-warn'
                    : isFest
                      ? 'border-l-second'
                      : 'border-l-accent-fill'
                }`}
              >
                <span
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-control bg-surface-1"
                  style={{ color: group === 'unset' ? 'var(--la-text-muted)' : FORMAT_GROUP_COLOR[group] }}
                >
                  <FormatPictograph group={group} size={13} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-display text-sm font-semibold text-text">
                    <EventTitle event={s.event} />
                  </span>
                  <span className="flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
                    {place && (
                      <span className="inline-flex min-w-0 items-center gap-1 truncate">
                        <MapPin className="h-3 w-3 shrink-0 text-text-faint" aria-hidden="true" />
                        <span className="truncate">{place}</span>
                      </span>
                    )}
                    {s.acts > 0 && (
                      <span className="font-mono text-[11px] tabular-nums text-text-faint">
                        {s.acts} {s.acts === 1 ? 'act' : 'acts'}
                      </span>
                    )}
                  </span>
                </span>
                <span className="shrink-0">
                  {s.attendance === 'confirm' ? (
                    <ConfirmMark />
                  ) : s.attendance === 'upcoming' ? (
                    <HintPill tone="info">Upcoming</HintPill>
                  ) : (
                    <Rating rating={s.event.rating} />
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

// On a narrow screen a year scrolls sideways; this year's row starts scrolled
// so today is in view rather than January.
const Scroller: React.FC<{ today?: string; children: React.ReactNode }> = ({ today, children }) => {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || !today || el.scrollWidth <= el.clientWidth) return;
    const cell = heatmapYear(Number(today.slice(0, 4))).cells.find((c) => c.date === today);
    if (!cell) return;
    const x = ((cell.week * STEP) / (heatmapYear(Number(today.slice(0, 4))).weeks * STEP)) * el.scrollWidth;
    el.scrollLeft = Math.max(0, x - el.clientWidth / 2);
  }, [today]);
  return (
    <div ref={box} className="overflow-x-auto">
      {children}
    </div>
  );
};

const YearCard: React.FC<{
  year: number;
  model: TimelineViewProps['model'];
  selectedDate?: string | null;
  onSelectDate?: (date: string | null) => void;
}> = ({ year, model, selectedDate, onSelectDate }) => {
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Hover>(null);
  const fine = typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches;
  const onHover = (date: string | null, cell?: DOMRect) => {
    if (!fine || !date || !cell || !box.current) return setHover(null);
    const at = box.current.getBoundingClientRect();
    setHover((h) => (h?.date === date ? h : { date, x: cell.left - at.left + cell.width / 2, y: cell.top - at.top }));
  };
  const day = hover ? model.days[hover.date] : undefined;
  return (
    <div ref={box} className="relative">
      <Scroller today={year === Number(model.today.slice(0, 4)) ? model.today : undefined}>
        <YearGrid year={year} model={model} selectedDate={selectedDate} onSelectDate={onSelectDate} onHover={onHover} />
      </Scroller>
      {hover && (
        <div
          role="tooltip"
          className={`pointer-events-none absolute z-30 w-64 -translate-x-1/2 -translate-y-full ${POPOVER_PANEL}`}
          style={{ left: Math.max(128, Math.min(hover.x, (box.current?.clientWidth ?? 0) - 128)), top: hover.y - 6 }}
        >
          <p className="flex items-baseline justify-between gap-2 text-xs text-text-muted">
            <span className="font-mono tabular-nums">{longDate(hover.date)}</span>
            <span>{day ? STATE_LABEL[day.state] : hover.date === model.today ? 'Today' : ''}</span>
          </p>
          {day ? (
            <ul className="mt-1.5 space-y-1">
              {day.events.map((s) => (
                <li key={s.id} className="truncate font-semibold">
                  {s.title}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-xs text-text-faint">No events</p>
          )}
        </div>
      )}
    </div>
  );
};

export const HeatmapView: React.FC<TimelineViewProps> = ({ model, range, selectedDate, onSelectDate, onOpen }) => {
  const rows = useMemo(() => heatmapRows(model, range), [model, range]);
  const showDaysByYear = useMemo(() => {
    const counts = new Map<number, number>();
    for (const date of Object.keys(model.days)) {
      const y = Number(date.slice(0, 4));
      counts.set(y, (counts.get(y) ?? 0) + 1);
    }
    return counts;
  }, [model.days]);

  if (!rows.length) return <p className="py-10 text-center text-sm text-text-muted">No dated events match these filters.</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[11px] text-text-muted">
        {(['festival', 'show', 'upcoming', 'confirm'] as DayState[]).map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <svg width={CELL} height={CELL} aria-hidden="true">
              <rect
                x={0.75}
                y={0.75}
                width={CELL - 1.5}
                height={CELL - 1.5}
                rx={1.5}
                strokeWidth={STROKE[s].width}
                strokeDasharray={STROKE[s].dash}
                className={STATE_CLASS[s]}
              />
            </svg>
            {STATE_LABEL[s]}
          </span>
        ))}
      </div>

      {rows.map((row) => {
        if (row.kind === 'gap') {
          const spanYears = row.to - row.from + 1;
          return (
            <div
              key={`gap-${row.to}`}
              className="hatch flex flex-wrap items-center justify-between gap-2 rounded-card border border-line px-3 py-1.5 font-mono text-[11px] text-text-muted"
            >
              <span className="font-semibold uppercase tracking-wider">
                {spanYears} quiet {spanYears === 1 ? 'year' : 'years'}
              </span>
              <span className="text-text-faint">
                {row.from === row.to ? row.from : `${row.from} – ${row.to}`}
              </span>
            </div>
          );
        }

        const density = yearMonthDensity(model, row.year);
        const daysLit = showDaysByYear.get(row.year) ?? 0;

        return (
          <section
            key={row.year}
            className="rounded-card border border-line-strong bg-surface-1 p-3.5 sm:p-4"
          >
            <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-2">
              <div className="flex flex-wrap items-baseline gap-2.5">
                <h2 className="poster-head text-2xl leading-none tracking-tight text-text sm:text-3xl">
                  {row.year}
                </h2>
                <span className="font-mono text-xs tabular-nums text-text-muted">
                  <strong className="text-text">{row.events}</strong> {row.events === 1 ? 'show' : 'shows'}
                  {daysLit > 0 && (
                    <>
                      {' · '}
                      <strong className="text-accent">{daysLit}</strong> {daysLit === 1 ? 'day' : 'days'}
                    </>
                  )}
                  {density.totalFestivals > 0 && (
                    <>
                      {' · '}
                      <strong className="text-second">{density.totalFestivals}</strong>{' '}
                      {density.totalFestivals === 1 ? 'festival' : 'festivals'}
                    </>
                  )}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {density.peakMonth !== null && (
                  <span className="rounded-control bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                    Peak {MONTH_NAMES[density.peakMonth - 1].slice(0, 3)}
                  </span>
                )}
                {row.undayed.length > 0 && (
                  <Popover
                    label={`${row.undayed.length} without a day in ${row.year}`}
                    content={
                      <ul className="space-y-1">
                        {row.undayed.map((p) => (
                          <li key={p.id} className="truncate">
                            {p.title}
                          </li>
                        ))}
                      </ul>
                    }
                  >
                    <span className="font-mono text-[11px] text-text-muted underline decoration-dotted underline-offset-2">
                      +{row.undayed.length} no day
                    </span>
                  </Popover>
                )}
              </div>
            </div>

            <YearCard year={row.year} model={model} selectedDate={selectedDate} onSelectDate={onSelectDate} />
            {selectedDate?.startsWith(String(row.year)) && (
              <DayPanel date={selectedDate} model={model} onOpen={onOpen} onClose={() => onSelectDate?.(null)} />
            )}
          </section>
        );
      })}
      <BackToTop />
    </div>
  );
};

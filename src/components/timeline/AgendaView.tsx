import React, { useEffect, useMemo, useRef, useState } from 'react';
import { kindLabel } from '../../services/format';
import type { LineupFacts, LoggedEvent } from '../../services/lineupApi';
import type { EventKind } from '../../server/events/types';
import { groupEventsForSort, type SortChoice } from '../../services/table';
import { attendanceOf } from '../../server/events/attendance';
import { badgesFor } from '../../services/badges';
import {
  AGENDA_ORDER_KEY,
  type AgendaBlock,
  type AgendaOrder,
  type AgendaRow,
  agendaBlocks,
  agendaCount,
  agendaOrderFrom,
  gapLabel,
  MONTH_NAMES,
  type TimelineViewProps,
} from '../../services/timeline';
import {
  agendaYears,
  gapDurationLabel,
  isFestivalCard,
  yearBlockStats,
  yearMonthDensity,
} from '../../services/agendaRhythm';
import { useMemberPortraits } from '../../services/portraits';
import { isSampleMode } from '../../services/sampleMode';
import { scrollBehavior } from '../../services/motion';
import { BackToTop } from '../ui/BackToTop';
import { Segmented } from '../ui/Segmented';
import { ConcertStripCard, FestivalAnchorCard, RhythmScrubber } from './AgendaCards';
import { NoDateTray } from './parts';

// Agenda: Graphic Rhythm Feed — 12-month interactive VU-meter density scrubber,
// Anton year mastheads, double-height Festival Anchor cards with tilted PostIt
// act counters, sleek Concert Rhythm strips with portraits/format pictographs/
// headliners/weather/companions/badges, and diagonal .hatch quiet-stretch breaks.

const readOrder = (): AgendaOrder => {
  try {
    return agendaOrderFrom(window.localStorage.getItem(AGENDA_ORDER_KEY));
  } catch {
    return 'newest'; // Blocked storage: the default order.
  }
};

const writeOrder = (order: AgendaOrder) => {
  try {
    window.localStorage.setItem(AGENDA_ORDER_KEY, order);
  } catch {
    // Not remembered; the choice still applies to this view.
  }
};

const rowId = (id: string) => `timeline-${id}`;
const yearAnchorId = (year: number) => `agenda-year-${year}`;

interface YearGroup {
  year: number | null;
  items: AgendaBlock[];
  eventCount: number;
}

function groupByYear(blocks: AgendaBlock[]): YearGroup[] {
  const groups: YearGroup[] = [];
  let current: YearGroup | null = null;
  for (const b of blocks) {
    if (b.kind === 'year') {
      current = { year: b.year, items: [], eventCount: 0 };
      groups.push(current);
      continue;
    }
    if (!current) {
      current = { year: b.kind === 'month' ? b.year : null, items: [], eventCount: 0 };
      groups.push(current);
    }
    current.items.push(b);
    if (b.kind === 'month') {
      current.eventCount += b.rows.filter((r) => r.kind !== 'today').length;
    }
  }
  return groups;
}

const kindFromLabel = (label: string): EventKind | undefined =>
  label === 'Festival' ? 'festival' : label === 'Concert' ? 'concert' : undefined;

export interface AgendaViewProps extends TimelineViewProps {
  /** Controlled chronological order (hides Agenda's internal Newest/Oldest toggle). */
  controlledOrder?: AgendaOrder;
  /** Shared Table sort mode. When not 'date', renders Agenda cards grouped by sort key. */
  sort?: SortChoice;
  /** Filtered/sorted rows from TableView for non-date sort modes. */
  sortedRows?: LoggedEvent[];
  /** Full unfiltered member log so earned personal badges (First time, Reunion, Regular, Back-to-back) stay accurate under filters. */
  allEvents?: LoggedEvent[];
  editions?: Record<string, LineupFacts>;
  today?: string;
}

const YearMasthead: React.FC<{ year: number; items: AgendaBlock[] }> = ({ year, items }) => {
  const stats = useMemo(() => yearBlockStats(items), [items]);
  return (
    <div
      id={yearAnchorId(year)}
      role="heading"
      aria-level={2}
      className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b-2 border-line-strong pb-1.5 pt-2"
    >
      <div className="flex flex-wrap items-baseline gap-2.5">
        <span className="poster-head text-3xl leading-none tracking-tight text-text sm:text-4xl">{year}</span>
        <span className="font-mono text-xs tabular-nums text-text-muted">
          <strong className="text-text">{stats.shows}</strong> {stats.shows === 1 ? 'show' : 'shows'}
          {stats.acts > 0 && (
            <>
              {' · '}
              <strong className="text-accent">{stats.acts}</strong> {stats.acts === 1 ? 'act' : 'acts'}
            </>
          )}
          {stats.festivals > 0 && (
            <>
              {' · '}
              <strong className="text-second">{stats.festivals}</strong>{' '}
              {stats.festivals === 1 ? 'festival' : 'festivals'}
            </>
          )}
        </span>
      </div>
      {stats.upcoming > 0 && (
        <span className="rounded-control bg-accent-tint px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-accent">
          {stats.upcoming} upcoming
        </span>
      )}
    </div>
  );
};

export const AgendaView: React.FC<AgendaViewProps> = ({
  model,
  range,
  selectedEventId,
  onOpen,
  controlledOrder,
  sort = 'date',
  sortedRows,
  allEvents,
  editions = {},
  today = new Date().toISOString().slice(0, 10),
}) => {
  const [localOrder, setLocalOrder] = useState<AgendaOrder>(readOrder);
  const order = controlledOrder ?? localOrder;
  const sample = isSampleMode();

  const portraitCount = sortedRows?.length ?? model.spans.length + model.partial.length;
  const portraits = useMemberPortraits(sample ? 0 : portraitCount);

  const badgeSource = useMemo(() => {
    if (allEvents?.length) return allEvents;
    if (sortedRows?.length) return sortedRows;
    return [...model.spans.map((s) => s.event), ...model.partial.map((p) => p.event)];
  }, [allEvents, sortedRows, model.spans, model.partial]);

  const badgeMap = useMemo(() => badgesFor(badgeSource, { today }), [badgeSource, today]);

  const blocks = useMemo(() => agendaBlocks(model, range, true, order), [model, range, order]);
  const years = useMemo(() => agendaYears(blocks), [blocks]);

  const thisYear = Number(today.slice(0, 4));
  const defaultScrubberYear = years.includes(thisYear) ? thisYear : years[0] ?? thisYear;
  const [scrubberYearState, setScrubberYearState] = useState<number>(defaultScrubberYear);
  const activeScrubberYear = years.includes(scrubberYearState) ? scrubberYearState : defaultScrubberYear;

  const [filteredMonth, setFilteredMonth] = useState<{ year: number; month: number } | null>(null);
  const effectiveFilteredMonth =
    filteredMonth && years.includes(filteredMonth.year) ? filteredMonth : null;

  const scrubberDensity = useMemo(
    () => yearMonthDensity(model, activeScrubberYear),
    [model, activeScrubberYear],
  );

  const visibleBlocks = useMemo(() => {
    if (!effectiveFilteredMonth) return blocks;
    return agendaBlocks(
      model,
      { kind: 'month', year: effectiveFilteredMonth.year, month: effectiveFilteredMonth.month },
      true,
      order,
    );
  }, [blocks, effectiveFilteredMonth, model, order]);

  const groups = useMemo(() => groupByYear(visibleBlocks), [visibleBlocks]);
  const count = useMemo(() => agendaCount(visibleBlocks), [visibleBlocks]);
  const hasToday = useMemo(
    () => visibleBlocks.some((b) => b.kind === 'month' && b.rows.some((r) => r.kind === 'today')),
    [visibleBlocks],
  );
  const todayRef = useRef<HTMLDivElement>(null);

  const choose = (next: AgendaOrder) => {
    setLocalOrder(next);
    writeOrder(next);
  };

  const handleSelectYear = (year: number) => {
    setScrubberYearState(year);
    setFilteredMonth(null);
    requestAnimationFrame(() => {
      document.getElementById(yearAnchorId(year))?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    });
  };

  const handleToggleMonth = (year: number, month: number) => {
    setFilteredMonth((prev) => (prev && prev.year === year && prev.month === month ? null : { year, month }));
  };

  // A selected event (from the "to confirm" chip, or River) is scrolled to.
  useEffect(() => {
    if (selectedEventId) {
      document.getElementById(rowId(selectedEventId))?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    }
  }, [selectedEventId]);

  const renderEventCard = (opts: {
    event: LoggedEvent;
    span?: Extract<AgendaRow, { kind: 'span' }>['span'];
    partial?: { year: number; month?: number };
    attendance: 'went' | 'upcoming' | 'confirm';
    eventKind?: EventKind;
    showYearInDate?: boolean;
  }) => {
    const festival = isFestivalCard(opts.event, opts.eventKind);
    const props = {
      event: opts.event,
      span: opts.span,
      partial: opts.partial,
      showYearInDate: opts.showYearInDate,
      attendance: opts.attendance,
      eventKind: opts.eventKind,
      badges: badgeMap.get(opts.event.id),
      portraits,
      sample,
      selected: opts.event.id === selectedEventId,
      onOpen,
    };
    return (
      <div id={rowId(opts.event.id)} key={opts.event.id}>
        {festival ? <FestivalAnchorCard {...props} /> : <ConcertStripCard {...props} />}
      </div>
    );
  };

  // Non-date sort mode (Name, Venue, City, Seen, Rating, Price, Order added)
  if (sort !== 'date' && sortedRows) {
    if (!sortedRows.length) {
      return <p className="py-10 text-center text-sm text-text-muted">No events match these filters.</p>;
    }
    const sortGroups = groupEventsForSort(sortedRows, sort);
    const renderSorted = (event: LoggedEvent) => {
      const att = attendanceOf(event, today);
      const attendance = att === 'missed' ? 'went' : att;
      const eventKind = kindFromLabel(kindLabel(event, editions[event.id]));
      return renderEventCard({ event, attendance, eventKind, showYearInDate: true });
    };

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
          <span className="font-mono tabular-nums">
            {sortedRows.length} {sortedRows.length === 1 ? 'event' : 'events'}
          </span>
        </div>
        {sortGroups ? (
          <div className="space-y-5">
            {sortGroups.map((group) => (
              <section key={`${group.key}-${group.events[0]?.id ?? ''}`} className="space-y-2.5">
                <div className="flex items-baseline justify-between gap-2 border-b-2 border-line-strong pb-1">
                  <h2 className="poster-head text-2xl text-text">{group.label}</h2>
                  <span className="font-mono text-xs tabular-nums text-text-muted">
                    {group.events.length} {group.events.length === 1 ? 'event' : 'events'}
                  </span>
                </div>
                <div className="space-y-2.5">{group.events.map(renderSorted)}</div>
              </section>
            ))}
          </div>
        ) : (
          <div className="space-y-2.5">{sortedRows.map(renderSorted)}</div>
        )}
        <BackToTop />
      </div>
    );
  }

  if (!blocks.length && !model.undated.length) {
    return <p className="py-10 text-center text-sm text-text-muted">No dated events match these filters.</p>;
  }

  return (
    <div className="space-y-4">
      {/* Top Count + Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
        <span className="font-mono tabular-nums">
          {count} {count === 1 ? 'event' : 'events'}
          {effectiveFilteredMonth && (
            <span className="ml-1.5 text-accent">
              in {MONTH_NAMES[effectiveFilteredMonth.month - 1].slice(0, 3)} {effectiveFilteredMonth.year}
            </span>
          )}
        </span>
        <div className="flex items-center gap-2">
          {hasToday && (
            <button
              type="button"
              onClick={() => todayRef.current?.scrollIntoView({ block: 'center', behavior: scrollBehavior() })}
              className="inline-flex min-h-8 items-center rounded-control border border-line-strong bg-surface-1 px-2.5 text-xs font-medium text-text hover:border-accent-tint-line"
            >
              Today
            </button>
          )}
          {!controlledOrder && (
            <Segmented
              label="Order"
              value={order}
              onChange={choose}
              compact
              options={[
                { value: 'newest', label: 'Newest first' },
                { value: 'oldest', label: 'Oldest first' },
              ]}
            />
          )}
        </div>
      </div>

      {/* 12-Month VU-Meter Rhythm Scrubber */}
      {years.length > 0 && (
        <RhythmScrubber
          years={years}
          activeYear={activeScrubberYear}
          density={scrubberDensity}
          filteredMonth={effectiveFilteredMonth}
          onSelectYear={handleSelectYear}
          onToggleMonth={handleToggleMonth}
          onClearMonth={() => setFilteredMonth(null)}
        />
      )}

      <NoDateTray events={model.undated} onOpen={onOpen} />

      {/* Chronological Rhythm Feed */}
      {visibleBlocks.length > 0 && (
        <div className="space-y-6">
          {groups.map((g, gi) => (
            <section key={g.year ?? `group-${gi}`} className="space-y-2.5">
              {g.year !== null && <YearMasthead year={g.year} items={g.items} />}
              <div className="space-y-2.5">
                {g.items.map((block, bi) => {
                  if (block.kind === 'gap') {
                    return (
                      <div
                        key={`gap-${bi}`}
                        className="hatch flex flex-wrap items-center justify-between gap-2 rounded-card border border-line px-3 py-1.5 font-mono text-[11px] text-text-muted"
                      >
                        <span className="font-semibold uppercase tracking-wider">{gapDurationLabel(block)}</span>
                        <span className="text-text-faint">{gapLabel(block)}</span>
                      </div>
                    );
                  }
                  if (block.kind !== 'month') return null;
                  return block.rows.map((row) => {
                    if (row.kind === 'today') {
                      return (
                        <div key="today" ref={todayRef} className="today-line py-1.5">
                          Today
                        </div>
                      );
                    }
                    if (row.kind === 'span') {
                      return renderEventCard({
                        event: row.span.event,
                        span: row.span,
                        attendance: row.span.attendance,
                        eventKind: row.span.kind,
                      });
                    }
                    return renderEventCard({
                      event: row.partial.event,
                      partial: { year: row.partial.year, month: row.partial.month },
                      attendance: row.partial.attendance,
                      eventKind: row.partial.kind,
                    });
                  });
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      <BackToTop />
    </div>
  );
};

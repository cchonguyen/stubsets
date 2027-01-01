import React, { useMemo } from 'react';
import { ChevronLeft, ChevronRight, MapPin } from 'lucide-react';
import { isFestivalCard, yearMonthDensity } from '../../services/agendaRhythm';
import { placeLabel } from '../../services/format';
import { eventTitle } from '../../services/series';
import {
  dateChip,
  MONTH_NAMES,
  MonthSegment,
  monthPage,
  shiftMonth,
  spanInRange,
  TimelineViewProps,
  WEEKDAY_SHORT,
} from '../../services/timeline';
import { formatGroupOf } from '../../shared/formats';
import { EventTitle } from '../EventTitle';
import { FORMAT_GROUP_COLOR, FormatPictograph } from '../ui/ConcertIcons';
import { HintPill } from '../ui/HintPill';
import { ConfirmMark, Rating } from './parts';

// Month: graphic poster calendar page. One-day events sit in their day; a run
// of days is a square-cornered bar across them, with festivals in --la-second
// and concerts in --la-accent-fill (skipped days hatched, upcoming/confirm
// hatched). A 12-month activity strip lets you jump directly to lit months.

const MONTH_LETTERS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'] as const;

type BarVisual = { went: string; skipped: string; text: string };

const BAR_STYLE: Record<'festival' | 'concert' | 'upcoming' | 'confirm', BarVisual> = {
  festival: {
    went: 'bg-second',
    skipped: 'bg-second bg-[repeating-linear-gradient(135deg,transparent_0_3px,var(--la-page)_3px_5px)]',
    text: 'text-on-second',
  },
  concert: {
    went: 'bg-accent-fill',
    skipped: 'bg-accent-fill bg-[repeating-linear-gradient(135deg,transparent_0_3px,var(--la-page)_3px_5px)]',
    text: 'text-on-accent',
  },
  upcoming: {
    went: 'bg-accent-tint hatch',
    skipped: 'bg-accent-tint/50 hatch',
    text: 'text-text',
  },
  confirm: {
    went: 'bg-warn-soft hatch',
    skipped: 'bg-warn-soft/60 hatch',
    text: 'text-text',
  },
};

const Segment: React.FC<{ seg: MonthSegment; onOpen: (id: string) => void }> = ({ seg, onOpen }) => {
  const isFest = isFestivalCard(seg.span.event, seg.span.kind);
  const styleKey =
    seg.span.attendance === 'confirm'
      ? 'confirm'
      : seg.span.attendance === 'upcoming'
        ? 'upcoming'
        : isFest
          ? 'festival'
          : 'concert';
  const style = BAR_STYLE[styleKey];
  const title = eventTitle(seg.span.event);

  return (
    <button
      type="button"
      onClick={() => onOpen(seg.span.id)}
      title={title}
      style={{ gridColumn: `${seg.start + 1} / span ${seg.len}`, gridRow: seg.lane + 2 }}
      className={`relative mx-px flex h-5 min-w-0 items-center overflow-hidden text-left text-[11px] font-semibold leading-5 ${style.text} ${
        seg.before ? 'rounded-l-none' : 'rounded-l-control'
      } ${seg.after ? 'rounded-r-none' : 'rounded-r-control'} hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent`}
    >
      {/* One piece per day, so a festival day you skipped shows hatched. */}
      <span className="absolute inset-0 flex" aria-hidden="true">
        {seg.days.map((d) => (
          <span key={d.date} className={`flex-1 ${d.went ? style.went : style.skipped}`} />
        ))}
      </span>
      <span className="relative flex min-w-0 items-center gap-1 truncate px-1.5">
        {isFest && !seg.before && <FormatPictograph group="shows" size={10} className="shrink-0" />}
        <span className="truncate">
          {seg.span.attendance === 'confirm' && '? '}
          {seg.before ? '… ' : ''}
          {title}
        </span>
      </span>
    </button>
  );
};

export const MonthView: React.FC<TimelineViewProps> = ({ model, range, onRangeChange, onOpen }) => {
  const today = model.today;
  const at = range.kind === 'month' ? range : { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) };
  const page = useMemo(() => monthPage(model, at.year, at.month), [model, at.year, at.month]);
  const go = (next: { year: number; month: number }) => onRangeChange?.({ kind: 'month', ...next });

  const years = useMemo(() => {
    const ys = new Set([
      Number(today.slice(0, 4)),
      at.year,
      ...model.spans.map((s) => Number(s.first.slice(0, 4))),
      ...model.partial.map((p) => p.year),
    ]);
    return [...ys].sort((a, b) => b - a);
  }, [model, today, at.year]);

  const yearDensity = useMemo(() => yearMonthDensity(model, at.year), [model, at.year]);

  const monthSpans = useMemo(
    () => model.spans.filter((s) => spanInRange(s, { kind: 'month', ...at })),
    [model.spans, at],
  );
  const festivalCount = useMemo(
    () => monthSpans.filter((s) => isFestivalCard(s.event, s.kind)).length,
    [monthSpans],
  );
  const actCount = useMemo(() => monthSpans.reduce((n, s) => n + s.acts, 0), [monthSpans]);

  return (
    <div className="space-y-3.5">
      {/* Graphic Poster Month Masthead + Navigation */}
      <div className="flex flex-wrap items-end justify-between gap-3 border-b-2 border-line-strong pb-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => go(shiftMonth(at.year, at.month, -1))}
            aria-label="Previous month"
            className="flex min-h-11 min-w-11 items-center justify-center rounded-control border border-line-strong bg-surface-1 text-text-muted hover:border-accent-tint-line hover:text-text sm:min-h-9 sm:min-w-9"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 px-1">
            <h2 className="poster-head text-3xl leading-none tracking-tight text-text sm:text-4xl">
              {MONTH_NAMES[at.month - 1]} <span className="text-second">{at.year}</span>
            </h2>
            <p className="mt-1 font-mono text-[11px] tabular-nums text-text-muted">
              <strong className="text-text">{monthSpans.length}</strong>{' '}
              {monthSpans.length === 1 ? 'show' : 'shows'}
              {festivalCount > 0 && (
                <>
                  {' · '}
                  <strong className="text-second">{festivalCount}</strong>{' '}
                  {festivalCount === 1 ? 'festival' : 'festivals'}
                </>
              )}
              {actCount > 0 && (
                <>
                  {' · '}
                  <strong className="text-accent">{actCount}</strong> {actCount === 1 ? 'act' : 'acts'}
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => go(shiftMonth(at.year, at.month, 1))}
            aria-label="Next month"
            className="flex min-h-11 min-w-11 items-center justify-center rounded-control border border-line-strong bg-surface-1 text-text-muted hover:border-accent-tint-line hover:text-text sm:min-h-9 sm:min-w-9"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-2 text-sm">
          <select
            value={at.year}
            onChange={(e) => go({ year: Number(e.target.value), month: at.month })}
            aria-label="Year"
            className="min-h-11 rounded-control border border-line-strong bg-surface-1 px-2.5 py-1 font-mono text-xs font-semibold tabular-nums text-text focus:border-accent focus:outline-none sm:min-h-9"
          >
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => go({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) })}
            className="min-h-11 rounded-control border border-line-strong bg-surface-1 px-3 py-1 text-xs font-medium text-text-muted hover:border-accent-tint-line hover:text-text sm:min-h-9"
          >
            Today
          </button>
        </div>
      </div>

      {/* 12-Month Activity Jump Strip (shows which months in this year actually have shows) */}
      <div
        role="group"
        aria-label={`Months in ${at.year}`}
        className="grid grid-cols-12 gap-1 rounded-card border border-line-strong bg-surface-1 p-1.5"
      >
        {yearDensity.months.map((slot) => {
          const active = slot.month === at.month;
          const hasShows = slot.shows > 0;
          const hasFest = slot.festivals > 0;
          return (
            <button
              key={slot.month}
              type="button"
              onClick={() => go({ year: at.year, month: slot.month })}
              aria-current={active ? 'date' : undefined}
              title={`${MONTH_NAMES[slot.month - 1]} ${at.year}: ${slot.shows} ${slot.shows === 1 ? 'show' : 'shows'}`}
              className={`flex min-h-9 flex-col items-center justify-center gap-1 rounded-control px-0.5 py-1 transition-colors motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
                active
                  ? 'bg-accent-fill text-on-accent'
                  : hasShows
                    ? 'bg-surface-2 text-text hover:bg-surface-3'
                    : 'text-text-faint hover:bg-surface-2 hover:text-text-muted'
              }`}
            >
              <span className="font-mono text-[10px] font-bold leading-none">
                {MONTH_LETTERS[slot.month - 1]}
              </span>
              <span className="flex items-center gap-0.5" aria-hidden="true">
                {hasShows ? (
                  Array.from({ length: Math.min(3, slot.shows) }, (_, i) => (
                    <span
                      key={i}
                      className={`h-1 w-1 rounded-full ${
                        active
                          ? 'bg-on-accent'
                          : hasFest && i === 0
                            ? 'bg-second'
                            : 'bg-accent-fill'
                      }`}
                    />
                  ))
                ) : (
                  <span className="h-1 w-1 rounded-full bg-transparent" />
                )}
              </span>
            </button>
          );
        })}
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 font-mono text-[11px] text-text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-control bg-second" aria-hidden="true" />
          Festival
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-control bg-accent-fill" aria-hidden="true" />
          Concert
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="hatch h-2.5 w-2.5 rounded-control bg-accent-tint" aria-hidden="true" />
          Upcoming
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="hatch h-2.5 w-2.5 rounded-control bg-warn-soft" aria-hidden="true" />
          Did you go?
        </span>
      </div>

      {page.undayed.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-card border border-line-strong bg-surface-1 px-3 py-2 text-xs">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            Day unknown:
          </span>
          {page.undayed.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onOpen(p.id)}
              className="rounded-control border border-line-strong bg-surface-2 px-2 py-0.5 font-medium text-text hover:border-accent-tint-line"
            >
              {p.title}
            </button>
          ))}
        </div>
      )}

      {/* Calendar Grid */}
      <div className="overflow-hidden rounded-card border border-line-strong bg-surface-1">
        <div className="grid grid-cols-7 border-b border-line bg-surface-2 text-center font-mono text-[11px] font-semibold uppercase tracking-wider text-text-faint">
          {WEEKDAY_SHORT.map((d, i) => (
            <div key={d} className={`py-1.5 ${i === 0 || i === 6 ? 'text-text-muted' : ''}`}>
              {d}
            </div>
          ))}
        </div>
        {page.weeks.map((week) => (
          <div key={week.days[0].date} className="relative border-b border-line last:border-b-0">
            {/* Day squares behind, events on lanes in front. */}
            <div className="absolute inset-0 grid grid-cols-7" aria-hidden="true">
              {week.days.map((d, idx) => {
                const weekend = idx === 0 || idx === 6;
                return (
                  <div
                    key={d.date}
                    className={`border-r border-line last:border-r-0 ${
                      !d.inMonth ? 'bg-sunken' : weekend ? 'bg-surface-2/40' : ''
                    }`}
                  />
                );
              })}
            </div>
            <div
              className="relative grid min-h-20 grid-cols-7 content-start gap-y-1 pb-2"
              style={{ gridTemplateRows: `auto repeat(${week.lanes}, 1.25rem)` }}
            >
              {week.days.map((d, i) => (
                <div
                  key={d.date}
                  style={{ gridColumn: i + 1, gridRow: 1 }}
                  className="px-1.5 pt-1 text-right font-mono text-xs tabular-nums"
                >
                  <span
                    className={
                      d.date === today
                        ? 'inline-flex h-5 min-w-5 items-center justify-center rounded-control bg-accent-fill px-1 font-bold text-on-accent'
                        : d.inMonth
                          ? 'text-text-muted'
                          : 'text-text-faint'
                    }
                  >
                    {Number(d.date.slice(8))}
                  </span>
                </div>
              ))}
              {week.segments.map((seg) => (
                <Segment key={`${seg.span.id}-${week.days[0].date}`} seg={seg} onOpen={onOpen} />
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Month Bill: full readable list under the grid (especially valuable on narrow phones) */}
      {monthSpans.length > 0 && (
        <section aria-label={`Shows in ${MONTH_NAMES[at.month - 1]} ${at.year}`} className="space-y-2">
          <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            On the bill · {MONTH_NAMES[at.month - 1]}
          </h3>
          <div className="space-y-1.5">
            {monthSpans.map((s) => {
              const isFest = isFestivalCard(s.event, s.kind);
              const group = formatGroupOf(s.event.editionFormat) ?? (isFest ? 'shows' : 'unset');
              const place = placeLabel(s.event);
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onOpen(s.id)}
                  className={`flex w-full items-center gap-3 rounded-card border border-line-strong border-l-[3px] bg-surface-1 px-3 py-2 text-left row-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
                    s.attendance === 'confirm'
                      ? 'border-l-warn'
                      : isFest
                        ? 'border-l-second'
                        : 'border-l-accent-fill'
                  }`}
                >
                  <span
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-control bg-surface-2"
                    style={{ color: group === 'unset' ? 'var(--la-text-muted)' : FORMAT_GROUP_COLOR[group] }}
                  >
                    <FormatPictograph group={group} size={13} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-display text-sm font-semibold text-text">
                      <EventTitle event={s.event} />
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums text-text-muted">
                      <span>{dateChip(s)}</span>
                      {place && (
                        <span className="inline-flex min-w-0 items-center gap-1 truncate font-sans">
                          <MapPin className="h-3 w-3 shrink-0 text-text-faint" aria-hidden="true" />
                          <span className="truncate">{place}</span>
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
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};

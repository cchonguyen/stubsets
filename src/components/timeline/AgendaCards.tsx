import React, { useEffect, useMemo, useState } from 'react';
import { Heart, MapPin, Sparkles, Users } from 'lucide-react';
import type { EventKind, LoggedEvent } from '../../server/events/types';
import type { Badge } from '../../services/badges';
import { formatOf, isGuessedFormat, placeLabel } from '../../services/format';
import { priceLabel } from '../../services/money';
import {
  artistHue,
  artistInitials,
  resolveArtistPortraits,
  type MemberPortraitsResponse,
} from '../../services/portraits';
import { eventTitle } from '../../services/series';
import { actsInOrder, tableDate } from '../../services/table';
import {
  daysBetween,
  MONTH_NAMES,
  type TimelineAttendance,
  type TimelineSpan,
  WEEKDAY_SHORT,
  weekday,
} from '../../services/timeline';
import { SET_LABELS, seenSlots, slotId } from '../../server/events/seen';
import { formatGroupOf, type FormatGroup } from '../../shared/formats';
import {
  agendaBadgeShortLabel,
  agendaHighlightBadges,
  agendaWeatherSummary,
  primaryAgendaArtist,
  type YearMonthDensity,
} from '../../services/agendaRhythm';
import { EventTitle } from '../EventTitle';
import { FestivalLogoMark } from '../FestivalLogoMark';
import { PersonName } from '../PersonName';
import { FORMAT_GROUP_COLOR, FormatPictograph, WeatherUnitGlyph } from '../ui/ConcertIcons';
import { HintPill } from '../ui/HintPill';
import { KindPill, type EventKind as PillKind } from '../ui/KindPill';
import { NameSep } from '../ui/NameList';
import { Stars } from '../ui/Stars';
import { ConfirmMark } from './parts';

const MONTH_LETTERS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'] as const;
const MONTH_ABBR = MONTH_NAMES.map((m) => m.slice(0, 3).toUpperCase());
const MAX_VU_PIPS = 5;

const toPillKind = (kind?: EventKind): PillKind =>
  kind === 'festival' ? 'festival' : kind === 'concert' ? 'show' : 'unknown';

const WEATHER_COLOR: Record<'rain' | 'hot' | 'cold', string> = {
  rain: '#38bdf8',
  hot: 'var(--la-warn)',
  cold: 'var(--la-second)',
};

// ---- 12-Month Interactive VU-Meter Rhythm Scrubber ----

export interface RhythmScrubberProps {
  years: number[];
  activeYear: number;
  density: YearMonthDensity;
  filteredMonth: { year: number; month: number } | null;
  onSelectYear: (year: number) => void;
  onToggleMonth: (year: number, month: number) => void;
  onClearMonth: () => void;
}

export const RhythmScrubber: React.FC<RhythmScrubberProps> = ({
  years,
  activeYear,
  density,
  filteredMonth,
  onSelectYear,
  onToggleMonth,
  onClearMonth,
}) => {
  const isFilteringThisYear = filteredMonth?.year === activeYear;
  const peakLabel =
    density.peakMonth !== null
      ? `Peak: ${MONTH_NAMES[density.peakMonth - 1].slice(0, 3)} (${density.peakCount})`
      : 'No monthly dates';

  return (
    <section
      aria-label={`Monthly rhythm for ${activeYear}`}
      className="rounded-card border border-line-strong bg-surface-1 p-3 sm:p-3.5 space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {years.length > 1 ? (
            <div className="flex items-center gap-1 overflow-x-auto" role="group" aria-label="Jump to year">
              {years.slice(0, 8).map((y) => {
                const active = y === activeYear;
                return (
                  <button
                    key={y}
                    type="button"
                    onClick={() => onSelectYear(y)}
                    aria-pressed={active}
                    className={`min-h-7 shrink-0 rounded-control px-2 font-mono text-[11px] font-semibold tabular-nums transition-colors motion-reduce:transition-none ${
                      active
                        ? 'bg-accent-fill text-on-accent'
                        : 'bg-surface-2 text-text-muted hover:bg-surface-3 hover:text-text'
                    }`}
                  >
                    {y}
                  </button>
                );
              })}
            </div>
          ) : (
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              {activeYear} Rhythm
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-text-muted">
          {filteredMonth ? (
            <button
              type="button"
              onClick={onClearMonth}
              className="inline-flex min-h-7 items-center gap-1.5 rounded-control bg-accent-tint px-2 py-0.5 font-semibold text-accent hover:brightness-110"
            >
              <span>
                {MONTH_NAMES[filteredMonth.month - 1].slice(0, 3)} {filteredMonth.year}
              </span>
              <span aria-hidden="true">×</span>
            </button>
          ) : (
            <span>{peakLabel}</span>
          )}
        </div>
      </div>

      {/* 12-month VU-meter equalizer bars */}
      <div className="grid grid-cols-12 gap-1 sm:gap-1.5" role="group" aria-label={`Filter ${activeYear} by month`}>
        {density.months.map((slot) => {
          const active = isFilteringThisYear && filteredMonth?.month === slot.month;
          const hasShows = slot.shows > 0;
          const pipCount = Math.min(MAX_VU_PIPS, slot.shows);
          const festPips = Math.min(pipCount, slot.festivals);
          const monthName = MONTH_NAMES[slot.month - 1];
          const label = hasShows
            ? `${monthName} ${activeYear}: ${slot.shows} ${slot.shows === 1 ? 'show' : 'shows'}${
                slot.festivals ? `, ${slot.festivals} ${slot.festivals === 1 ? 'festival' : 'festivals'}` : ''
              }`
            : `${monthName} ${activeYear}: no shows`;

          return (
            <button
              key={slot.month}
              type="button"
              disabled={!hasShows}
              onClick={() => onToggleMonth(activeYear, slot.month)}
              title={label}
              aria-label={label}
              aria-pressed={active}
              className={`group flex flex-col items-center justify-end gap-1 rounded-control px-0.5 py-1 transition-colors motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
                hasShows ? 'cursor-pointer hover:bg-surface-2' : 'cursor-default opacity-60'
              } ${active ? 'bg-surface-2' : ''}`}
            >
              <div className="flex h-11 w-full flex-col-reverse justify-start gap-[2px]">
                {!hasShows ? (
                  <span className="block h-[2px] w-full bg-line" aria-hidden="true" />
                ) : (
                  Array.from({ length: pipCount }, (_, idx) => {
                    const isFestPip = idx >= pipCount - festPips;
                    const upcomingOnly = slot.hasUpcoming && slot.shows === 1 && !isFestPip;
                    const pipCls = active
                      ? 'bg-second'
                      : upcomingOnly
                        ? 'hatch bg-accent-tint'
                        : isFestPip
                          ? 'bg-second'
                          : 'bg-accent-fill';
                    return <span key={idx} aria-hidden="true" className={`block h-1.5 w-full sm:h-2 ${pipCls}`} />;
                  })
                )}
              </div>
              <span
                className={`font-mono text-[10px] leading-none font-semibold ${
                  active ? 'text-second' : hasShows ? 'text-text' : 'text-text-faint'
                }`}
              >
                {MONTH_LETTERS[slot.month - 1]}
              </span>
              <span
                aria-hidden="true"
                className={`block h-0.5 w-full ${active ? 'bg-second' : 'bg-transparent'}`}
              />
            </button>
          );
        })}
      </div>
    </section>
  );
};

// ---- Shared Card Sub-Atoms ----

const DaySquares: React.FC<{ all: string[]; went: string[] }> = ({ all, went }) => {
  if (all.length <= 1) return null;
  const shown = all.slice(0, 7);
  return (
    <span
      className="inline-flex items-center gap-1"
      aria-label={`Attended ${went.length} of ${all.length} days`}
      title={`Attended ${went.length} of ${all.length} days`}
    >
      {shown.map((iso) => {
        const attended = went.includes(iso);
        const letter = WEEKDAY_SHORT[weekday(iso)][0];
        return (
          <span
            key={iso}
            aria-hidden="true"
            className={`inline-flex h-4 w-4 items-center justify-center font-mono text-[9px] font-bold leading-none ${
              attended
                ? 'bg-accent-fill text-on-accent'
                : 'border border-dashed border-line-strong text-text-faint'
            }`}
          >
            {letter}
          </span>
        );
      })}
      {all.length > 7 && (
        <span className="font-mono text-[10px] text-text-muted">+{all.length - 7}</span>
      )}
    </span>
  );
};

const AgendaActsLine: React.FC<{ seen: LoggedEvent['seen']; max?: number }> = ({ seen, max = 3 }) => {
  const slots = seenSlots(actsInOrder(seen));
  if (!slots.length) return null;
  const shown = slots.slice(0, max);
  const tag = (set: string) => {
    const lower = set.toLowerCase();
    const isDj = lower === 'dj' || lower === 'dj set';
    const isLive = lower === 'live' || lower === 'live set';
    const label = isDj ? 'DJ' : isLive ? 'Live' : set;
    return (
      <span
        className={`ml-1 rounded-control bg-surface-3 px-1 py-px font-mono text-[10px] ${isDj || isLive ? 'uppercase' : ''} text-text-muted`}
        title={SET_LABELS[set] || set}
      >
        {label}
      </span>
    );
  };

  return (
    <div className="truncate text-xs leading-relaxed text-text-muted" title={seen.map((s) => s.name).join(', ')}>
      {shown.map((slot, i) => {
        const set = new Set(slot.map((s) => s.set)).size === 1 ? slot[0].set : undefined;
        return (
          <React.Fragment key={slotId(slot)}>
            {i > 0 && <NameSep />}
            {slot.some((s) => s.favourite) && (
              <Heart
                className="mr-0.5 inline h-3 w-3 -translate-y-px fill-second text-second"
                aria-label="Favourite set"
              />
            )}
            {slot.map((s, j) => (
              <React.Fragment key={s.key}>
                {j > 0 && <span className="font-mono text-[10px] uppercase text-accent"> b2b </span>}
                {s.role === 'headliner' ? (
                  <span className="font-semibold text-text">{s.name}</span>
                ) : (
                  <span>{s.name}</span>
                )}
                {!set && s.set && tag(s.set)}
              </React.Fragment>
            ))}
            {set && tag(set)}
          </React.Fragment>
        );
      })}
      {slots.length > max && (
        <span className="ml-1 font-mono text-[11px] font-semibold text-accent">+{slots.length - max}</span>
      )}
    </div>
  );
};

const FormatBadgeChip: React.FC<{ event: LoggedEvent; eventKind?: EventKind }> = ({ event, eventKind }) => {
  const label = formatOf(event);
  if (!label) {
    return <KindPill kind={toPillKind(eventKind)} size="sm" />;
  }
  const group: FormatGroup | 'unset' = formatGroupOf(event.editionFormat) ?? 'unset';
  const inferredReason = isGuessedFormat(event.editionFormatReason) ? event.editionFormatReason?.reason : undefined;
  const iconColor = group === 'unset' ? 'var(--la-text-muted)' : FORMAT_GROUP_COLOR[group];

  return (
    <span
      className={`inline-flex h-[22px] shrink-0 items-center gap-1 rounded-control bg-surface-3 px-1.5 font-mono text-[10.5px] font-medium text-text ${
        inferredReason ? 'hatch italic' : ''
      }`}
      title={inferredReason ? `Inferred: ${inferredReason}` : label}
      aria-label={inferredReason ? `${label} (Inferred: ${inferredReason})` : label}
    >
      <span style={{ color: iconColor }} className="inline-flex shrink-0 items-center">
        <FormatPictograph group={group} size={11} />
      </span>
      {inferredReason && <Sparkles className="h-2.5 w-2.5 shrink-0 text-text-muted" aria-hidden="true" />}
      <span className="truncate max-w-[11rem]">{label}</span>
    </span>
  );
};

const WeatherChip: React.FC<{ event: LoggedEvent }> = ({ event }) => {
  const w = useMemo(() => agendaWeatherSummary(event), [event]);
  if (!w) return null;
  const color = w.kind ? WEATHER_COLOR[w.kind] : 'var(--la-text-muted)';
  return (
    <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums" style={{ color }}>
      {w.kind && <WeatherUnitGlyph kind={w.kind} />}
      <span>{w.tempLabel}</span>
    </span>
  );
};

const CompanionsChip: React.FC<{ event: LoggedEvent }> = ({ event }) => {
  if (event.peopleLocked || !event.companions.length) return null;
  const shown = event.companions.slice(0, 2);
  const rest = event.companions.length - shown.length;
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-xs text-text-muted">
      <Users className="h-3 w-3 shrink-0 text-text-faint" aria-hidden="true" />
      <span className="truncate">
        {shown.map((name, i) => (
          <React.Fragment key={`${name}-${i}`}>
            {i > 0 && ', '}
            <PersonName name={name} form="short" />
          </React.Fragment>
        ))}
        {rest > 0 && <span className="font-mono text-[11px] text-text-faint"> +{rest}</span>}
      </span>
    </span>
  );
};

const EarnedBadgePills: React.FC<{ badges?: Badge[] }> = ({ badges }) => {
  const top = useMemo(() => agendaHighlightBadges(badges, 2), [badges]);
  if (!top.length) return null;
  return (
    <>
      {top.map((b) => {
        const highlight = b.id === 'marathon' || b.id === 'back_to_back' || b.id === 'reunion' || b.id === 'sunrise';
        return (
          <span
            key={b.id}
            className={`inline-flex h-[22px] shrink-0 items-center rounded-control px-1.5 font-mono text-[10px] font-semibold ${
              highlight ? 'bg-accent-tint text-accent' : 'bg-surface-3 text-text-muted'
            }`}
          >
            {agendaBadgeShortLabel(b)}
          </span>
        );
      })}
    </>
  );
};

// Square artwork tile: artist portrait (concert) or festival logo (festival) with honest hatched monogram fallback.
const AgendaMediaTile: React.FC<{
  event: LoggedEvent;
  isFestival: boolean;
  portraits: MemberPortraitsResponse;
  sample: boolean;
  size: number;
}> = ({ event, isFestival, portraits, sample, size }) => {
  const titleText = eventTitle(event);
  const primary = useMemo(() => (isFestival ? null : primaryAgendaArtist(event)), [event, isFestival]);
  const resolved = useMemo(() => {
    if (sample || isFestival || !primary) return null;
    return resolveArtistPortraits({ key: primary.key, name: primary.name }, portraits, { size: 96 });
  }, [sample, isFestival, primary, portraits]);

  const photoUrl = resolved?.mode === 'single' ? resolved.items[0]?.url : undefined;
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [photoUrl]);

  const showPhoto = Boolean(photoUrl) && !failed;
  const showLogo = !sample && isFestival && Boolean(event.logoKey);
  const initials = artistInitials(primary?.name ?? titleText);
  const hue = useMemo(() => artistHue((primary?.key ?? titleText).toLowerCase()), [primary?.key, titleText]);

  if (showPhoto) {
    return (
      <span
        aria-hidden="true"
        style={{ width: size, height: size }}
        className="relative block shrink-0 overflow-hidden rounded-card border border-line-strong bg-surface-2"
      >
        <img
          src={photoUrl}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover object-[50%_20%]"
        />
      </span>
    );
  }

  if (showLogo) {
    return (
      <span
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          background: `radial-gradient(circle at 25% 20%, hsl(${hue} 52% 30% / 0.48), transparent 65%), var(--la-surface-2)`,
        }}
        className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-card border border-accent-tint-line p-1.5 text-text"
      >
        <FestivalLogoMark
          logoKey={event.logoKey}
          width={event.logoWidth}
          height={event.logoHeight}
          treatment={event.logoTreatment}
          variant="512"
          alt=""
          decorative
          className="max-h-full max-w-full"
        />
      </span>
    );
  }

  // Honest hatched monogram stamp when no portrait or festival logo exists yet.
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size }}
      className={`hatch relative flex shrink-0 flex-col items-center justify-center overflow-hidden rounded-card border ${
        isFestival
          ? 'border-line-strong bg-accent-tint text-accent'
          : 'border-line-strong bg-surface-2 text-text-muted'
      }`}
    >
      <span className="font-mono text-xs font-bold tracking-wider">{initials}</span>
    </span>
  );
};

// ---- Shared Card Props ----

export interface AgendaCardProps {
  event: LoggedEvent;
  span?: TimelineSpan;
  partial?: { year: number; month?: number };
  showYearInDate?: boolean;
  attendance: TimelineAttendance;
  eventKind?: EventKind;
  badges?: Badge[];
  portraits: MemberPortraitsResponse;
  sample: boolean;
  selected: boolean;
  onOpen: (id: string) => void;
}

function formatFestivalDateRange(
  event: LoggedEvent,
  span?: TimelineSpan,
  partial?: { year: number; month?: number },
): string {
  if (span) {
    const startM = MONTH_ABBR[Number(span.first.slice(5, 7)) - 1];
    const startD = Number(span.first.slice(8));
    const startY = span.first.slice(0, 4);
    if (span.last === span.first) {
      return `${startM} ${startD}, ${startY}`;
    }
    const endM = MONTH_ABBR[Number(span.last.slice(5, 7)) - 1];
    const endD = Number(span.last.slice(8));
    if (span.first.slice(0, 7) === span.last.slice(0, 7)) {
      return `${startM} ${startD}–${endD}, ${startY}`;
    }
    return `${startM} ${startD} – ${endM} ${endD}, ${startY}`;
  }
  if (partial) {
    if (partial.month) return `${MONTH_ABBR[partial.month - 1]} ${partial.year} · Day unknown`;
    return `${partial.year} · Month unknown`;
  }
  const td = tableDate(event);
  if (!td) return 'No date yet';
  return [td.month?.toUpperCase(), td.day, td.year].filter(Boolean).join(' ');
}

function concertDateParts(
  event: LoggedEvent,
  span?: TimelineSpan,
  partial?: { year: number; month?: number },
  showYear?: boolean,
): { top: string; main: string; sub: string } {
  if (span) {
    const m = MONTH_ABBR[Number(span.first.slice(5, 7)) - 1];
    const d = Number(span.first.slice(8));
    const wd = WEEKDAY_SHORT[weekday(span.first)].toUpperCase();
    const endD = span.last !== span.first ? Number(span.last.slice(8)) : null;
    const main = endD && span.first.slice(0, 7) === span.last.slice(0, 7) ? `${d}–${endD}` : String(d);
    return {
      top: showYear ? `${m} ${span.first.slice(2, 4)}` : m,
      main,
      sub: span.last !== span.first ? `${daysBetween(span.first, span.last).length}d` : wd,
    };
  }
  if (partial) {
    return {
      top: partial.month ? MONTH_ABBR[partial.month - 1] : String(partial.year),
      main: '–',
      sub: partial.month ? 'NO DAY' : 'NO MO',
    };
  }
  const td = tableDate(event);
  if (!td) return { top: 'DATE', main: '–', sub: 'NONE' };
  return {
    top: td.month ? `${td.month.toUpperCase()} ${td.year.slice(2)}` : td.year,
    main: td.day ?? '–',
    sub: td.note ? td.note.split(',')[0].toUpperCase() : '',
  };
}

// ---- 1. Festival Anchor Card (Double-Height Graphic Feature Card with PostIt Count) ----

export const FestivalAnchorCard: React.FC<AgendaCardProps> = ({
  event,
  span,
  partial,
  attendance,
  eventKind,
  badges,
  portraits,
  sample,
  selected,
  onOpen,
}) => {
  const place = placeLabel(event);
  const dateRange = formatFestivalDateRange(event, span, partial);
  const hasPrice = event.ticketPrice !== undefined && event.ticketPrice !== null;
  const allDays = span && span.last !== span.first ? daysBetween(span.first, span.last) : [];
  const showWatermark = !sample && Boolean(event.logoKey);

  return (
    <button
      type="button"
      onClick={() => onOpen(event.id)}
      aria-current={selected ? 'true' : undefined}
      style={{
        background:
          'linear-gradient(115deg, var(--la-paper) 0%, var(--la-surface-1) 58%, var(--la-accent-tint) 100%)',
      }}
      className={`group relative block w-full overflow-hidden rounded-card border-2 text-left transition-transform duration-200 hover:-translate-y-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transform-none motion-reduce:transition-none ${
        selected ? 'border-accent' : 'border-accent-tint-line hover:border-accent'
      } ${attendance === 'upcoming' ? 'border-dashed' : ''}`}
    >
      {/* Subtle festival logo watermark on right edge */}
      {showWatermark && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-4 top-1/2 hidden -translate-y-1/2 opacity-[0.14] sm:block"
        >
          <FestivalLogoMark
            logoKey={event.logoKey}
            width={event.logoWidth}
            height={event.logoHeight}
            treatment={event.logoTreatment}
            variant="512"
            alt=""
            decorative
            className="max-h-24 max-w-44 text-text"
          />
        </span>
      )}

      <div className="relative z-10 space-y-3 p-3.5 sm:p-4">
        {/* Top Header Row */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <AgendaMediaTile event={event} isFestival portraits={portraits} sample={sample} size={52} />
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-control bg-accent-fill px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-on-accent">
                  <FormatPictograph group="shows" size={10} />
                  Festival
                </span>
                <span className="font-mono text-xs font-semibold tabular-nums text-accent">{dateRange}</span>
              </div>
              <h3 className="poster-head text-2xl leading-none tracking-wide text-text sm:text-[28px]">
                <EventTitle event={event} />
              </h3>
              {(place || event.weather || (!event.peopleLocked && event.companions.length > 0)) && (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-text-muted">
                  {place && (
                    <span className="inline-flex min-w-0 items-center gap-1 truncate">
                      <MapPin className="h-3 w-3 shrink-0 text-text-faint" aria-hidden="true" />
                      <span className="truncate">{place}</span>
                    </span>
                  )}
                  <WeatherChip event={event} />
                  <CompanionsChip event={event} />
                </div>
              )}
            </div>
          </div>

          {/* Right Status / Tilted Post-It Act Counter */}
          <div className="shrink-0">
            {attendance === 'confirm' ? (
              <ConfirmMark />
            ) : attendance === 'upcoming' ? (
              <HintPill tone="info">Upcoming</HintPill>
            ) : event.seen.length > 0 ? (
              <div
                aria-label={`${event.seen.length} ${event.seen.length === 1 ? 'act' : 'acts'} seen`}
                data-tone="second"
                style={{ ['--r' as string]: '1.5deg' }}
                className="postit px-2.5 py-1.5 text-center"
              >
                <div className="poster-head text-2xl leading-none tabular-nums">{event.seen.length}</div>
                <div className="mt-0.5 font-mono text-[9px] font-bold uppercase tracking-wider">
                  {event.seen.length === 1 ? 'Act' : 'Acts'}
                </div>
              </div>
            ) : null}
          </div>
        </div>

        {/* Rich Chronicle Divider & Metadata Band */}
        <div className="space-y-2 border-t border-dashed border-perf pt-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {allDays.length > 1 && span && <DaySquares all={allDays} went={span.days} />}
              {event.editionFormat && event.editionFormat !== 'festival' && (
                <FormatBadgeChip event={event} eventKind={eventKind} />
              )}
              <EarnedBadgePills badges={badges} />
            </div>

            <div className="flex items-center gap-2.5">
              {event.rating ? <Stars value={event.rating} size="sm" /> : null}
              {hasPrice && (
                <span className="font-mono text-xs tabular-nums text-text-muted">
                  {priceLabel(event.ticketPrice!, event.ticketCurrency)}
                </span>
              )}
            </div>
          </div>

          <AgendaActsLine seen={event.seen} max={5} />
        </div>
      </div>
    </button>
  );
};

// ---- 2. Concert Rhythm Strip (Sleek Graphic Strip with Rich Chronicle Context) ----

const STRIP_EDGE: Record<string, string> = {
  confirm: 'border-l-warn',
  upcoming: 'border-l-accent-fill',
  nightlife: 'border-l-second',
  outdoor: 'border-l-good',
  shows: 'border-l-accent-fill',
  special: 'border-l-warn',
  none: 'border-l-line-strong',
};

export const ConcertStripCard: React.FC<AgendaCardProps> = ({
  event,
  span,
  partial,
  showYearInDate = false,
  attendance,
  eventKind,
  badges,
  portraits,
  sample,
  selected,
  onOpen,
}) => {
  const place = placeLabel(event);
  const parts = concertDateParts(event, span, partial, showYearInDate);
  const hasPrice = event.ticketPrice !== undefined && event.ticketPrice !== null;
  const group = formatGroupOf(event.editionFormat);
  const edgeKey =
    attendance === 'confirm'
      ? 'confirm'
      : attendance === 'upcoming'
        ? 'upcoming'
        : group ?? (eventKind === 'concert' ? 'shows' : 'none');
  const allDays = span && span.last !== span.first ? daysBetween(span.first, span.last) : [];

  return (
    <button
      type="button"
      onClick={() => onOpen(event.id)}
      aria-current={selected ? 'true' : undefined}
      className={`group flex w-full flex-col rounded-card border border-l-[3px] text-left transition-colors duration-150 row-hover hover:border-l-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transition-none sm:flex-row sm:items-stretch ${
        STRIP_EDGE[edgeKey]
      } ${selected ? 'border-accent bg-surface-2' : 'border-line-strong bg-surface-1'} ${
        attendance === 'upcoming' ? 'border-dashed' : ''
      }`}
    >
      {/* Left Date Column + Portrait + Story */}
      <div className="flex min-w-0 flex-1 items-stretch">
        {/* Bold Date Block */}
        <div className="flex w-14 shrink-0 flex-col items-center justify-center border-r border-line bg-surface-2 px-1.5 py-2.5 text-center sm:w-[68px]">
          <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-text-muted">
            {parts.top}
          </span>
          <span className="poster-head my-0.5 text-2xl leading-none tabular-nums text-text">
            {parts.main}
          </span>
          {parts.sub && (
            <span className="font-mono text-[9.5px] uppercase tracking-wider text-text-faint">
              {parts.sub}
            </span>
          )}
        </div>

        {/* Media + Rich Chronicle Stack */}
        <div className="flex min-w-0 flex-1 items-start gap-2.5 px-3 py-2.5 sm:gap-3">
          <AgendaMediaTile event={event} isFestival={false} portraits={portraits} sample={sample} size={42} />

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <FormatBadgeChip event={event} eventKind={eventKind} />
              {allDays.length > 1 && span && <DaySquares all={allDays} went={span.days} />}
              <EarnedBadgePills badges={badges} />
            </div>

            <div className="truncate font-display text-[15px] font-semibold leading-snug text-text sm:text-base">
              <EventTitle event={event} />
            </div>

            {(place || event.weather || (!event.peopleLocked && event.companions.length > 0)) && (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-text-muted">
                {place && (
                  <span className="inline-flex min-w-0 items-center gap-1 truncate">
                    <MapPin className="h-3 w-3 shrink-0 text-text-faint" aria-hidden="true" />
                    <span className="truncate">{place}</span>
                  </span>
                )}
                <WeatherChip event={event} />
                <CompanionsChip event={event} />
              </div>
            )}

            <AgendaActsLine seen={event.seen} max={3} />
          </div>
        </div>
      </div>

      {/* Right Perforated Stub End (stacks neatly as footer on phones) */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-dashed border-perf px-3 py-2 sm:w-[116px] sm:flex-col sm:items-end sm:justify-between sm:border-l sm:border-t-0 sm:py-2.5 sm:text-right">
        {attendance === 'confirm' ? (
          <ConfirmMark />
        ) : attendance === 'upcoming' ? (
          <>
            <HintPill tone="info">Upcoming</HintPill>
            {hasPrice && (
              <span className="font-mono text-xs tabular-nums text-text-muted">
                {priceLabel(event.ticketPrice!, event.ticketCurrency)}
              </span>
            )}
          </>
        ) : (
          <>
            <div className="flex items-center gap-2 sm:flex-col sm:items-end sm:gap-1">
              {event.rating ? <Stars value={event.rating} size="sm" /> : null}
              {event.seen.length > 0 && (
                <span className="font-mono text-[11px] font-semibold tabular-nums text-text-muted">
                  <span className="text-text">{event.seen.length}</span>{' '}
                  {event.seen.length === 1 ? 'act' : 'acts'}
                </span>
              )}
            </div>
            {hasPrice && (
              <span className="font-mono text-[11px] tabular-nums text-text-faint">
                {priceLabel(event.ticketPrice!, event.ticketCurrency)}
              </span>
            )}
          </>
        )}
      </div>
    </button>
  );
};

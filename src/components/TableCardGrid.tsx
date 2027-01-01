import React, { useEffect, useMemo, useState } from 'react';
import { Heart, MapPin } from 'lucide-react';
import type { LineupFacts, LineupSummary, LoggedEvent } from '../services/lineupApi';
import { kindLabel } from '../services/format';
import {
  actsInOrder,
  cityOf,
  groupEventsByCreatedYearMonth,
  groupEventsByYearMonth,
  groupEventsForSort,
  tableDate,
  type SortChoice,
  type YearEventGroup,
} from '../services/table';
import { eventTitle } from '../services/series';
import { attendanceOf } from '../server/events/attendance';
import { SET_LABELS, seenSlots, slotId } from '../server/events/seen';
import { isSampleMode } from '../services/sampleMode';
import {
  artistHue,
  artistInitials,
  resolveArtistPortraits,
  useMemberPortraits,
  type MemberPortraitsResponse,
} from '../services/portraits';
import { EventTitle } from './EventTitle';
import { FestivalLogoMark } from './FestivalLogoMark';
import { NameSep } from './ui/NameList';

export interface TableCardGridProps {
  rows: LoggedEvent[];
  lineups: Record<string, LineupSummary>;
  editions: Record<string, LineupFacts>;
  sort: SortChoice;
  grouped: boolean;
  minimal: boolean;
  todayLine: number;
  today: string;
  mobileCols: 1 | 2;
  desktopCols: 4 | 8;
  onOpen: (id: string) => void;
}

const TodayDivider: React.FC = () => <div className="today-line px-4 py-1.5">Today</div>;

function compactDateLabel(e: LoggedEvent): string {
  const d = tableDate(e);
  if (!d) return 'No date';
  if (d.day && d.month) {
    if (e.endDate && e.startDate && e.endDate > e.startDate) {
      const end = new Date(`${e.endDate}T12:00:00Z`);
      const start = new Date(`${e.startDate}T12:00:00Z`);
      if (end.getUTCMonth() === start.getUTCMonth() && end.getUTCFullYear() === start.getUTCFullYear()) {
        return `${d.month.toUpperCase()} ${d.day}–${end.getUTCDate()}`;
      }
    }
    return `${d.month.toUpperCase()} ${d.day}`;
  }
  if (d.month) return d.month.toUpperCase();
  return d.year;
}

function primaryArtistOf(e: LoggedEvent): { key: string; name: string } | null {
  const ordered = actsInOrder(e.seen);
  const headliner = ordered.find((s) => s.role === 'headliner');
  if (headliner) return { key: headliner.key, name: headliner.name };
  if (e.editionArtistKeys?.length === 1) {
    const key = e.editionArtistKeys[0];
    const match = e.seen.find((s) => s.key === key);
    return { key, name: match?.name ?? key };
  }
  if (e.seriesKind === 'concert' && !e.seriesBrand && e.seriesArtistKeys?.length === 1) {
    const key = e.seriesArtistKeys[0];
    const match = e.seen.find((s) => s.key === key);
    return { key, name: match?.name ?? key };
  }
  if (e.seen.length === 1) return { key: e.seen[0].key, name: e.seen[0].name };
  return null;
}

const CardActs: React.FC<{ seen: LoggedEvent['seen'] }> = ({ seen }) => {
  const slots = seenSlots(actsInOrder(seen));
  const shown = slots.slice(0, 3);
  if (shown.length === 0) return null;
  return (
    <div
      className="truncate text-xs text-white/80"
      title={seen.map((s) => s.name).join(', ')}
    >
      {shown.map((slot, i) => (
        <React.Fragment key={slotId(slot)}>
          {i > 0 && <NameSep />}
          {slot.some((s) => s.favourite) && (
            <Heart
              className="mr-0.5 inline h-3 w-3 -translate-y-px fill-rose-400 text-rose-400"
              aria-hidden="true"
            />
          )}
          {slot.map((s, j) => (
            <React.Fragment key={s.key}>
              {j > 0 && (
                <span className="font-mono text-[10px] uppercase text-white/75"> b2b </span>
              )}
              {s.role === 'headliner' ? (
                <span className="font-semibold text-white" title="Headliner">
                  {s.name}
                </span>
              ) : (
                <span title={s.set ? SET_LABELS[s.set] || s.set : undefined}>{s.name}</span>
              )}
            </React.Fragment>
          ))}
        </React.Fragment>
      ))}
      {slots.length > 3 && (
        <span className="font-mono text-xs text-white/75"> +{slots.length - 3}</span>
      )}
    </div>
  );
};

interface EventTileProps {
  event: LoggedEvent;
  facts?: LineupFacts;
  portraits: MemberPortraitsResponse;
  today: string;
  denseDesktop: boolean;
  minimal: boolean;
  sample: boolean;
  onOpen: (id: string) => void;
}

const EventTile: React.FC<EventTileProps> = ({
  event: e,
  facts,
  portraits,
  today,
  denseDesktop,
  minimal,
  sample,
  onOpen,
}) => {
  const kind = kindLabel(e, facts);
  const isFestival =
    kind === 'Festival' ||
    e.editionFormat === 'festival' ||
    e.editionFormat === 'camping_festival';
  const state = attendanceOf(e, today);
  const isUpcoming = state === 'upcoming';
  const titleText = eventTitle(e);
  const hue = useMemo(() => artistHue(titleText.toLowerCase()), [titleText]);

  const primary = useMemo(() => (isFestival ? null : primaryArtistOf(e)), [e, isFestival]);
  const resolved = useMemo(() => {
    if (sample || isFestival || !primary) return null;
    return resolveArtistPortraits({ key: primary.key, name: primary.name }, portraits, {
      size: 256,
    });
  }, [sample, isFestival, primary, portraits]);

  // Big only when sharp: 4-col desktop uses urlLg only; 8-col compact tiles allow 256px url.
  const photoUrl = useMemo(() => {
    if (!resolved || resolved.mode !== 'single') return undefined;
    const item = resolved.items[0];
    if (!item) return undefined;
    return denseDesktop ? item.urlLg ?? item.url : item.urlLg;
  }, [resolved, denseDesktop]);

  const [photoFailed, setPhotoFailed] = useState(false);
  useEffect(() => setPhotoFailed(false), [photoUrl]);

  const showPhoto = Boolean(photoUrl) && !photoFailed;
  const showLogo = !sample && isFestival && Boolean(e.logoKey);
  const initials = artistInitials(primary?.name ?? titleText);
  const city = cityOf(e);
  const place =
    e.venue || city
      ? [e.venue ?? 'Venue not known', city].filter(Boolean).join(' · ')
      : '';
  const padCls = denseDesktop ? 'p-2.5 lg:p-2' : 'p-2.5 sm:p-3';

  return (
    <button
      type="button"
      data-event-id={e.id}
      onClick={() => onOpen(e.id)}
      className={`group relative block aspect-square w-full overflow-hidden rounded-card border border-line-strong bg-[#0a0a0d] text-left transition-colors hover:border-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transition-none ${
        isFestival ? 'border-t-2 border-t-accent' : ''
      }`}
    >
      {/* Background photographic artwork / festival logo / honest monogram wash */}
      {showPhoto ? (
        <img
          src={photoUrl}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          onError={() => setPhotoFailed(true)}
          className="absolute inset-0 h-full w-full object-cover object-[50%_25%] transition-transform duration-200 group-hover:scale-105 motion-reduce:transform-none motion-reduce:transition-none"
        />
      ) : showLogo ? (
        <div
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center px-3 transition-transform duration-200 group-hover:scale-105 motion-reduce:transform-none motion-reduce:transition-none"
          style={{
            background: `radial-gradient(circle at 25% 20%, hsl(${hue} 55% 32% / 0.65), transparent 62%), radial-gradient(circle at 80% 80%, hsl(${(hue + 48) % 360} 50% 24% / 0.6), transparent 60%), #0a0a0d`,
          }}
        >
          <FestivalLogoMark
            logoKey={e.logoKey}
            width={e.logoWidth}
            height={e.logoHeight}
            treatment={e.logoTreatment}
            variant="512"
            alt=""
            decorative
            className="h-auto max-h-[54%] w-auto max-w-[78%] text-white drop-shadow"
          />
        </div>
      ) : (
        <div
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center transition-transform duration-200 group-hover:scale-105 motion-reduce:transform-none motion-reduce:transition-none"
          style={{
            background: `linear-gradient(140deg, hsl(${hue} 34% 18%), #0a0a0d 82%)`,
          }}
        >
          <div className="flex flex-col items-center gap-1.5">
            <span className="flex h-11 w-11 items-center justify-center border border-white/25 bg-black/30 font-mono text-sm font-semibold tracking-wider text-white/90">
              {initials}
            </span>
            <span
              className={`font-mono text-[11px] text-white/70 ${
                denseDesktop ? 'lg:hidden' : ''
              }`}
            >
              {isFestival ? 'No logo yet' : 'No photo yet'}
            </span>
          </div>
        </div>
      )}

      {/* Top & bottom gradient scrims for crisp legibility on every tile */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[48%] bg-gradient-to-b from-black/85 via-black/45 to-transparent"
      />
      {!minimal && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[46%] bg-gradient-to-t from-black/92 via-black/58 to-transparent"
        />
      )}

      {/* Header inside card */}
      <div
        className={`absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-1.5 ${padCls}`}
      >
        <h3
          className={`line-clamp-2 min-w-0 font-semibold leading-snug text-white drop-shadow-sm ${
            denseDesktop ? 'text-xs' : 'text-xs sm:text-sm'
          }`}
        >
          <EventTitle event={e} />
        </h3>
        {!minimal && (
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span className="whitespace-nowrap font-mono text-[11px] leading-none tabular-nums text-white/85">
              {compactDateLabel(e)}
            </span>
            {isUpcoming ? (
              <span className="rounded-full bg-accent-fill px-1.5 py-0.5 text-[10px] font-semibold leading-none text-on-accent">
                Soon
              </span>
            ) : isFestival ? (
              <span
                className={`rounded-full bg-white/20 px-1.5 py-0.5 text-[10px] font-medium leading-none text-white ${
                  denseDesktop ? 'lg:hidden' : ''
                }`}
              >
                Fest
              </span>
            ) : null}
          </div>
        )}
      </div>

      {/* Smaller footer metadata inside card: location/venue + list of artists */}
      {!minimal && (
        <div className={`absolute inset-x-0 bottom-0 z-10 space-y-0.5 ${padCls}`}>
          {place && (
            <div className="flex min-w-0 items-center gap-1 text-xs text-white/85" title={place}>
              <MapPin className="h-3.5 w-3.5 shrink-0 opacity-85" aria-hidden="true" />
              <span className={`truncate ${!e.venue ? 'italic' : ''}`}>{place}</span>
            </div>
          )}
          <CardActs seen={e.seen} />
        </div>
      )}
    </button>
  );
};

export const TableCardGrid: React.FC<TableCardGridProps> = ({
  rows,
  editions,
  sort,
  grouped,
  minimal,
  todayLine,
  today,
  mobileCols,
  desktopCols,
  onOpen,
}) => {
  const sample = isSampleMode();
  const portraits = useMemberPortraits(sample ? 0 : rows.length);
  const denseDesktop = desktopCols === 8;

  const gridClass = [
    'grid',
    mobileCols === 1 ? 'grid-cols-1 gap-2.5' : 'grid-cols-2 gap-2',
    'sm:grid-cols-3 sm:gap-2.5 md:grid-cols-4',
    denseDesktop ? 'lg:grid-cols-8 lg:gap-1.5' : 'lg:grid-cols-4 lg:gap-2.5',
  ].join(' ');

  const renderTileList = (events: LoggedEvent[]) => (
    <div className={gridClass}>
      {events.map((e) => (
        <EventTile
          key={e.id}
          event={e}
          facts={editions[e.id]}
          portraits={portraits}
          today={today}
          denseDesktop={denseDesktop}
          minimal={minimal}
          sample={sample}
          onOpen={onOpen}
        />
      ))}
    </div>
  );

  const renderGroups = (groups: YearEventGroup[]) =>
    groups.map((yGroup) => (
      <section key={yGroup.key} className="space-y-4">
        <div className="flex items-baseline justify-between gap-2 border-b border-line pb-1.5">
          <h2 className="font-mono text-xl font-bold tracking-tight tabular-nums text-text sm:text-2xl">
            {yGroup.label}
          </h2>
          <span className="font-mono text-xs tabular-nums text-text-muted">
            {yGroup.count} {yGroup.count === 1 ? 'event' : 'events'}
          </span>
        </div>
        <div className="space-y-5">
          {yGroup.months.map((mGroup) => (
            <div key={mGroup.key} className="space-y-2">
              <h3 className="text-sm font-semibold tracking-tight text-text">
                {mGroup.label}
                <span className="ml-1.5 font-mono text-xs font-normal tabular-nums text-text-muted">
                  {mGroup.events.length}
                </span>
              </h3>
              {renderTileList(mGroup.events)}
            </div>
          ))}
        </div>
      </section>
    ));

  if (!grouped || sort === 'seen') {
    return renderTileList(rows);
  }

  if (sort === 'none') {
    return <div className="space-y-7">{renderGroups(groupEventsByCreatedYearMonth(rows))}</div>;
  }

  if (sort !== 'date') {
    const sortGroups = groupEventsForSort(rows, sort) ?? [];
    return (
      <div className="space-y-7">
        {sortGroups.map((group) => (
          <section key={`${group.key}-${group.events[0]?.id ?? ''}`} className="space-y-3">
            <div className="flex items-baseline justify-between gap-2 border-b border-line pb-1.5">
              <h2 className="text-lg font-bold tracking-tight text-text sm:text-xl">
                {group.label}
              </h2>
              <span className="font-mono text-xs tabular-nums text-text-muted">
                {group.events.length} {group.events.length === 1 ? 'event' : 'events'}
              </span>
            </div>
            {renderTileList(group.events)}
          </section>
        ))}
      </div>
    );
  }

  if (todayLine > 0 && todayLine < rows.length) {
    const before = groupEventsByYearMonth(rows.slice(0, todayLine));
    const after = groupEventsByYearMonth(rows.slice(todayLine));
    return (
      <div className="space-y-7">
        {renderGroups(before)}
        <TodayDivider />
        {renderGroups(after)}
      </div>
    );
  }

  const allGroups = groupEventsByYearMonth(rows);
  return (
    <div className="space-y-7">
      {todayLine === 0 && <TodayDivider />}
      {renderGroups(allGroups)}
      {todayLine === rows.length && todayLine > 0 && <TodayDivider />}
    </div>
  );
};

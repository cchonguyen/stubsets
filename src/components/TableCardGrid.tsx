import React, { useEffect, useId, useMemo, useState } from 'react';
import type { LineupFacts, LineupSummary, LoggedEvent } from '../services/lineupApi';
import { kindLabel } from '../services/format';
import {
  actsInOrder,
  groupEventsByCreatedYearMonth,
  groupEventsByYearMonth,
  groupEventsForSort,
  type SortChoice,
  type YearEventGroup,
} from '../services/table';
import { eventTitle } from '../services/series';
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

export interface TableCardGridProps {
  rows: LoggedEvent[];
  lineups: Record<string, LineupSummary>;
  editions: Record<string, LineupFacts>;
  sort: SortChoice;
  grouped: boolean;
  todayLine: number;
  today: string;
  mobileCols: 1 | 2;
  desktopCols: 4 | 8;
  onOpen: (id: string) => void;
}

const TodayDivider: React.FC = () => <div className="today-line px-4 py-1.5">Today</div>;

const LED_GRID_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(rgb(255 255 255 / 0.055) 1px, transparent 1px), linear-gradient(90deg, rgb(255 255 255 / 0.055) 1px, transparent 1px)',
  backgroundSize: '8px 8px',
};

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

// Shortens generic trailing festival suffixes for the glowing mainstage wordmark
// while keeping the full title at the bottom of the tile.
function festivalWordmark(raw: string): string {
  const trimmed = raw.trim();
  const stripped = trimmed
    .replace(/\s+(?:music\s*(?:&|and)\s*arts\s+)?festival\b/gi, '')
    .replace(/\s+music\s+fest\b/gi, '')
    .replace(/\s+fest\b/gi, '')
    .trim();
  return stripped.length >= 2 ? stripped : trimmed;
}

// Option C: volumetric stage spotlights, laser cones, bokeh haze & subtle LED grid.
const StageLightsBackdrop: React.FC<{ hue: number; seed: string }> = ({ hue }) => {
  const uid = useId().replace(/:/g, '');
  const hue2 = (hue + 52) % 360;
  const c1 = `hsl(${hue} 82% 52%)`;
  const c2 = `hsl(${hue2} 88% 60%)`;
  const bg = `hsl(${hue} 42% 8%)`;

  return (
    <div aria-hidden="true" className="absolute inset-0 overflow-hidden" style={{ backgroundColor: bg }}>
      <svg viewBox="0 0 300 300" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full">
        <defs>
          <radialGradient id={`${uid}-s1`} cx="0.2" cy="0.14" r="0.78">
            <stop offset="0%" stopColor={c1} stopOpacity="0.88" />
            <stop offset="100%" stopColor={bg} stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`${uid}-s2`} cx="0.82" cy="0.2" r="0.72">
            <stop offset="0%" stopColor={c2} stopOpacity="0.8" />
            <stop offset="100%" stopColor={bg} stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="300" height="300" fill={bg} />
        <rect width="300" height="300" fill={`url(#${uid}-s1)`} />
        <rect width="300" height="300" fill={`url(#${uid}-s2)`} />
        <polygon points="36,0 74,0 192,300 92,300" fill={c1} opacity="0.28" />
        <polygon points="224,0 262,0 206,300 108,300" fill={c2} opacity="0.24" />
        <polygon points="136,0 164,0 272,300 28,300" fill="#ffffff" opacity="0.08" />
        <circle cx="82" cy="108" r="24" fill={c2} opacity="0.22" />
        <circle cx="222" cy="126" r="18" fill={c1} opacity="0.25" />
      </svg>
      <div className="absolute inset-0" style={LED_GRID_STYLE} />
    </div>
  );
};

interface EventTileProps {
  event: LoggedEvent;
  facts?: LineupFacts;
  portraits: MemberPortraitsResponse;
  denseDesktop: boolean;
  sample: boolean;
  onOpen: (id: string) => void;
}

const EventTile: React.FC<EventTileProps> = ({
  event: e,
  facts,
  portraits,
  denseDesktop,
  sample,
  onOpen,
}) => {
  const kind = kindLabel(e, facts);
  const isFestival =
    kind === 'Festival' ||
    e.editionFormat === 'festival' ||
    e.editionFormat === 'camping_festival';
  const titleText = eventTitle(e);
  const hue = useMemo(() => artistHue(titleText.toLowerCase()), [titleText]);
  const hue2 = (hue + 52) % 360;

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
  const wordmark = useMemo(() => festivalWordmark(titleText), [titleText]);
  const padCls = denseDesktop ? 'p-2' : 'p-3 sm:p-3.5';

  return (
    <button
      type="button"
      data-event-id={e.id}
      onClick={() => onOpen(e.id)}
      className="group relative block aspect-square w-full overflow-hidden rounded-none bg-[#09090d] text-left focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
    >
      {/* Background photographic artwork / Stage Lights & LED festival / nocturnal wash */}
      {showPhoto ? (
        <img
          src={photoUrl}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          onError={() => setPhotoFailed(true)}
          className="absolute inset-0 h-full w-full object-cover object-[50%_20%] transition-transform duration-300 group-hover:scale-[1.045] motion-reduce:transform-none motion-reduce:transition-none"
        />
      ) : isFestival ? (
        <div
          aria-hidden="true"
          className="absolute inset-0 transition-transform duration-300 group-hover:scale-[1.045] motion-reduce:transform-none motion-reduce:transition-none"
        >
          <StageLightsBackdrop hue={hue} seed={e.id} />
          <div className="absolute inset-0 flex items-center justify-center px-3 pb-8">
            {showLogo ? (
              <FestivalLogoMark
                logoKey={e.logoKey}
                width={e.logoWidth}
                height={e.logoHeight}
                treatment={e.logoTreatment}
                variant="512"
                alt=""
                decorative
                className="h-auto max-h-[50%] w-auto max-w-[76%] text-white drop-shadow-[0_6px_18px_rgba(0,0,0,0.88)]"
              />
            ) : (
              <span
                className={`poster-head line-clamp-2 break-words text-center text-white ${
                  denseDesktop ? 'text-base sm:text-lg' : 'text-2xl sm:text-3xl'
                }`}
                style={{
                  textShadow: `0 0 20px hsl(${hue2} 88% 62% / 0.72), 0 0 40px hsl(${hue} 82% 52% / 0.52)`,
                }}
              >
                {wordmark}
              </span>
            )}
          </div>
        </div>
      ) : (
        <div
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center pb-6 transition-transform duration-300 group-hover:scale-[1.045] motion-reduce:transform-none motion-reduce:transition-none"
          style={{
            background: `radial-gradient(circle at 50% 35%, hsl(${hue} 44% 22%), #09090d 78%)`,
          }}
        >
          <span
            className={`font-display font-medium tracking-tight text-white/35 ${
              denseDesktop ? 'text-xl' : 'text-3xl sm:text-4xl'
            }`}
          >
            {initials}
          </span>
        </div>
      )}

      {/* Short bottom gradient scrim — upper ~56%+ of every artist face stays unobstructed */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[44%] bg-gradient-to-t from-black/92 via-black/48 to-transparent"
      />

      {/* Bottom-anchored Title Only header inside the card */}
      <div
        className={`absolute inset-x-0 bottom-0 z-10 transition-transform duration-200 group-hover:-translate-y-0.5 motion-reduce:transform-none motion-reduce:transition-none ${padCls}`}
      >
        <h3
          className={`line-clamp-2 font-display font-medium leading-[1.12] tracking-[-0.015em] text-white drop-shadow-[0_1px_6px_rgba(0,0,0,0.9)] ${
            denseDesktop ? 'text-xs' : 'text-sm sm:text-base md:text-[17px]'
          }`}
        >
          <EventTitle event={e} />
        </h3>
      </div>
    </button>
  );
};

export const TableCardGrid: React.FC<TableCardGridProps> = ({
  rows,
  editions,
  sort,
  grouped,
  todayLine,
  mobileCols,
  desktopCols,
  onOpen,
}) => {
  const sample = isSampleMode();
  const portraits = useMemberPortraits(sample ? 0 : rows.length);
  const denseDesktop = desktopCols === 8;

  // Crisp 1px seam between flush edge-to-edge tiles.
  const gridClass = [
    'grid gap-px overflow-hidden rounded-card bg-line',
    mobileCols === 1 ? 'grid-cols-1' : 'grid-cols-2',
    'sm:grid-cols-3 md:grid-cols-4',
    denseDesktop ? 'lg:grid-cols-8' : 'lg:grid-cols-4',
  ].join(' ');

  const renderTileList = (events: LoggedEvent[]) => (
    <div className={gridClass}>
      {events.map((e) => (
        <EventTile
          key={e.id}
          event={e}
          facts={editions[e.id]}
          portraits={portraits}
          denseDesktop={denseDesktop}
          sample={sample}
          onOpen={onOpen}
        />
      ))}
    </div>
  );

  const renderGroups = (groups: YearEventGroup[]) =>
    groups.map((yGroup) => (
      <section key={yGroup.key} className="space-y-4">
        <div className="flex items-baseline justify-between gap-2 border-b border-line-strong pb-1.5">
          <h2 className="poster-head text-3xl tracking-wide text-text sm:text-4xl">
            {yGroup.label}
          </h2>
          <span className="font-mono text-xs uppercase tracking-widest tabular-nums text-text-muted">
            {yGroup.count} {yGroup.count === 1 ? 'event' : 'events'}
          </span>
        </div>
        <div className="space-y-5">
          {yGroup.months.map((mGroup) => (
            <div key={mGroup.key} className="space-y-2">
              <h3 className="font-display text-lg font-medium italic tracking-tight text-text sm:text-xl">
                {mGroup.label}
                <span className="ml-2 font-mono text-xs not-italic tabular-nums text-accent">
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
    return <div className="space-y-8">{renderGroups(groupEventsByCreatedYearMonth(rows))}</div>;
  }

  if (sort !== 'date') {
    const sortGroups = groupEventsForSort(rows, sort) ?? [];
    return (
      <div className="space-y-8">
        {sortGroups.map((group) => (
          <section key={`${group.key}-${group.events[0]?.id ?? ''}`} className="space-y-3">
            <div className="flex items-baseline justify-between gap-2 border-b border-line-strong pb-1.5">
              <h2 className="poster-head text-2xl tracking-wide text-text sm:text-3xl">
                {group.label}
              </h2>
              <span className="font-mono text-xs uppercase tracking-widest tabular-nums text-text-muted">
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
      <div className="space-y-8">
        {renderGroups(before)}
        <TodayDivider />
        {renderGroups(after)}
      </div>
    );
  }

  const allGroups = groupEventsByYearMonth(rows);
  return (
    <div className="space-y-8">
      {todayLine === 0 && <TodayDivider />}
      {renderGroups(allGroups)}
      {todayLine === rows.length && todayLine > 0 && <TodayDivider />}
    </div>
  );
};

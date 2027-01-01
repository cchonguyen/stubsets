import React, { Fragment, useEffect, useMemo, useState } from 'react';
import { CalendarDays, LayoutGrid, Sparkles, Trophy } from 'lucide-react';
import { useFx } from './useFx';
import { motion, useReducedMotion } from 'motion/react';
import { genresApi, GenresList, LoggedEvent } from '../services/lineupApi';
import { genresByArtist } from '../services/genres';
import { eventYear, whenLabel } from '../services/format';
import { attendanceOf } from '../server/events/attendance';
import { allTime, AllTime, facts, pastEvents, perYear, RankBy, Ranked, seriesStats, SeriesStat, top, YearReview, yearInReview } from '../services/stats';
import { yearGenres } from '../services/genreInsights';
import { barcodeBars } from '../services/ticket';
import { EventTitle } from './EventTitle';
import { LatelyCard } from './LatelyCard';
import { PatternsView } from './PatternsView';
import { PeopleRanking } from './PeopleRanking';
import { StubHeader } from './ui/StubHeader';
import { StubBarcode, StubSentence, StubSerial, Ticket, TicketKicker, TicketSmallLine } from './ui/Ticket';
import { MONTH_NAMES } from '../server/lineup/months';
import { NameList } from './ui/NameList';
import { PostIt } from './ui/PostIt';
import { Segmented } from './ui/Segmented';
import { Tabs, type TabItem } from './ui/Tabs';
import { ArtistAvatar } from './ui/ArtistAvatar';
import { useMemberPortraits, type MemberPortraitsResponse } from '../services/portraits';
import { yearStory } from '../services/yearStory';
import { YearStory } from './YearStory';
import { rememberedStatsTab, rememberStatsTab, statsTabFromParam, type NavStorage, type StatsTab } from '../services/nav';

// Count tiles are post-its (docs/specs/landing-look.md): tilts and tones repeat in this order.
const NOTE_TILTS = [-1.25, 1, -0.75, 1.25, -0.5, 0.75];
const NOTE_TONES = ['paper', 'second', 'accent', 'paper', 'second', 'accent'] as const;

// Bars grow in once per visit to Stats (design-refresh-2.md, section 4): only while the page has just opened,
// so changing the year or a filter later swaps them in place. Off with reduced motion.
let openedAt = 0;
const GROW_WINDOW_MS = 1200;
function useGrow(axis: 'x' | 'y') {
  const still = useReducedMotion();
  const fresh = Date.now() - openedAt < GROW_WINDOW_MS;
  if (still || !fresh) return { initial: false as const };
  return axis === 'y'
    ? { initial: { scaleY: 0 }, animate: { scaleY: 1 }, transition: { duration: 0.45, ease: [0.2, 0.8, 0.2, 1] as const }, style: { originY: 1 } }
    : { initial: { scaleX: 0 }, animate: { scaleX: 1 }, transition: { duration: 0.45, ease: [0.2, 0.8, 0.2, 1] as const }, style: { originX: 0 } };
}

interface StatsViewProps {
  events: LoggedEvent[];
  onOpen: (id: string) => void;
  onOpenTable: (query: string) => void;
  onOpenPoster?: (year: number | null) => void;
}

const navStorage = (): NavStorage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const STATS_TAB_ITEMS: Array<TabItem<StatsTab>> = [
  { value: 'overview', label: 'Overview', icon: LayoutGrid },
  { value: 'year', label: 'Year in review', icon: CalendarDays },
  { value: 'rankings', label: 'Top Lists & People', icon: Trophy },
  { value: 'patterns', label: 'Patterns', icon: Sparkles },
];

const MONTHS = MONTH_NAMES;
const card = 'rounded-card border border-line bg-surface-1 p-4';
const title = 'poster-head text-2xl text-text';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// All time: the totals the Table used to show, one cell each, with what each one covers (docs/archive/quiet-tips-table.md).
const AllTimeStrip: React.FC<{ t: AllTime }> = ({ t }) => {
  const cells: { k: string; v: string; c: string }[] = [
    { k: 'Shows', v: t.events.toLocaleString(), c: 'you went to' },
    { k: 'Acts', v: t.acts.toLocaleString(), c: 'seen live' },
    { k: 'Venues', v: t.venues.toLocaleString(), c: `in ${t.cities} ${t.cities === 1 ? 'city' : 'cities'}` },
  ];
  if (t.firstYear !== undefined && t.lastYear !== undefined) {
    cells.push({ k: 'Years', v: String(t.lastYear - t.firstYear + 1), c: t.firstYear === t.lastYear ? String(t.firstYear) : `${t.firstYear} to ${t.lastYear}` });
  }
  if (t.averageRating !== undefined) cells.push({ k: 'Average rating', v: String(t.averageRating), c: `from ${t.rated} rated` });
  if (t.totalPrice !== undefined) cells.push({ k: 'Spent', v: Math.round(t.totalPrice).toLocaleString(), c: `on ${t.priced} priced` });
  return (
    <section aria-label="All time" className="space-y-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-text-muted">All time</h2>
      <dl className="grid grid-cols-2 gap-4 pt-2 sm:grid-cols-3 lg:grid-cols-6">
        {cells.map((cell, i) => (
          <PostIt key={cell.k} tilt={NOTE_TILTS[i % NOTE_TILTS.length]} tone={NOTE_TONES[i % NOTE_TONES.length]} delay={i * 0.06} className="flex h-full flex-col gap-1 !p-4">
            <dt className="font-mono text-[11px] font-semibold uppercase tracking-wide">{cell.k}</dt>
            <dd className="poster-head text-4xl leading-none tabular-nums">{cell.v}</dd>
            <dd className="text-xs opacity-75">{cell.c}</dd>
          </PostIt>
        ))}
      </dl>
    </section>
  );
};

// Events per year as square graphic bars; empty years stay as gaps. Peak year pops in --la-second.
const YearChart: React.FC<{ years: ReturnType<typeof perYear>['years']; onPick: (year: number) => void }> = ({ years, onPick }) => {
  const growY = useGrow('y');
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...years.map((y) => y.events));
  const peakYear = years.reduce<number | null>((best, y) => (y.events === max && max > 0 ? y.year : best), null);
  const showLabel = (i: number) => years.length <= 12 || i === 0 || i === years.length - 1 || years[i].year % 5 === 0;
  const h = years.find((y) => y.year === hover);
  const thisYear = new Date().getFullYear();
  return (
    <div className="space-y-2.5">
      <div className="flex min-h-7 flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2.5 text-xs">
          {h ? (
            <>
              <span className="poster-head text-2xl leading-none text-text">{h.year}</span>
              <span className="font-mono tabular-nums text-text-muted">
                <strong className="text-text">{plural(h.events, 'show')}</strong>
                {h.newArtists > 0 && ` · ${plural(h.newArtists, 'new act')}`}
              </span>
            </>
          ) : (
            <span className="font-mono text-xs tabular-nums text-text-muted">
              Peak year:{' '}
              <strong className="text-second">
                {peakYear ?? '–'} ({max})
              </strong>
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-wider text-text-faint">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 bg-second" aria-hidden="true" />
            Peak
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 bg-accent-fill" aria-hidden="true" />
            Shows
          </span>
        </div>
      </div>
      <div className="relative flex h-40 items-end gap-[3px] border-b-2 border-line-strong" onMouseLeave={() => setHover(null)}>
        {/* Dashed guides at half and the full maximum, labelled in mono. */}
        {[1, 0.5].map((f) => (
          <div key={f} aria-hidden="true" className="pointer-events-none absolute inset-x-0 border-t border-dashed border-line" style={{ bottom: `${f * 100}%` }}>
            <span className="absolute -top-2 right-0 bg-surface-1 pl-1 font-mono text-[10px] tabular-nums text-text-faint">{Math.round(max * f)}</span>
          </div>
        ))}
        {years.map((y, i) => {
          const now = y.year === thisYear;
          const isPeak = y.year === peakYear && y.events > 0;
          const isLast = i === years.length - 1;
          return (
            <button
              key={y.year}
              onClick={() => onPick(y.year)}
              onMouseEnter={() => setHover(y.year)}
              onFocus={() => setHover(y.year)}
              aria-label={`${y.year}: ${plural(y.events, 'event')}`}
              className="group relative flex h-full min-w-0 flex-1 items-end"
            >
              {now && y.events > 0 && (
                <span
                  aria-hidden="true"
                  className={`absolute z-10 -translate-y-full whitespace-nowrap rounded-control bg-accent-tint px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-accent ${
                    isLast ? 'right-0' : 'left-1/2 -translate-x-1/2'
                  }`}
                  style={{ bottom: `calc(${(y.events / max) * 100}% + 3px)` }}
                >
                  {y.events} this yr
                </span>
              )}
              <motion.span
                {...growY}
                className={`mx-auto block w-full max-w-12 transition-[filter] ${
                  isPeak ? 'bg-second' : now ? 'bg-accent-fill' : 'bg-accent-fill/75'
                } ${hover === y.year ? 'brightness-125' : 'group-hover:brightness-125'}`}
                style={{ ...growY.style, height: y.events ? `${(y.events / max) * 100}%` : 0 }}
              />
            </button>
          );
        })}
      </div>
      <div className="flex gap-[3px] font-mono text-[10px] tabular-nums text-text-muted">
        {years.map((y, i) => (
          <span key={y.year} className={`min-w-0 flex-1 text-center ${y.year === peakYear ? 'font-bold text-second' : ''}`}>
            {showLabel(i) ? (years.length > 12 ? `'${String(y.year).slice(2)}` : y.year) : ''}
          </span>
        ))}
      </div>
    </div>
  );
};

const Ranking: React.FC<{
  name: string;
  rows: Ranked[];
  empty: string;
  portraits?: Partial<MemberPortraitsResponse> | null;
  onPick: (r: Ranked) => void;
}> = ({ name, rows, empty, portraits, onPick }) => {
  const growX = useGrow('x');
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <StubHeader
      title={<h3 className="m-0 inline font-normal">{name}</h3>}
      kicker="RANKING"
      segments={rows.length > 0 ? [{ k: 'MOST', v: `${rows[0].count}×` }] : []}
    >
      <div className="px-4 py-3">
        {rows.length === 0 ? (
          <p className="text-sm text-text-muted">{empty}</p>
        ) : (
          <ol className="space-y-2">
            {rows.map((r, i) => {
              const first = i === 0;
              return (
                <li key={r.key}>
                  <button onClick={() => onPick(r)} className="group block min-h-11 w-full space-y-1 py-1 text-left sm:min-h-9" title={`${r.label}: ${plural(r.count, 'event')}`}>
                    <span className={`flex ${portraits ? 'items-center' : 'items-baseline'} justify-between gap-2 text-sm`}>
                      <span className={`flex min-w-0 ${portraits ? 'items-center' : 'items-baseline'} gap-2`}>
                        <span className={`shrink-0 font-mono text-xs font-bold tabular-nums ${first ? 'text-second' : 'text-accent'}`}>
                          {String(i + 1).padStart(2, '0')}
                        </span>
                        {portraits && <ArtistAvatar name={r.label} artistKey={r.key} portraits={portraits} size="sm" />}
                        <span className="truncate font-display text-[15px] font-semibold text-text group-hover:text-accent">{r.label}</span>
                      </span>
                      <span className={`shrink-0 tabular-nums ${first ? 'poster-head text-xl leading-none text-second' : 'font-mono text-xs font-bold text-text-muted'}`}>
                        {r.count}
                      </span>
                    </span>
                    <span className="block h-2 w-full bg-surface-2">
                      <motion.span
                        {...growX}
                        className={`block h-full group-hover:brightness-125 ${first ? 'bg-second' : 'bg-accent-fill'}`}
                        style={{ ...growX.style, width: `${(r.count / max) * 100}%` }}
                      />
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </StubHeader>
  );
};

type GenreData = Pick<GenresList, 'genres' | 'vocabulary' | 'map'>;

const NO_GENRES: GenreData = { genres: [], vocabulary: { genres: [] }, map: [] };

const WIDE = '(min-width: 640px)';

// Columns from 640px, rows on phones. Reads matchMedia so one ticket is rendered (no duplicate ids).
function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(WIDE).matches);
  useEffect(() => {
    const mq = window.matchMedia(WIDE);
    const onChange = () => setWide(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return wide;
}

// The framing ticket for the picked year. Its numbers are the same as the list below it.
// prevEvents is the previous year's shows, given only when that year has shows; otherwise the change is left off.
const YearTicket: React.FC<{ review: YearReview; prevEvents?: number }> = ({ review, prevEvents }) => {
  const wide = useWide();
  const { year, events, artists, newArtists, rated, averageRating } = review;
  const change = prevEvents === undefined ? null : events - prevEvents;
  const changeText = change === null ? null : change > 0 ? `+${change}` : change < 0 ? `−${-change}` : 'Same';
  const sentence =
    change === null
      ? null
      : change === 0
        ? `${plural(events, 'show')} in ${year}, the same number as ${year - 1}.`
        : `${plural(events, 'show')} in ${year}, ${Math.abs(change)} ${change > 0 ? 'more' : 'fewer'} than ${year - 1}.`;

  const body = (
    <>
      <TicketKicker items={['Admit one', `Your ${year}`]} />
      <p className="font-display text-[28px] leading-none tracking-[-0.02em] text-text [text-wrap:balance] sm:text-[34px]">
        {[plural(events, 'show'), plural(artists, 'act'), plural(newArtists.length, 'first-timer')].map((part, i, all) => (
          <Fragment key={part}>
            <span className="whitespace-nowrap">{i < all.length - 1 ? `${part} ·` : part}</span>
            {i < all.length - 1 ? ' ' : ''}
          </Fragment>
        ))}
      </p>
      {rated > 0 && averageRating !== undefined && <TicketSmallLine>{`Average rating ${averageRating} (${rated} rated)`}</TicketSmallLine>}
    </>
  );

  const stub = (
    <div className="flex h-full flex-col justify-between gap-3">
      {changeText !== null && (
        <div aria-hidden="true" className="flex flex-col gap-px">
          <span className="font-mono text-[9.5px] tracking-[0.16em] text-text-faint">{`vs ${year - 1}`}</span>
          <span className="flex items-baseline gap-1.5">
            <span className="font-sans text-xl font-bold text-text">{changeText}</span>
            <span className="font-mono text-[10px] text-text-muted">shows</span>
          </span>
        </div>
      )}
      <StubSerial text={`No. ${events}`} />
      <StubBarcode bars={barcodeBars(`stats-year-${year}`)} height={34} />
      {sentence && <StubSentence text={sentence} />}
    </div>
  );

  return (
    <Ticket
      layout={wide ? 'columns' : 'rows'}
      size="hero"
      stubWidth={150}
      label={`Your ${year} in numbers`}
      body={body}
      stub={stub}
    />
  );
};

// Your series: editions, years in a row, cities, and acts you keep seeing
// there. A row opens that series in the Table.
const SeriesCard: React.FC<{ rows: SeriesStat[]; onPick: (name: string) => void }> = ({ rows, onPick }) => {
  const growX = useGrow('x');
  const max = Math.max(1, ...rows.map((r) => r.editions));
  const best = rows.reduce<SeriesStat | undefined>((a, r) => (r.streak && (!a?.streak || r.streak.years > a.streak.years) ? r : a), undefined);
  return (
    <section className={`${card} space-y-3`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className={title}>Series</h2>
        {best?.streak && (
          <span className="text-xs text-text-muted">
            Longest run: <span className="text-text">{best.name}</span>, {best.streak.years} years in a row ({best.streak.from} to {best.streak.to})
          </span>
        )}
      </div>
      <ol className="space-y-3.5">
        {rows.slice(0, 8).map((r) => {
          const isBest = Boolean(best && best.name === r.name && r.streak);
          return (
            <li key={r.name}>
              <button onClick={() => onPick(r.name)} className="group block min-h-11 w-full space-y-1.5 py-1 text-left sm:min-h-9">
                <span className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-display text-base font-semibold text-text group-hover:text-accent">{r.name}</span>
                    {isBest && (
                      <span className="shrink-0 rounded-control bg-accent-tint px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-wider text-accent">
                        Longest run
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 font-mono text-xs font-bold tabular-nums text-text-muted">
                    <span className={isBest ? 'text-second' : 'text-text'}>{r.editions}</span>{' '}
                    {r.editions === 1 ? 'edition' : 'editions'}
                  </span>
                </span>
                <span className="block h-2 bg-surface-3">
                  <motion.span
                    {...growX}
                    className={`block h-2 group-hover:brightness-125 ${isBest ? 'bg-second' : 'bg-accent-fill'}`}
                    style={{ ...growX.style, width: `${(r.editions / max) * 100}%` }}
                  />
                </span>
                {r.years.length > 0 && (
                  <span className="flex flex-wrap items-center gap-1">
                    {r.years.slice(-8).map((y) => (
                      <span key={y} className="rounded-control bg-surface-2 px-1.5 py-px font-mono text-[10px] tabular-nums text-text-muted">
                        {y}
                      </span>
                    ))}
                    {r.streak && (
                      <span className="ml-1 font-mono text-[10.5px] font-semibold text-second">
                        {r.streak.years} yr streak
                      </span>
                    )}
                    {r.cities.length > 0 && (
                      <span className="text-xs text-text-muted">
                        · {r.cities.length > 1 ? `${r.cities.length} cities` : r.cities[0]}
                      </span>
                    )}
                    {r.acts > 0 && (
                      <span className="font-mono text-[11px] text-text-faint">· {plural(r.acts, 'act')}</span>
                    )}
                  </span>
                )}
                {r.regulars.length > 0 && (
                  <span className="block text-xs text-text-muted">
                    <span className="font-mono text-[10.5px] uppercase tracking-wider text-text-faint">Regulars: </span>
                    {r.regulars.map((a) => `${a.label} ×${a.count}`).join(', ')}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
};

export const StatsView: React.FC<StatsViewProps> = ({ events, onOpen, onOpenTable, onOpenPoster }) => {
  // Marks the start of this visit before the bars first render, so they grow in once.
  useState(() => {
    openedAt = Date.now();
  });
  const [activeTab, setActiveTabState] = useState<StatsTab>(() => {
    const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    return statsTabFromParam(params?.get('tab') ?? null, params?.get('by') ?? null) ?? rememberedStatsTab(navStorage());
  });
  const setActiveTab = (next: StatsTab) => {
    setActiveTabState(next);
    rememberStatsTab(next, navStorage());
    if (typeof window === 'undefined') return;
    const url =
      next === 'overview'
        ? `${window.location.pathname}?view=stats`
        : `${window.location.pathname}?view=stats&tab=${next}`;
    window.history.replaceState(null, '', url);
  };
  useEffect(() => {
    const onPop = () => {
      const params = new URLSearchParams(window.location.search);
      setActiveTabState(statsTabFromParam(params.get('tab'), params.get('by')) ?? rememberedStatsTab(navStorage()));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const today = new Date().toISOString().slice(0, 10);
  const past = useMemo(() => pastEvents(events, today), [events, today]);
  const portraits = useMemberPortraits(past.length);
  // Optional: without genres (or before 0013 is applied) the card is left out.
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
  const { years, undated } = useMemo(() => perYear(past), [past]);
  const [pickedYear, setPickedYear] = useState<number | null>(null);
  const reviewYears = years.filter((y) => y.events > 0).map((y) => y.year).reverse();
  const year = pickedYear ?? reviewYears[0];
  const review = useMemo(() => (year ? yearInReview(past, year) : null), [past, year]);
  // "Play your year" (docs/specs/artist-photo-showcase.md §7): built only when opened.
  const [storyOpen, setStoryOpen] = useState(false);
  const story = useMemo(
    () => (storyOpen && year ? yearStory(past, year, portraits, { includePoster: true }) : []),
    [storyOpen, past, year, portraits],
  );
  const openPosterFromStory = () => {
    setStoryOpen(false);
    onOpenPoster?.(year ?? null);
  };
  const prevEvents = useMemo(
    () => (year && years.some((y) => y.year === year - 1 && y.events > 0) ? yearInReview(past, year - 1).events : undefined),
    [past, years, year],
  );
  const yrGenres = useMemo(
    () => (year ? yearGenres(past, year, byArtist, genreData.vocabulary, today) : null),
    [past, year, byArtist, genreData.vocabulary, today],
  );
  const yearMonths = useMemo(() => {
    const counts = Array<number>(12).fill(0);
    if (!year) return counts;
    for (const e of past) {
      if (eventYear(e) !== year || !e.startDate) continue;
      const m = Number(e.startDate.slice(5, 7));
      if (m >= 1 && m <= 12) counts[m - 1] += 1;
    }
    return counts;
  }, [past, year]);
  const f = useMemo(() => facts(past), [past]);
  const fx = useFx(events);
  const totals = useMemo(() => allTime(events, today, fx), [events, today, fx]);
  const ranks = useMemo(
    () => Object.fromEntries((['artist', 'venue', 'city', 'companion'] as RankBy[]).map((by) => [by, top(past, by, 8)])) as Record<RankBy, Ranked[]>,
    [past],
  );
  const filter = (param: string, value: string) => onOpenTable(`${param}=${encodeURIComponent(value)}`);
  const series = useMemo(() => seriesStats(past), [past]);

  // What is held back, so the counts below never look like they lost events.
  const held = useMemo(() => {
    const n = { upcoming: 0, confirm: 0 };
    for (const e of events) {
      const a = attendanceOf(e, today);
      if (a === 'upcoming' || a === 'confirm') n[a] += 1;
    }
    return n;
  }, [events, today]);
  const heldNote = (held.upcoming > 0 || held.confirm > 0) && (
    <p className="text-xs text-text-muted">
      Not counted yet:{' '}
      {held.upcoming > 0 && (
        <button onClick={() => onOpenTable('went=upcoming')} className="hover:text-text-muted hover:underline">
          {held.upcoming} upcoming
        </button>
      )}
      {held.upcoming > 0 && held.confirm > 0 && ', '}
      {held.confirm > 0 && (
        <button onClick={() => onOpenTable('went=confirm')} className="text-accent hover:underline">
          {held.confirm} waiting for you to say you went
        </button>
      )}
      .
    </p>
  );

  if (!past.length) {
    return (
      <p className="rounded-card border border-dashed border-line p-6 text-center text-sm text-text-muted">
        Stats appear once you have logged an event you went to.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <Tabs
        label="Stats sections"
        variant="underline"
        wrap
        items={STATS_TAB_ITEMS}
        value={activeTab}
        onChange={setActiveTab}
      />

      {activeTab === 'overview' && (
        <>
          <AllTimeStrip t={totals} />
          {heldNote}
          <LatelyCard
            events={events}
            byArtist={byArtist}
            vocabulary={genreData.vocabulary}
            today={today}
            onOpenEvent={onOpen}
            portraits={portraits}
          />
          {years.length > 0 && (
            <section className={`${card} space-y-2`}>
              <h2 className={title}>Events per year</h2>
              <YearChart years={years} onPick={(y) => onOpenTable(`from=${y}&to=${y}`)} />
              {undated > 0 && (
                <button onClick={() => onOpenTable('needs=date')} className="text-xs text-text-muted hover:text-text-muted">
                  {plural(undated, 'event')} without a year not shown
                </button>
              )}
            </section>
          )}
          <section className={`${card} space-y-3`}>
            <h2 className={title}>Archive records</h2>
            <dl className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {f.first && (
                <div className="rounded-card border border-line bg-surface-2 p-3">
                  <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">First logged</dt>
                  <dd className="mt-1">
                    <button onClick={() => onOpen(f.first!.id)} className="text-left font-display text-base font-semibold text-text hover:text-accent hover:underline">
                      <EventTitle event={f.first} />
                    </button>
                    <p className="mt-0.5 font-mono text-[11px] tabular-nums text-text-muted">{whenLabel(f.first)}</p>
                  </dd>
                </div>
              )}
              {f.mostSeen && (
                <button
                  type="button"
                  onClick={() => filter('artist', f.mostSeen!.key)}
                  className="group flex items-center gap-3 rounded-card border border-line bg-surface-2 p-3 text-left transition-colors hover:bg-row-hover motion-reduce:transition-none"
                >
                  <ArtistAvatar name={f.mostSeen.label} artistKey={f.mostSeen.key} portraits={portraits} size="md" />
                  <div className="min-w-0 flex-1">
                    <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Seen most</dt>
                    <dd className="mt-0.5 flex items-baseline justify-between gap-2">
                      <span className="truncate font-display text-base font-semibold text-text group-hover:text-accent">{f.mostSeen.label}</span>
                      <span className="poster-head shrink-0 text-2xl leading-none tabular-nums text-second">×{f.mostSeen.count}</span>
                    </dd>
                  </div>
                </button>
              )}
              {f.busiestStretch && (
                <div className="rounded-card border border-line bg-surface-2 p-3">
                  <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Busiest 30 days</dt>
                  <dd className="mt-1 flex items-baseline gap-2">
                    <span className="poster-head text-3xl leading-none tabular-nums text-second">{f.busiestStretch.events}</span>
                    <span className="font-mono text-[11px] text-text-muted">shows</span>
                  </dd>
                  <p className="mt-0.5 font-mono text-[10px] tabular-nums text-text-faint">
                    {whenLabel({ startDate: f.busiestStretch.from })} – {whenLabel({ startDate: f.busiestStretch.to })}
                  </p>
                </div>
              )}
              {f.longestGap && (
                <div className="rounded-card border border-line bg-surface-2 p-3">
                  <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Longest break</dt>
                  <dd className="mt-1 flex items-baseline gap-2">
                    <span className="poster-head text-3xl leading-none tabular-nums text-text">{f.longestGap.days.toLocaleString()}</span>
                    <span className="font-mono text-[11px] text-text-muted">{f.longestGap.days === 1 ? 'day' : 'days'}</span>
                  </dd>
                  <p className="mt-0.5 truncate text-xs text-text-muted">
                    <EventTitle event={f.longestGap.from} /> → <EventTitle event={f.longestGap.to} />
                  </p>
                </div>
              )}
              {f.actsPerEvent && (
                <div className="rounded-card border border-line bg-surface-2 p-3">
                  <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Acts per show</dt>
                  <dd className="mt-1 flex items-baseline gap-2">
                    <span className="poster-head text-3xl leading-none tabular-nums text-text">{f.actsPerEvent.average}</span>
                    <span className="font-mono text-[11px] text-text-muted">avg</span>
                  </dd>
                  <p className="mt-0.5 font-mono text-[10px] tabular-nums text-text-faint">
                    across {plural(f.actsPerEvent.events, 'show')} with acts
                  </p>
                </div>
              )}
            </dl>
          </section>
        </>
      )}

      {activeTab === 'year' && review && (
        <section className={`${card} space-y-5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className={title}>Year in review</h2>
            <div className="flex flex-wrap gap-1">
              <Segmented
                label="Year"
                compact
                value={String(year)}
                onChange={(y) => setPickedYear(Number(y))}
                options={reviewYears.slice(0, 8).map((y) => ({ value: String(y), label: String(y) }))}
              />
              {reviewYears.length > 8 && (
                <select
                  value={reviewYears.slice(0, 8).includes(year) ? '' : year}
                  onChange={(e) => e.target.value && setPickedYear(Number(e.target.value))}
                  className="rounded-control border border-line bg-surface-2 px-1 text-xs text-text-muted"
                >
                  <option value="">Earlier</option>
                  {reviewYears.slice(8).map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <YearTicket review={review} prevEvents={prevEvents} />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setStoryOpen(true)}
              className="btn-pop inline-flex min-h-11 items-center gap-2 rounded-control bg-accent-fill px-4 py-2 text-sm font-semibold text-on-accent sm:min-h-9"
            >
              <span aria-hidden="true">▶</span> Play your {year}
            </button>
            {onOpenPoster && (
              <button
                type="button"
                onClick={() => onOpenPoster(year)}
                className="inline-flex min-h-11 items-center gap-2 rounded-control border border-line-strong bg-surface-2 px-3.5 py-2 font-mono text-xs font-semibold text-text hover:bg-row-hover sm:min-h-9"
              >
                Build {year} poster
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenTable(`from=${year}&to=${year}`)}
              className="inline-flex min-h-11 items-center rounded-control px-2.5 font-mono text-xs text-text-muted hover:text-text sm:min-h-9"
            >
              Open {year} in Shows →
            </button>
          </div>
          {storyOpen && story.length > 0 && (
            <YearStory year={year} cards={story} onClose={() => setStoryOpen(false)} onOpenPoster={openPosterFromStory} />
          )}

          {/* 12-Month Rhythm Equalizer for the picked year */}
          {yearMonths.some((n) => n > 0) && (() => {
            const maxM = Math.max(1, ...yearMonths);
            return (
              <div className="rounded-card border border-line bg-surface-2 p-3.5">
                <div className="mb-2 flex items-baseline justify-between gap-2">
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">
                    {year} monthly cadence
                  </span>
                  {review.busiestMonth && (
                    <span className="font-mono text-[11px] tabular-nums text-text-muted">
                      Peak:{' '}
                      <strong className="text-second">
                        {MONTHS[review.busiestMonth.month - 1]} ({review.busiestMonth.events})
                      </strong>
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-12 items-end gap-1.5" aria-label={`Shows by month in ${year}`}>
                  {yearMonths.map((count, idx) => {
                    const isPeak = count === maxM && count > 0;
                    const monthLabel = MONTHS[idx];
                    return (
                      <div key={monthLabel} className="flex flex-col items-center gap-1" title={`${monthLabel} ${year}: ${plural(count, 'show')}`}>
                        <span className={`font-mono text-[10px] tabular-nums leading-none ${count > 0 ? (isPeak ? 'font-bold text-second' : 'text-text-muted') : 'opacity-0'}`}>
                          {count || '0'}
                        </span>
                        <div className="flex h-12 w-full items-end bg-surface-3/70">
                          <div
                            className={`w-full ${isPeak ? 'bg-second' : count > 0 ? 'bg-accent-fill' : 'bg-transparent'}`}
                            style={{ height: count > 0 ? `${Math.max(16, Math.round((count / maxM) * 100))}%` : '0%' }}
                          />
                        </div>
                        <span className={`font-mono text-[10px] leading-none ${isPeak ? 'font-bold text-second' : 'text-text-faint'}`}>
                          {monthLabel[0]}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* Annual Highlights Grid */}
          {(review.topArtist || review.topVenue || review.topCompanion || review.busiestMonth) && (
            <dl className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {review.topArtist && (
                <button
                  type="button"
                  onClick={() => filter('artist', review.topArtist!.key)}
                  className="group flex items-center gap-3 rounded-card border border-line bg-surface-2 p-3 text-left transition-colors hover:bg-row-hover motion-reduce:transition-none"
                >
                  <ArtistAvatar name={review.topArtist.label} artistKey={review.topArtist.key} portraits={portraits} size="md" />
                  <div className="min-w-0 flex-1">
                    <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Most seen</dt>
                    <dd className="mt-0.5 truncate font-display text-base font-semibold text-text group-hover:text-accent">
                      {review.topArtist.label}
                    </dd>
                    <dd className="font-mono text-[11px] font-bold tabular-nums text-second">
                      ×{review.topArtist.count} in {year}
                    </dd>
                  </div>
                </button>
              )}
              {review.topVenue && (
                <button
                  type="button"
                  onClick={() => filter('venue', review.topVenue!.key)}
                  className="group rounded-card border border-line bg-surface-2 p-3 text-left transition-colors hover:bg-row-hover motion-reduce:transition-none"
                >
                  <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Top venue</dt>
                  <dd className="mt-1 truncate font-display text-base font-semibold text-text group-hover:text-accent">
                    {review.topVenue.label}
                  </dd>
                  <dd className="mt-0.5 flex items-baseline gap-1.5">
                    <span className="poster-head text-2xl leading-none tabular-nums text-text">{review.topVenue.count}</span>
                    <span className="font-mono text-[10px] text-text-muted">{review.topVenue.count === 1 ? 'visit' : 'visits'}</span>
                  </dd>
                </button>
              )}
              {review.topCompanion && (
                <button
                  type="button"
                  onClick={() => filter('with', review.topCompanion!.key)}
                  className="group rounded-card border border-line bg-surface-2 p-3 text-left transition-colors hover:bg-row-hover motion-reduce:transition-none"
                >
                  <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Went most with</dt>
                  <dd className="mt-1 truncate font-display text-base font-semibold text-text group-hover:text-accent">
                    {review.topCompanion.label}
                  </dd>
                  <dd className="mt-0.5 flex items-baseline gap-1.5">
                    <span className="poster-head text-2xl leading-none tabular-nums text-text">{review.topCompanion.count}</span>
                    <span className="font-mono text-[10px] text-text-muted">{review.topCompanion.count === 1 ? 'show' : 'shows'}</span>
                  </dd>
                </button>
              )}
              {review.busiestMonth && (
                <div className="rounded-card border border-line bg-surface-2 p-3">
                  <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Busiest month</dt>
                  <dd className="mt-1 font-display text-base font-semibold text-text">
                    {MONTHS[review.busiestMonth.month - 1]}
                  </dd>
                  <dd className="mt-0.5 flex items-baseline gap-1.5">
                    <span className="poster-head text-2xl leading-none tabular-nums text-second">{review.busiestMonth.events}</span>
                    <span className="font-mono text-[10px] text-text-muted">shows</span>
                  </dd>
                </div>
              )}
            </dl>
          )}

          {/* First-timers wall */}
          {review.newArtists.length > 0 && (
            <div className="rounded-card border border-line bg-surface-2 p-3.5">
              <div className="flex flex-wrap items-baseline gap-2.5">
                <span className="poster-head text-3xl leading-none tabular-nums text-accent">{review.newArtists.length}</span>
                <span className="font-mono text-[11px] font-semibold uppercase tracking-widest text-text-muted">
                  First time seeing in {year}
                </span>
              </div>
              <p className="mt-2 text-sm text-text-muted">
                <NameList names={review.newArtists.slice(0, 14)} />
                {review.newArtists.length > 14 && ` and ${review.newArtists.length - 14} more`}
              </p>
            </div>
          )}

          {/* Sound of YYYY (Genre Review Module) */}
          {yrGenres && (
            <div className="space-y-3 border-t border-line pt-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="poster-head text-xl text-text">Sound of {year}</h3>
                <span className="font-mono text-[10px] uppercase tracking-widest text-text-faint">Genre snapshot</span>
              </div>

              {/* Top Genre hero bar */}
              <div className="rounded-card border border-line bg-surface-2 p-3.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Top genre</span>
                    <p className="font-display text-lg font-semibold text-text">
                      {yrGenres.topStyle.name}
                      {yrGenres.topStyle.topAct && (
                        <span className="ml-2 font-sans text-xs font-normal text-text-muted">· mostly {yrGenres.topStyle.topAct}</span>
                      )}
                    </p>
                  </div>
                  <div className="flex items-baseline gap-2">
                    <span className="poster-head text-3xl leading-none tabular-nums text-accent">
                      {Math.round(yrGenres.topStyle.share * 100)}%
                    </span>
                    <span className="font-mono text-xs tabular-nums text-text-muted">
                      {plural(Math.round(yrGenres.topStyle.sets), 'set')}
                    </span>
                  </div>
                </div>
                <div className="mt-2.5 h-2.5 w-full bg-surface-3">
                  <div
                    className="h-2.5 bg-accent-fill"
                    style={{ width: `${Math.max(4, Math.min(100, Math.round(yrGenres.topStyle.share * 100)))}%` }}
                  />
                </div>
              </div>

              {/* Secondary genre metrics */}
              <dl className="grid gap-2.5 sm:grid-cols-3">
                <div className="rounded-card border border-line bg-surface-2 p-3">
                  <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Genres explored</dt>
                  <dd className="mt-1 flex flex-wrap items-baseline gap-2">
                    <span className="poster-head text-3xl leading-none tabular-nums text-text">{yrGenres.distinctStyles}</span>
                    {yrGenres.prevDistinctStyles !== null && (() => {
                      const diff = yrGenres.distinctStyles - yrGenres.prevDistinctStyles;
                      const badgeClass =
                        diff > 0
                          ? 'bg-good-soft text-good'
                          : diff < 0
                            ? 'bg-warn-soft text-warn'
                            : 'bg-surface-3 text-text-muted';
                      return (
                        <span className={`rounded-control px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${badgeClass}`}>
                          {diff > 0 ? `+${diff}` : diff < 0 ? `${diff}` : '='} vs {year - 1}
                        </span>
                      );
                    })()}
                  </dd>
                </div>

                {yrGenres.biggestChange && (
                  <div className="rounded-card border border-line bg-surface-2 p-3">
                    <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">
                      Biggest shift vs {year - 1}
                    </dt>
                    <dd className="mt-1 truncate font-display text-base font-semibold text-text">{yrGenres.biggestChange.name}</dd>
                    <dd className="mt-0.5 flex items-baseline gap-2 font-mono text-xs tabular-nums">
                      <span
                        className={`rounded-control px-1.5 py-0.5 text-[10px] font-bold ${
                          yrGenres.biggestChange.delta > 0 ? 'bg-good-soft text-good' : 'bg-warn-soft text-warn'
                        }`}
                      >
                        {yrGenres.biggestChange.delta > 0 ? '+' : ''}
                        {Math.round(yrGenres.biggestChange.afterSets - yrGenres.biggestChange.beforeSets)} sets
                      </span>
                      <span className="text-[11px] text-text-muted">
                        {Math.round(yrGenres.biggestChange.beforeSets)} → {Math.round(yrGenres.biggestChange.afterSets)}
                      </span>
                    </dd>
                  </div>
                )}

                {yrGenres.favourites && (
                  <div className="rounded-card border border-line bg-surface-2 p-3">
                    <dt className="font-mono text-[10px] font-semibold uppercase tracking-widest text-text-faint">Favourite sets</dt>
                    <dd className="mt-1 flex items-baseline justify-between gap-2">
                      <span className="truncate font-display text-base font-semibold text-text">{yrGenres.favourites.topStyle}</span>
                      <span className="poster-head shrink-0 text-2xl leading-none tabular-nums text-second">
                        {yrGenres.favourites.topCount}/{yrGenres.favourites.total}
                      </span>
                    </dd>
                    <div className="mt-1.5 h-1.5 w-full bg-surface-3">
                      <div
                        className="h-1.5 bg-second"
                        style={{
                          width: `${Math.max(6, Math.round((yrGenres.favourites.topCount / Math.max(1, yrGenres.favourites.total)) * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                )}
              </dl>

              {yrGenres.newestToYou && (
                <div
                  className="rounded-card border border-line border-l-2 bg-surface-2 px-3.5 py-2.5"
                  style={{ borderLeftColor: 'var(--la-second)' }}
                >
                  <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-second">Newest genre to you</span>
                  <p className="mt-0.5 text-sm text-text">
                    <span className="font-display text-base font-semibold">{yrGenres.newestToYou.name}</span>
                    <span className="text-text-muted">
                      {' · '}First: {yrGenres.newestToYou.actName},{' '}
                      <span className="font-mono text-xs tabular-nums">
                        {whenLabel({ startDate: yrGenres.newestToYou.date }) ?? yrGenres.newestToYou.date}
                      </span>
                    </span>
                  </p>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {activeTab === 'year' && !review && (
        <p className="rounded-card border border-dashed border-line p-6 text-center text-sm text-text-muted">
          Add dates to your attended events to unlock Year in review.
        </p>
      )}

      {activeTab === 'rankings' && (
        <>
          <section className="grid gap-3 sm:grid-cols-2">
            <Ranking name="Top artists" rows={ranks.artist} empty="Mark who you saw on an event to rank artists." portraits={portraits} onPick={(r) => filter('artist', r.key)} />
            <Ranking name="Top venues" rows={ranks.venue} empty="No venues yet." onPick={(r) => filter('venue', r.key)} />
            <Ranking name="Top cities" rows={ranks.city} empty="No cities yet." onPick={(r) => filter('city', r.key)} />
            <Ranking name="Went with most" rows={ranks.companion} empty="Add who you went with on an event to see this." onPick={(r) => filter('with', r.key)} />
          </section>

          {series.length > 0 && <SeriesCard rows={series} onPick={(name) => filter('series', name)} />}

          <PeopleRanking events={past} byArtist={byArtist} vocabulary={genreData.vocabulary} onOpenTable={onOpenTable} />
        </>
      )}

      {activeTab === 'patterns' && (
        <PatternsView past={past} today={today} portraits={portraits} onOpenTable={onOpenTable} />
      )}
    </div>
  );
};

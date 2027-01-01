import React, { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Check, ChevronDown, ChevronRight, Crown, Download, FolderCog, Heart, Images, LayoutList, Link2, List, MapPin, Search, Table2, Tags } from 'lucide-react';
import { genresApi, GenresList, LoggedEvent, orbitsApi, shareApi } from '../services/lineupApi';
import type { ArtistOrbit } from '../server/events/artistOrbits';
import { OrbitSheet, orbitLabel } from './OrbitSheet';
import { ArtistGenres, genresByArtist, hasGenreUnder, topStyles, umbrellaNames } from '../services/genres';
import { artistGaps, spanLabel } from '../services/insights';
import { whenLabel } from '../services/format';
import { EventTitle } from './EventTitle';
import { Ledger } from './ui/Ledger';
import { StubHeader } from './ui/StubHeader';
import { Pill as UiPill } from './ui/Pill';
import { MenuButton } from './ui/MenuButton';
import { Segmented } from './ui/Segmented';
import { Button } from './ui/Button';
import { useToast } from './ui/Toast';
import { shareGroup } from '../server/events/genreVocabulary';
import { ARTIST_SORTS, artistSummaries, ArtistSort, ArtistSummary, groupArtists, jumpTargets } from '../services/artists';
import { RankingTiles } from './RankingTiles';
import { POSTER_PRESSES, pressById, type PosterPressId } from '../services/gigPoster';
import {
  ARTIST_POSTER_THEMES,
  artistGenreLabel,
  artistPosterCount,
  GENRE_FAMILY_PREFIX,
  GENRE_GROUP_PREFIX,
  GENRE_STYLE_PREFIX,
  GENRE_UMBRELLA_PREFIX,
  matchesArtistGenre,
  parseArtistPosterPress,
  parseArtistPosterTheme,
  parseArtistPosterUrl,
  serializeArtistPosterParams,
  type ArtistPosterThemeId,
} from '../services/artistPoster';
import { downloadArtistPosterPng } from '../services/artistPosterCanvas';
import { buildManageUrl, entityUrl, isModifiedClick } from '../services/manageNav';
import { artistHash, artistKeyFromHash } from '../services/nav';
import { ArtistPage } from './ArtistPage';
import { scrollBehavior } from '../services/motion';
import { genreKey } from '../server/events/genreVocabulary';
import { useIsOwner } from './MeContext';
import { PostIt } from './ui/PostIt';
import { ArtistAvatar } from './ui/ArtistAvatar';
import { FORMAT_GROUP_COLOR, FormatPictograph } from './ui/ConcertIcons';
import { formatGroupOf } from '../shared/formats';
import { resolveArtistPortraits, useMemberPortraits, type MemberPortraitsResponse } from '../services/portraits';

// The count tiles are post-its (docs/specs/landing-look.md): one tilt and tone per tile.
const NOTE_TILTS = [-1.25, 1, -0.75];
const NOTE_TONES = ['paper', 'second', 'accent'] as const;

interface ArtistsViewProps {
  events: LoggedEvent[];
  initialGenre?: string | null;
  onInitialGenreConsumed?: () => void;
  onOpenEvent: (id: string) => void;
  onOpenTable: (query: string) => void;
  onManage?: (key: string) => void; // the artist's record in Manage
}

const SORT_KEY = 'livearchive.artistSort.v1';
const SHOWN_EVENTS = 3;

const VIEW_KEY = 'livearchive.artistView.v1';
const POSTER_THEME_KEY = 'livearchive.artistPosterTheme.v1';
const POSTER_PRESS_KEY = 'livearchive.artistPosterPress.v1';
const SHARE_LINK_STORAGE_KEY = 'share-link';
type Density = 'compact' | 'detailed' | 'photos';

// Remembered choices are a convenience only; storage may be unavailable.
const remember = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Nothing to do.
  }
};
const readDensity = (): Density => {
  try {
    const v = window.localStorage.getItem(VIEW_KEY);
    return v === 'compact' || v === 'photos' ? v : 'detailed';
  } catch {
    return 'detailed';
  }
};

const readSort = (): ArtistSort => {
  try {
    const v = window.localStorage.getItem(SORT_KEY);
    return ARTIST_SORTS.some((s) => s.value === v) ? (v as ArtistSort) : 'most';
  } catch {
    return 'most';
  }
};

const readPosterTheme = (): ArtistPosterThemeId => {
  try {
    return parseArtistPosterTheme(window.localStorage.getItem(POSTER_THEME_KEY));
  } catch {
    return 'editorial';
  }
};

const readPosterPress = (): PosterPressId => {
  try {
    return parseArtistPosterPress(window.localStorage.getItem(POSTER_PRESS_KEY));
  } catch {
    return 'stubsets_native';
  }
};

const readSavedPublicShareUrl = (activeId: string): string | null => {
  try {
    const raw = window.localStorage.getItem(SHARE_LINK_STORAGE_KEY);
    const v = raw ? (JSON.parse(raw) as { id?: string; url?: string }) : null;
    return v && v.id === activeId && typeof v.url === 'string' && v.url ? v.url.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
};

// One-day events without the weekday, so the dates line up in their column.
const shortWhen = (e: LoggedEvent) =>
  e.startDate && (!e.endDate || e.endDate === e.startDate)
    ? new Date(`${e.startDate}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' })
    : whenLabel(e);

const groupId = (label: string) => `artists-${label.replace(/[^\w]+/g, '-')}`;

const years = (a: ArtistSummary) =>
  a.firstYear === undefined ? null : a.firstYear === a.lastYear ? String(a.firstYear) : `${a.firstYear} – ${a.lastYear}`;

const Pill: React.FC<{ icon: React.ReactNode; text: string; tone: string; title: string }> = ({ icon, text, tone, title }) => (
  <span title={title} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${tone}`}>
    {icon}
    {text}
  </span>
);

interface ArtistProps {
  artist: ArtistSummary;
  maxSeen: number;
  genre?: ArtistGenres;
  portraits?: MemberPortraitsResponse;
  onOpenEvent: (id: string) => void;
  onOpenTable: (query: string) => void;
  onManage?: (key: string) => void;
  orbits?: ArtistOrbit[]; // the orbits this act is in (shared, from the owner)
  nameOf?: (key: string) => string;
  onOpenOrbit?: (orbit: ArtistOrbit) => void;
  onOpenArtist?: (key: string) => void; // the artist page
}

// Year-by-year loyalty pip bar from firstYear to lastYear: solid accent for
// years seen, --la-second for favourite-set years, faint line for gap years.
const ArtistYearPips: React.FC<{ artist: ArtistSummary }> = ({ artist }) => {
  const { firstYear, lastYear } = artist;
  if (firstYear === undefined || lastYear === undefined || lastYear <= firstYear) return null;
  const span = lastYear - firstYear + 1;
  if (span > 24) return null; // avoid microscopic bars for multi-decade spans

  const byYear = new Map<number, { count: number; fav: boolean }>();
  for (const e of artist.events) {
    const y = e.startDate ? Number(e.startDate.slice(0, 4)) : e.year;
    if (!y) continue;
    const cur = byYear.get(y) ?? { count: 0, fav: false };
    cur.count += 1;
    if (e.seen.some((s) => s.key === artist.key && s.favourite)) cur.fav = true;
    byYear.set(y, cur);
  }

  return (
    <div className="flex items-center gap-1.5" aria-label={`Seen across ${firstYear} to ${lastYear}`}>
      <span className="font-mono text-[10px] tabular-nums text-text-faint">{firstYear}</span>
      <span className="inline-flex items-center gap-[3px]">
        {Array.from({ length: span }, (_, idx) => {
          const y = firstYear + idx;
          const info = byYear.get(y);
          const title = info
            ? `${y}: ${info.count} ${info.count === 1 ? 'show' : 'shows'}${info.fav ? ' · Favorite set' : ''}`
            : `${y}: not seen`;
          return (
            <span
              key={y}
              title={title}
              className={`inline-block h-2 w-2 rounded-control ${
                info ? (info.fav ? 'bg-second' : 'bg-accent-fill') : 'bg-line'
              }`}
            />
          );
        })}
      </span>
      <span className="font-mono text-[10px] tabular-nums text-text-faint">{lastYear}</span>
    </div>
  );
};

// The orbit an act sits in, as a tap target. Shows the first orbit, and "+N" when there are more.
// Inside a row button it is a span with role button, since a button cannot hold a button.
const OrbitPill: React.FC<{ orbits: ArtistOrbit[]; nameOf: (key: string) => string; onOpen: (orbit: ArtistOrbit) => void; nested?: boolean }> = ({
  orbits,
  nameOf,
  onOpen,
  nested,
}) => {
  const first = orbitLabel(orbits[0], nameOf);
  const text = orbits.length > 1 ? `${first} +${orbits.length - 1}` : first;
  const pill = (
    <UiPill tone="accent">
      <span className="truncate">{text}</span>
    </UiPill>
  );
  const cls = 'min-w-0 max-w-[14rem] cursor-pointer rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
  if (nested)
    return (
      <span
        role="button"
        tabIndex={0}
        title={`Orbit: ${text}. Tap for the roster.`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onOpen(orbits[0]);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          e.stopPropagation();
          onOpen(orbits[0]);
        }}
        className={cls}
      >
        {pill}
      </span>
    );
  return (
    <button type="button" title={`Orbit: ${text}. Tap for the roster.`} onClick={() => onOpen(orbits[0])} className={cls}>
      {pill}
    </button>
  );
};

// The genre filter holds a group ("g:" and its name), a family ("f:"), an umbrella ("u:" and its key), or a style ("s:" and its key).
const GROUP = GENRE_GROUP_PREFIX;
const FAMILY = GENRE_FAMILY_PREFIX;
const UMBRELLA = GENRE_UMBRELLA_PREFIX;
const STYLE = GENRE_STYLE_PREFIX;
const matchesGenre = matchesArtistGenre;
const genreLabel = artistGenreLabel;

// Where an act's genres came from, for the tooltip.
const genreTitle = (g: ArtistGenres, isOwner: boolean) => {
  const lines = [g.genres.map((x) => `${x.style} (${shareGroup(x)}) ${Math.round(x.weight * 100)}%`).join(', ')];
  if (g.source === 'owner' || g.source === 'you') lines.push(isOwner ? 'Set by you' : 'Set by the site owner');
  else if (g.source === 'music-story') lines.push('From music-story');
  else if (g.source === 'musicbrainz') lines.push(g.sourceUrl ? `From MusicBrainz: ${g.sourceUrl}` : 'From MusicBrainz');
  if (g.added?.length) lines.push(`Added by you: ${g.added.join(', ')}`);
  return lines.join('\n');
};

// Compact: one line per artist; tapping it opens the detailed card in place.
const ArtistRow: React.FC<ArtistProps> = ({ artist: a, maxSeen, genre, portraits, onOpenEvent, onOpenTable, onManage, orbits, nameOf, onOpenOrbit, onOpenArtist }) => {
  const isOwner = useIsOwner();
  const [open, setOpen] = useState(false);
  if (open)
    return (
      <>
        <li>
          <button
            onClick={() => setOpen(false)}
            className="flex min-h-11 w-full items-center gap-1 px-4 pt-2 text-left text-[11px] text-text-muted hover:text-text sm:min-h-9 sm:px-5"
          >
            <ChevronDown className="h-3 w-3" /> Collapse
          </button>
        </li>
        <ArtistCard artist={a} maxSeen={maxSeen} genre={genre} portraits={portraits} onOpenEvent={onOpenEvent} onOpenTable={onOpenTable} onManage={onManage} orbits={orbits} nameOf={nameOf} onOpenOrbit={onOpenOrbit} />
      </>
    );
  const span = years(a);
  const barPct = Math.max(12, Math.round((a.events.length / Math.max(1, maxSeen)) * 100));
  return (
    <Ledger.Row edge="none" onOpen={() => (onOpenArtist ? onOpenArtist(a.key) : setOpen(true))} className="px-4 py-2 sm:px-5">
      <ArtistAvatar name={a.name} artistKey={a.key} portraits={portraits} size="sm" />
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate font-display text-[15px] font-semibold text-text">{a.name}</span>
        {a.favourites > 0 && <Heart className="h-3 w-3 shrink-0 fill-current text-second" aria-label="Favorite set" />}
        {a.headlined > 0 && <Crown className="h-3 w-3 shrink-0 text-warn" aria-label="Headliner" />}
        {a.guestAt.length > 0 && (
          <span className="shrink-0 text-[11px] text-text-muted" title="Came out as a surprise guest during another act's set. Not counted as seen.">
            Guest {a.guestAt.length}×
          </span>
        )}
      </span>
      {genre?.genres.length ? (
        <span className="hidden max-w-[10rem] truncate text-xs text-text-muted lg:block" title={genreTitle(genre, isOwner)}>
          {topStyles(genre, 1)[0]}
        </span>
      ) : null}
      {a.cities.length > 0 && (
        <span className="hidden max-w-[14rem] truncate text-xs text-text-muted md:block" title={a.cities.join(', ')}>
          {a.cities[0]}
          {a.cities.length > 1 && ` +${a.cities.length - 1}`}
        </span>
      )}
      <span className="shrink-0 whitespace-nowrap text-right font-mono text-[11px] tabular-nums text-text-muted sm:w-24 sm:text-xs">{span}</span>
      <span className="hidden h-2 w-12 shrink-0 overflow-hidden bg-surface-3 sm:block" aria-hidden="true">
        <span
          className={`block h-full ${a.favourites > 0 ? 'bg-second' : 'bg-accent-fill'}`}
          style={{ width: `${barPct}%` }}
        />
      </span>
      <span className="w-7 shrink-0 text-right font-mono text-sm font-bold tabular-nums text-text">{a.events.length}</span>
      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-text-faint group-hover:text-text-muted" />
    </Ledger.Row>
  );
};

const ArtistCard: React.FC<ArtistProps> = ({ artist: a, maxSeen, genre, portraits, onOpenEvent, onOpenTable, onManage, orbits, nameOf, onOpenOrbit, onOpenArtist }) => {
  const isOwner = useIsOwner();
  const [open, setOpen] = useState(false);
  const shown = open ? a.events : a.events.slice(0, SHOWN_EVENTS);
  const span = years(a);
  const gaps = artistGaps(a.events, new Date().toISOString().slice(0, 10));
  const barPct = Math.max(12, Math.round((a.events.length / Math.max(1, maxSeen)) * 100));
  return (
    <Ledger.Row edge="none" className="items-start gap-4 px-4 py-4 sm:px-5">
      <ArtistAvatar name={a.name} artistKey={a.key} portraits={portraits} size="md" className="mt-0.5" />
      <div className="min-w-0 flex-1 space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {onOpenArtist ? (
              <button
                type="button"
                onClick={() => onOpenArtist(a.key)}
                title={`Open ${a.name}`}
                className="block max-w-full truncate rounded-control text-left font-display text-lg font-semibold leading-tight text-text hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {a.name}
              </button>
            ) : (
              <div className="truncate font-display text-lg font-semibold leading-tight text-text">{a.name}</div>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pt-1 text-xs text-text-muted">
              {span && (
                <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                  <CalendarDays className="h-3 w-3" />
                  {span}
                </span>
              )}
              {a.cities.length > 0 && (
                <span className="inline-flex min-w-0 items-center gap-1" title={a.cities.join(', ')}>
                  <MapPin className="h-3 w-3 shrink-0" />
                  <span className="truncate">
                    {a.cities.slice(0, 2).join(', ')}
                    {a.cities.length > 2 && ` +${a.cities.length - 2}`}
                  </span>
                </span>
              )}
              {genre?.genres.length ? (
                <span className="inline-flex min-w-0 items-center gap-1" title={genreTitle(genre, isOwner)}>
                  <Tags className="h-3 w-3 shrink-0" />
                  <span className="truncate">{topStyles(genre).join(', ')}</span>
                </span>
              ) : null}
            </div>
          </div>
          <div className="shrink-0 text-right">
            <div className="poster-head text-3xl leading-none tracking-tight tabular-nums text-text">{a.events.length}</div>
            <div className="mt-1 ml-auto h-1.5 w-12 overflow-hidden bg-surface-3" aria-hidden="true">
              <div
                className={`h-full ${a.favourites > 0 ? 'bg-second' : 'bg-accent-fill'}`}
                style={{ width: `${barPct}%` }}
              />
            </div>
            <div className="mt-0.5 font-mono text-[10px] uppercase tracking-wider text-text-muted">
              {a.events.length === 1 ? 'time' : 'times'}
            </div>
          </div>
        </div>

        <ArtistYearPips artist={a} />

        {gaps.sinceLast !== undefined && (
          <p className="text-xs text-text-muted" title={gaps.dated < gaps.total ? `Based on the ${gaps.dated} of ${gaps.total} events dated to the day` : undefined}>
            Last seen {gaps.sinceLast === 0 ? 'today' : `${spanLabel(gaps.sinceLast)} ago`}
            {gaps.longest && <> · longest wait {spanLabel(gaps.longest.days)}</>}
          </p>
        )}

        {(a.headlined > 0 || a.supported > 0 || a.favourites > 0 || a.guestAt.length > 0) && (
          <div className="flex flex-wrap gap-1.5">
            {a.guestAt.length > 0 && (
              <span title={a.guestAt.map((g) => `During ${g.host}'s set`).join('\n')}>
                <UiPill>{a.guestAt.length === 1 ? 'Guest appearance' : `Guest appearance ×${a.guestAt.length}`}</UiPill>
              </span>
            )}
            {a.favourites > 0 && (
              <Pill
                icon={<Heart className="h-3 w-3 fill-current text-bad" />}
                text={a.favourites === 1 ? 'Favorite set' : `Favorite set ×${a.favourites}`}
                tone="bg-bad-soft text-text"
                title="Events where this was your favorite set"
              />
            )}
            {a.headlined > 0 && (
              <span title="Events where they were billed as headliner">
                <UiPill tone="highlight">
                  <Crown className="h-3 w-3" />
                  {a.headlined === 1 ? 'Headliner' : `Headliner ×${a.headlined}`}
                </UiPill>
              </span>
            )}
            {a.supported > 0 && (
              <span title="Events where they were billed as support">
                <UiPill tone="neutral">{a.supported === 1 ? 'Support' : `Support ×${a.supported}`}</UiPill>
              </span>
            )}
          </div>
        )}

        {orbits?.length && nameOf && onOpenOrbit ? (
          <div className="flex flex-wrap gap-1.5">
            <OrbitPill orbits={orbits} nameOf={nameOf} onOpen={onOpenOrbit} />
          </div>
        ) : null}

        <ul className="-mx-2 divide-y divide-line">
          {shown.map((e) => {
            const grp = formatGroupOf(e.editionFormat);
            return (
              <li key={e.id}>
                {/* The date gets its own line on a phone and a column wide enough for "May 15 – 17, 2026" above that. */}
                <button
                  onClick={() => onOpenEvent(e.id)}
                  className="group flex min-h-11 w-full flex-col gap-0.5 rounded-control px-2 py-1.5 text-left text-sm row-hover sm:min-h-9 sm:flex-row sm:items-center sm:gap-3"
                >
                  <span className="shrink-0 whitespace-nowrap font-mono text-xs tabular-nums text-text-muted sm:w-36">{shortWhen(e) ?? 'Date unknown'}</span>
                  <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-text group-hover:text-accent">
                    {grp && (
                      <span style={{ color: FORMAT_GROUP_COLOR[grp] }} className="inline-flex shrink-0 items-center">
                        <FormatPictograph group={grp} size={11} />
                      </span>
                    )}
                    <span className="truncate">
                      <EventTitle event={e} />
                      {e.venue && <span className="text-text-muted"> · {e.venue}</span>}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-4 text-xs">
          {a.events.length > SHOWN_EVENTS && (
            <button onClick={() => setOpen((o) => !o)} className="inline-flex min-h-11 items-center gap-1 text-text-muted hover:text-text sm:min-h-9">
              <ChevronDown className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} />
              {open ? 'Show fewer' : `${a.events.length - SHOWN_EVENTS} more`}
            </button>
          )}
          {a.events.length > 1 && (
            <button
              onClick={() => onOpenTable(`artist=${encodeURIComponent(a.key)}`)}
              className="inline-flex min-h-11 items-center gap-1 text-text-muted hover:text-accent sm:min-h-9"
            >
              <Table2 className="h-3 w-3" /> In the Table
            </button>
          )}
          {onManage && (() => {
            const artistId = a.events.flatMap((e) => e.seen).find((s) => s.key === a.key && s.artistId)?.artistId;
            const manageHref = artistId ? entityUrl('artist', artistId) : buildManageUrl({ scope: 'mine', kind: 'artist', q: a.name });
            return (
              <a
                href={manageHref}
                onClick={(e) => {
                  if (isModifiedClick(e)) return;
                  e.preventDefault();
                  onManage(a.key);
                }}
                className="inline-flex min-h-11 items-center gap-1 text-text-muted hover:text-accent sm:min-h-9"
              >
                <FolderCog className="h-3 w-3" /> In Manage
              </a>
            );
          })()}
        </div>
      </div>
    </Ledger.Row>
  );
};

// Everyone you've seen, from the acts you marked on each event, in groups you
// can scan: by how often, when you last or first saw them, or by name.
export const ArtistsView: React.FC<ArtistsViewProps> = ({
  events,
  initialGenre,
  onInitialGenreConsumed,
  onOpenEvent,
  onOpenTable,
  onManage,
}) => {
  const toast = useToast();
  const initialUrl = useMemo(
    () => (typeof window !== 'undefined' ? parseArtistPosterUrl(window.location.search) : {}),
    [],
  );
  const [filter, setFilter] = useState(() => initialUrl.q ?? '');
  const [sort, setSortState] = useState<ArtistSort>(() => initialUrl.sort ?? readSort());
  const setSort = (s: ArtistSort) => {
    setSortState(s);
    remember(SORT_KEY, s);
  };
  const [density, setDensityState] = useState<Density>(() => initialUrl.mode ?? readDensity());
  const setDensity = (d: Density) => {
    setDensityState(d);
    remember(VIEW_KEY, d);
  };
  const [posterTheme, setPosterThemeState] = useState<ArtistPosterThemeId>(() => initialUrl.theme ?? readPosterTheme());
  const setPosterTheme = (t: ArtistPosterThemeId) => {
    setPosterThemeState(t);
    remember(POSTER_THEME_KEY, t);
  };
  const [posterPressId, setPosterPressState] = useState<PosterPressId>(() => initialUrl.press ?? readPosterPress());
  const setPosterPress = (p: PosterPressId) => {
    setPosterPressState(p);
    remember(POSTER_PRESS_KEY, p);
  };
  const posterPress = useMemo(() => pressById(posterPressId), [posterPressId]);
  const [exporting, setExporting] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const artists = useMemo(() => artistSummaries(events, { guests: true }), [events]);
  const portraits = useMemberPortraits(artists.length);
  // Genres are optional: without them (or before 0013 is applied) the view is unchanged.
  const [genreData, setGenreData] = useState<Pick<GenresList, 'genres' | 'vocabulary' | 'map'> | null>(null);
  useEffect(() => {
    genresApi
      .list()
      .then((r) => setGenreData({ genres: r.genres, vocabulary: r.vocabulary, map: r.map }))
      .catch(() => setGenreData(null));
  }, []);
  const vocabulary = genreData?.vocabulary;
  // Orbits are optional too: on a failure, or with none, nothing new shows.
  const [orbits, setOrbits] = useState<ArtistOrbit[]>([]);
  useEffect(() => {
    orbitsApi
      .list()
      .then((r) => setOrbits(Array.isArray(r) ? r : []))
      .catch(() => setOrbits([]));
  }, []);
  const [openOrbit, setOpenOrbit] = useState<ArtistOrbit | null>(null);
  // The artist page rides on the address hash (#artist=<key>), so Back closes it and a reload keeps it open.
  const [openArtistKey, setOpenArtistKey] = useState<string | null>(() =>
    typeof window !== 'undefined' ? artistKeyFromHash(window.location.hash) : null,
  );
  const pushedArtist = React.useRef(false);
  useEffect(() => {
    const sync = () => setOpenArtistKey(artistKeyFromHash(window.location.hash));
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);
  const openArtist = (key: string) => {
    window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${artistHash(key)}`);
    pushedArtist.current = true;
    setOpenArtistKey(key);
  };
  const closeArtist = React.useCallback(() => {
    setOpenArtistKey(null);
    if (pushedArtist.current) {
      pushedArtist.current = false;
      window.history.back();
    } else if (artistKeyFromHash(window.location.hash)) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }
  }, []);
  const openEventFromArtist = (id: string) => {
    // Leave the artist page out of history so Back from the event returns to the list.
    pushedArtist.current = false;
    setOpenArtistKey(null);
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    onOpenEvent(id);
  };
  const nameByKey = useMemo(() => new Map(artists.map((a) => [a.key, a.name])), [artists]);
  const nameOf = (key: string) => nameByKey.get(key) ?? key;
  const seenKeys = useMemo(() => new Set(artists.map((a) => a.key)), [artists]);
  const orbitsByKey = useMemo(() => {
    const map = new Map<string, ArtistOrbit[]>();
    for (const o of orbits) for (const m of o.members) map.set(m.artistKey, [...(map.get(m.artistKey) ?? []), o]);
    return map;
  }, [orbits]);
  const genres = useMemo(
    () => genresByArtist(genreData?.genres ?? [], genreData?.vocabulary, genreData?.map),
    [genreData],
  );
  const parents = useMemo(
    () => [...new Set(artists.flatMap((a) => (genres.get(a.key)?.genres ?? []).map((g) => shareGroup(g))))].sort(),
    [artists, genres],
  );
  // The top-level groups are already families when the taxonomy is in use; list only the rest.
  const families = useMemo(
    () =>
      [...new Set(artists.flatMap((a) => (genres.get(a.key)?.genres ?? []).flatMap((g) => (g.family ? [g.family] : []))))]
        .filter((f) => !parents.includes(f))
        .sort(),
    [artists, genres, parents],
  );
  // Umbrellas that at least one artist here falls under; picking one shows the
  // artists with it or any genre under it. Pills still show only their own genres.
  const umbrellas = useMemo(
    () =>
      [...umbrellaNames(vocabulary)]
        .filter(([key]) => artists.some((a) => hasGenreUnder(genres.get(a.key), key, vocabulary)))
        .sort((a, b) => a[1].localeCompare(b[1])),
    [artists, genres, vocabulary],
  );
  const styles = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of artists) {
      for (const x of genres.get(a.key)?.genres ?? []) {
        const k = genreKey(x.style);
        if (k && !map.has(k)) map.set(k, x.style);
      }
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [artists, genres]);
  const [genre, setGenre] = useState(() => initialGenre ?? initialUrl.genre ?? '');
  useEffect(() => {
    if (!initialGenre) return;
    setGenre(initialGenre);
    onInitialGenreConsumed?.();
  }, [initialGenre, onInitialGenreConsumed]);
  // Keep URL query params synced on ?view=artists so every configuration is bookmarkable and shareable.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const current = new URLSearchParams(window.location.search);
    if (current.get('view') !== 'artists') return;
    const nextParams = new URLSearchParams();
    nextParams.set('view', 'artists');
    if (density !== 'detailed') nextParams.set('mode', density);
    if (density === 'photos' && posterTheme !== 'editorial') nextParams.set('theme', posterTheme);
    if (density === 'photos' && posterPressId !== 'stubsets_native') nextParams.set('press', posterPressId);
    if (sort !== 'most') nextParams.set('sort', sort);
    if (genre) nextParams.set('genre', genre);
    const trimmed = filter.trim();
    if (trimmed) nextParams.set('q', trimmed);
    const nextSearch = `?${nextParams.toString()}`;
    if (window.location.search !== nextSearch) {
      window.history.replaceState(null, '', `${window.location.pathname}${nextSearch}${window.location.hash}`);
    }
  }, [density, posterTheme, posterPressId, sort, genre, filter]);
  const q = filter.trim().toLowerCase();
  const groups = useMemo(
    () =>
      groupArtists(
        artists.filter(
          (a) =>
            (!q || a.name.toLowerCase().includes(q)) &&
            (!genre || matchesGenre(genres.get(a.key), genre, vocabulary)),
        ),
        sort,
      ),
    [artists, q, sort, genre, genres, vocabulary],
  );
  // Photos view now respects the active sort, genre, and search query.
  const ranked = useMemo(() => (density === 'photos' ? groups.flatMap((g) => g.artists) : []), [density, groups]);
  const activeGenreLabel = useMemo(() => (genre ? genreLabel(genre, umbrellas, styles) : ''), [genre, umbrellas, styles]);
  const jumps = useMemo(() => (density === 'photos' ? [] : jumpTargets(groups, sort)), [density, groups, sort]);
  const handleSharePoster = async () => {
    const query = serializeArtistPosterParams(
      { theme: posterTheme, press: posterPressId, sort, genre, q: filter },
      { alwaysIncludeStyle: true },
    );
    let url = `${window.location.origin}${window.location.pathname}?view=artists&mode=photos&${query}`;
    let isPublic = false;
    try {
      const active = await shareApi.status();
      const base = active ? readSavedPublicShareUrl(active.id) : null;
      if (base) {
        url = `${base}/artists?${query}`;
        isPublic = true;
      }
    } catch {
      // Fall back to in-app URL when share status is unavailable (e.g., sample mode).
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
      toast({
        message: isPublic
          ? 'Public poster link copied'
          : 'View link copied — turn on Share > Public Link to share outside your account',
      });
    } catch {
      toast({ message: url });
    }
  };
  const handleExportPoster = async () => {
    if (!ranked.length || exporting) return;
    setExporting(true);
    try {
      const count = artistPosterCount(posterTheme, ranked.length);
      const shown = ranked.slice(0, count);
      const first = Math.min(...ranked.flatMap((a) => (a.firstYear ? [a.firstYear] : [])));
      const last = Math.max(...ranked.flatMap((a) => (a.lastYear ? [a.lastYear] : [])));
      const yearSpan = Number.isFinite(first) && Number.isFinite(last) ? (first === last ? String(first) : `${first}–${last}`) : undefined;
      const filename = await downloadArtistPosterPng({
        theme: posterTheme,
        press: posterPress,
        sort,
        genreLabel: activeGenreLabel || undefined,
        searchQuery: filter.trim() || undefined,
        totalMatching: ranked.length,
        yearSpan,
        tiles: shown.map((a, i) => {
          const resolved = resolveArtistPortraits({ key: a.key, name: a.name }, portraits, { size: 256 });
          const item = resolved.mode === 'single' ? resolved.items[0] : undefined;
          const isBig =
            (posterTheme === 'swiss' && i < 2) ||
            (posterTheme === 'zine' && i < 2) ||
            (posterTheme === 'riso' && i < 2) ||
            ((posterTheme === 'editorial' || posterTheme === 'club') && i < 3);
          const subtitle =
            sort === 'recent' && a.lastYear
              ? `LAST ${a.lastYear}`
              : sort === 'first' && a.firstYear
                ? `FIRST ${a.firstYear}`
                : a.firstYear && a.lastYear
                  ? a.firstYear === a.lastYear
                    ? String(a.firstYear)
                    : `${a.firstYear}–${a.lastYear}`
                  : undefined;
          const g = genres.get(a.key);
          return {
            rank: i + 1,
            name: a.name,
            times: a.events.length,
            subtitle,
            genre: g?.genres.length ? topStyles(g, 1)[0] : undefined,
            imageUrl: item?.urlLg ?? (isBig ? undefined : item?.url),
            initials: item?.initials ?? a.name.charAt(0).toUpperCase(),
            hue: item?.hue ?? 260,
          };
        }),
      });
      toast({ message: `Saved ${filename}` });
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : 'Could not export poster PNG' });
    } finally {
      setExporting(false);
    }
  };
  // The page header is sticky; the jump bar and group headings sit just under it.
  const [headerHeight, setHeaderHeight] = useState(56);
  useEffect(() => {
    const h = document.querySelector('header');
    if (!h) return;
    const measure = () => setHeaderHeight(h.getBoundingClientRect().height);
    measure();
    const o = new ResizeObserver(measure);
    o.observe(h);
    return () => o.disconnect();
  }, []);
  const barHeight = jumps.length ? 40 : 0;
  // The group whose heading has scrolled under the bars, for the bar's highlight.
  const [current, setCurrent] = useState<string | null>(null);
  useEffect(() => {
    if (!jumps.length) return;
    const onScroll = () => {
      let at: string | null = null;
      for (const g of groups) {
        const el = document.getElementById(groupId(g.label));
        if (el && el.getBoundingClientRect().top <= headerHeight + barHeight + 8) at = g.label;
      }
      setCurrent(at);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [groups, jumps.length, headerHeight, barHeight]);
  const jumpTo = (group: string) =>
    document.getElementById(groupId(group))?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });

  const repeat = artists.filter((a) => a.events.length > 1).length;
  const favourites = artists.filter((a) => a.favourites > 0).length;
  const maxSeen = useMemo(() => Math.max(1, ...ranked.map((a) => a.events.length)), [ranked]);

  if (!artists.length) {
    return (
      <p className="rounded-card border border-dashed border-line-strong p-6 text-center text-sm text-text-muted">
        Nobody yet. Open an event and add who you saw, or find its lineup and tick them.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3 pt-2 sm:gap-4">
        {[
          [artists.length, artists.length === 1 ? 'Artist' : 'Artists'],
          [repeat, 'Seen more than once'],
          [favourites, 'Favorite sets'],
        ].map(([value, label], i) => (
          <PostIt key={label} tilt={NOTE_TILTS[i]} tone={NOTE_TONES[i]} delay={i * 0.06} className="h-full min-w-0 !px-3 !py-4 sm:!px-4">
            <div className="poster-head text-3xl leading-none tabular-nums sm:text-4xl">{value}</div>
            <div className="mt-1 font-mono text-xs [overflow-wrap:anywhere]">{label}</div>
          </PostIt>
        ))}
      </div>

      {/* On a phone the order switch takes its own row under search and the view switch. */}
      <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
        <label className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={`Search ${artists.length} artists`}
            className="min-h-11 w-full rounded-control border border-line-strong bg-surface-1 py-2 pl-9 pr-4 text-sm text-text placeholder:text-text-faint focus:border-accent focus:outline-none sm:min-h-9"
          />
        </label>
        {(parents.length > 0 || families.length > 0 || umbrellas.length > 0 || styles.length > 0) && (
          <span className="relative inline-flex shrink-0 items-center">
            <select
              value={genre}
              onChange={(e) => setGenre(e.target.value)}
              aria-label="Genre"
              className="min-h-11 max-w-[10.5rem] appearance-none cursor-pointer truncate rounded-control border border-line-strong bg-surface-1 py-2 pl-3 pr-7 text-sm text-text focus:border-accent focus:outline-none sm:min-h-9"
            >
              <option value="">All genres</option>
              {parents.map((p) => (
                <option key={p} value={GROUP + p}>
                  {p}
                </option>
              ))}
              {families.length > 0 && (
                <optgroup label="Families">
                  {families.map((f) => (
                    <option key={f} value={FAMILY + f}>
                      {f}
                    </option>
                  ))}
                </optgroup>
              )}
              {umbrellas.length > 0 && (
                <optgroup label="Including related genres">
                  {umbrellas.map(([key, name]) => (
                    <option key={key} value={UMBRELLA + key}>
                      {name}
                    </option>
                  ))}
                </optgroup>
              )}
              {styles.length > 0 && (
                <optgroup label="Styles">
                  {styles.map(([key, name]) => (
                    <option key={key} value={STYLE + key}>
                      {name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
          </span>
        )}
        <MenuButton
          label="Order"
          value={sort}
          onChange={setSort}
          options={ARTIST_SORTS.map((s) => ({ value: s.value, label: s.label }))}
          className="shrink-0 [&>button]:border-line-strong"
        />
        <Segmented
          label="View"
          value={density}
          onChange={setDensity}
          iconOnly
          className="shrink-0 flex-nowrap!"
          options={[
            { value: 'compact', label: 'Compact', icon: List },
            { value: 'detailed', label: 'Detailed', icon: LayoutList },
            { value: 'photos', label: 'Photos', icon: Images },
          ]}
        />
      </div>

      {jumps.length > 0 && groups.length > 0 && (
        <nav
          aria-label="Jump to"
          style={{ top: headerHeight }}
          className="sticky z-20 -mx-4 flex h-11 items-center gap-0.5 overflow-x-auto bg-page px-4 [scrollbar-width:none]"
        >
          {jumps.map((j) => (
            <button
              key={j.label}
              disabled={!j.group}
              onClick={() => j.group && jumpTo(j.group)}
              className={`min-h-9 shrink-0 rounded-control py-1 font-mono text-xs font-semibold tabular-nums ${
                sort === 'az' ? 'min-w-0 flex-1 px-0 sm:min-w-[1.5rem] sm:flex-none sm:px-1.5' : 'px-2.5'
              } ${
                !j.group
                  ? 'text-text-faint'
                  : j.group === current
                    ? 'bg-accent-fill text-on-accent'
                    : 'text-text-muted hover:bg-surface-2 hover:text-text'
              }`}
            >
              {j.label}
            </button>
          ))}
        </nav>
      )}

      {density === 'photos' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-line bg-surface-1 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="relative inline-flex shrink-0 items-center">
              <select
                value={posterTheme}
                onChange={(e) => setPosterTheme(parseArtistPosterTheme(e.target.value))}
                aria-label="Poster theme"
                className="min-h-11 appearance-none cursor-pointer rounded-control border border-line-strong bg-surface-2 py-1.5 pl-3 pr-7 text-xs font-medium text-text focus:border-accent focus:outline-none sm:min-h-8"
              >
                {ARTIST_POSTER_THEMES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
            </span>

            <div role="radiogroup" aria-label="Poster press" className="flex flex-wrap items-center gap-1">
              {POSTER_PRESSES.map((pr) => {
                const active = pr.id === posterPressId;
                return (
                  <button
                    key={pr.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    title={pr.label}
                    onClick={() => setPosterPress(pr.id)}
                    className={`inline-flex min-h-9 items-center gap-1.5 rounded-control border px-2 py-1 text-xs transition-colors sm:min-h-8 ${
                      active
                        ? 'border-accent bg-accent-tint font-medium text-text'
                        : 'border-line bg-surface-2 text-text-muted hover:border-line-strong hover:text-text'
                    }`}
                  >
                    <span className="inline-flex items-center -space-x-1" aria-hidden="true">
                      <span className="h-2.5 w-2.5 rounded-full border border-black/30" style={{ background: pr.paper }} />
                      <span className="h-2.5 w-2.5 rounded-full border border-black/30" style={{ background: pr.spot1 }} />
                      <span className="h-2.5 w-2.5 rounded-full border border-black/30" style={{ background: pr.spot2 }} />
                    </span>
                    <span className="hidden md:inline">{pr.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <Button onClick={() => void handleSharePoster()} className="min-h-9 px-2.5 py-1.5 text-xs sm:min-h-8">
              {copiedLink ? <Check className="h-3.5 w-3.5 text-good" /> : <Link2 className="h-3.5 w-3.5" />}
              {copiedLink ? 'Copied' : 'Share link'}
            </Button>
            <Button
              variant="primary"
              disabled={!ranked.length || exporting}
              onClick={() => void handleExportPoster()}
              className="min-h-9 px-2.5 py-1.5 text-xs sm:min-h-8"
            >
              <Download className="h-3.5 w-3.5" />
              {exporting ? 'Exporting…' : 'Export PNG'}
            </Button>
          </div>
        </div>
      )}

      {groups.length === 0 ? (
        <p className="rounded-card border border-dashed border-line-strong p-6 text-center text-sm text-text-muted">
          No artist matches{filter ? ` “${filter}”` : ''}{genre ? ` in ${activeGenreLabel}` : ''}.
        </p>
      ) : density === 'photos' ? (
        <RankingTiles
          artists={ranked}
          totalMatching={ranked.length}
          sort={sort}
          genreLabel={activeGenreLabel}
          searchQuery={filter.trim()}
          theme={posterTheme}
          press={posterPress}
          portraits={portraits}
          genres={genres}
          onOpenArtist={openArtist}
        />
      ) : (
        groups.map((g) => (
          <section key={g.label} id={groupId(g.label)} style={{ scrollMarginTop: headerHeight + barHeight }}>
            <StubHeader title={<h2 className="m-0 inline font-normal">{g.label}</h2>} segments={[{ k: 'ARTISTS', v: g.artists.length }]}>
              <Ledger bare>
                {g.artists.map((a) =>
                  density === 'compact' ? (
                    <ArtistRow key={a.key} artist={a} maxSeen={maxSeen} genre={genres.get(a.key)} portraits={portraits} onOpenEvent={onOpenEvent} onOpenTable={onOpenTable} onManage={onManage} orbits={orbitsByKey.get(a.key)} nameOf={nameOf} onOpenOrbit={setOpenOrbit} onOpenArtist={openArtist} />
                  ) : (
                    <ArtistCard key={a.key} artist={a} maxSeen={maxSeen} genre={genres.get(a.key)} portraits={portraits} onOpenEvent={onOpenEvent} onOpenTable={onOpenTable} onManage={onManage} orbits={orbitsByKey.get(a.key)} nameOf={nameOf} onOpenOrbit={setOpenOrbit} onOpenArtist={openArtist} />
                  ),
                )}
              </Ledger>
            </StubHeader>
          </section>
        ))
      )}

      {openArtistKey && (() => {
        const artist = artists.find((x) => x.key === openArtistKey);
        if (!artist) return null;
        const g = genres.get(artist.key);
        const own = orbitsByKey.get(artist.key);
        return (
          <ArtistPage
            artist={artist}
            portraits={portraits}
            onOpenEvent={openEventFromArtist}
            onClose={closeArtist}
            extras={
              g?.genres.length || own?.length ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {(g ? topStyles(g) : []).map((style) => (
                    <UiPill key={style} tone="neutral">
                      {style}
                    </UiPill>
                  ))}
                  {own?.length ? <OrbitPill orbits={own} nameOf={nameOf} onOpen={setOpenOrbit} /> : null}
                </div>
              ) : null
            }
          />
        );
      })()}

      {openOrbit && (
        <OrbitSheet
          orbit={openOrbit}
          nameOf={nameOf}
          seen={seenKeys}
          events={events}
          onOpenEvent={onOpenEvent}
          onClose={() => setOpenOrbit(null)}
        />
      )}
    </div>
  );
};

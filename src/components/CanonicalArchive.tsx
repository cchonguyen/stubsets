import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import {
  canonicalApi,
  CanonicalChangeRow,
  entitiesApi,
  FIELD_SOURCE_LABELS,
  inboxApi,
  lineupApi,
  sharedCanonicalArtistsOnce,
  type ArtistPortrait,
  type CanonicalArtistSummary,
  type LineupStatus,
  type LoggedEvent,
  LookupJob,
  type PortraitHealthCounts,
  SOURCE_LABELS,
  UndoConflictError,
} from '../services/lineupApi';
import { reviewSubjectFromEdition } from '../services/reviewRows';
import type { Edition, EditionPerformance, EditionWeekend, SeriesKind, SeriesSummary } from '../server/lineup/types';
import type { DetailCandidate, EventDetails } from '../server/events/types';
import type { ArtistAppearance, CanonicalArtistRecord } from '../server/entities/canonicalManage';
import { sameCountry } from '../server/events/regions';
import { normalizeName } from '../server/lineup/normalizeName';
import { isEligibleStandaloneConcert, suggestEditionHeadlinersClient } from '../services/headlinerSuggest';
import { emptyPlaceFields, type VenueLocation } from '../server/canon/venueLocation';
import { CanonicalArtistEntry, ORIGIN_LABEL, type SavedChange } from './CanonicalArtistEntry';
import { CheckDetails, type Suggestion } from './CheckDetails';
import { LineupReview } from './LineupReview';
import { SameArtistPanel } from './SameArtistPanel';
import { usePlaceAutofill } from './PlaceFields';
import { SuggestInput } from './SuggestInput';
import { pastArtistNames, shortDateRange, weatherLine, weekendLabel } from '../services/format';
import { buildPastPlaces, cityPickPatch, formatPlaceLabel } from '../services/placeAutofill';
import { seedMultiWeekends } from '../services/weekends';
import { tourNightName } from '../server/tours/nightName';
import { Button } from './ui/Button';
import { Callout } from './ui/Callout';
import { Equalizer } from './ui/Equalizer';
import { HintPill, type HintTone } from './ui/HintPill';
import { Ledger } from './ui/Ledger';
import { Notice } from './ui/Notice';
import { Pill } from './ui/Pill';
import { Segmented } from './ui/Segmented';
import { VersionPicker } from './ui/VersionPicker';
import { PasteSetTimes } from './PasteSetTimes';
import { GenresPanel } from './GenresPanel';
import {
  brandUrl,
  buildManageUrl,
  canonicalArtistUrl,
  editionUrl,
  isModifiedClick,
  parseManageParams,
  rememberManageSearch,
  seriesUrl,
} from '../services/manageNav';
import { useKeptScroll } from './useKeptScroll';
import { ManageList } from './manage/ManageList';
import type { ToolbarAction } from './manage/ManageToolbar';
import { ManagePanel } from './manage/ManagePanel';
import { clampPage, letterPages, pageSlice, sortItems, type ListItem, type SortKey } from '../services/manageList';
import { RecordLink } from './manage/RecordLink';
import {
  PORTRAIT_FILTER_OPTIONS,
  editionStatusWords,
  field,
  messageOf,
  openEditionLink,
  useCanonicalArtistLookup,
  type ArchiveSection,
  type EditionStatus,
  type PortraitFilter,
} from './archive/types';
import { ArchiveBrands } from './archive/ArchiveBrands';
import { ArchiveSeries } from './archive/ArchiveSeries';
import { ArchiveEditions } from './archive/ArchiveEditionsList';

// Global Archive (owner only). Each section is one body rendered by ManageView:
// Artists, Series, Brands, Genres, Editions & Lineups, Lookups, Changes. Counts only; no member names. Never writes a personal log.
// The search box and the edition status filter live in ManageView and arrive as props.

export type { ArchiveSection, EditionStatus, PortraitFilter };
export { editionStatusWords };

const thumbHue = (key: string) => [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const thumbInitials = (name: string) =>
  name
    .replace(/^the\s+/i, '')
    .split(/[\s&+]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0] ?? '')
    .join('')
    .toUpperCase() || '?';

const ArtistThumb: React.FC<{ artistKey: string; name: string; portraitKey?: string }> = ({ artistKey, name, portraitKey }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [portraitKey]);
  if (portraitKey && !failed) {
    return (
      <span className="h-7 w-7 shrink-0 overflow-hidden rounded-full border border-line bg-surface-3">
        <img
          src={`/portraits/${portraitKey}`}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover object-[50%_20%]"
          onError={() => setFailed(true)}
        />
      </span>
    );
  }
  return (
    <span
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line text-[11px] font-semibold text-white/95"
      style={{ backgroundColor: `hsl(${thumbHue(artistKey)} 45% 32%)` }}
      aria-hidden="true"
    >
      {thumbInitials(name)}
    </span>
  );
};

// Lookup queue status words.
const STATUS_WORDS: Record<LookupJob['status'], string> = {
  queued: 'Queued',
  running: 'Fetching',
  waiting_quota: 'Waiting for quota',
  needs_review: 'Ready to review',
  no_data: 'No lineup found',
  confirmed: 'Saved to the archive',
  failed: 'Failed',
  dismissed: 'Dismissed',
};
const STATUS_HINT: Record<LookupJob['status'], HintTone> = {
  queued: 'busy',
  running: 'busy',
  waiting_quota: 'needs',
  needs_review: 'needs',
  no_data: 'info',
  confirmed: 'done',
  failed: 'needs',
  dismissed: 'info',
};
const isActive = (j: LookupJob) => j.status === 'queued' || j.status === 'running' || j.status === 'waiting_quota';
const isDone = (j: LookupJob) => j.status === 'confirmed' || j.status === 'failed' || j.status === 'no_data';
// Retry runs the job again now (POST /api/lookups/:id/run).
const canRetry = (j: LookupJob) => j.status === 'waiting_quota' || j.status === 'no_data' || j.status === 'failed';
type LookupFilter = 'all' | 'review' | 'active' | 'done';

export const CanonicalArchive: React.FC<{
  section: ArchiveSection;
  query: string;
  status: EditionStatus;
  events: LoggedEvent[];
  initialPortraitFilter?: PortraitFilter;
  onEventsChanged?: () => void;
  onArtistsLoaded?: (artists: CanonicalArtistSummary[]) => void;
  sort?: SortKey;
  onActions?: (a: { primary?: ToolbarAction; more?: ToolbarAction[] }) => void;
}> = ({
  section,
  query,
  status,
  events,
  initialPortraitFilter,
  onEventsChanged,
  onArtistsLoaded,
  sort,
  onActions,
}) => {
  if (section === 'lookups') return <ArchiveLookups onEventsChanged={onEventsChanged} artistNames={pastArtistNames(events)} />;
  if (section === 'changes') return <ArchiveChanges />;
  if (section === 'series') return <ArchiveSeries query={query} sort={sort} onActions={onActions} />;
  if (section === 'brands') return <ArchiveBrands query={query} sort={sort} />;
  if (section === 'genres') return <GenresPanel query={query} events={events} sort={sort} onActions={onActions} />;
  if (section === 'editions') {
    return (
      <ArchiveEditions
        query={query}
        status={status}
        onEventsChanged={onEventsChanged}
        sort={sort}
        artistNames={pastArtistNames(events)}
        renderEditionDetail={({ edition, onEditLineup, onFactsSaved, onStartMerge }) => (
          <EditionDetail
            edition={edition}
            onEditLineup={onEditLineup}
            onFactsSaved={onFactsSaved}
            onStartMerge={onStartMerge}
          />
        )}
      />
    );
  }
  if (section === 'photos') return <ArchiveArtists query={query} mode="photos" initialPortraitFilter={initialPortraitFilter} sort={sort} onArtistsLoaded={onArtistsLoaded} />;
  if (section === 'lookalikes') return <ArchiveLookalikes />;
  return <ArchiveArtists query={query} mode="all" initialPortraitFilter={initialPortraitFilter} sort={sort} onArtistsLoaded={onArtistsLoaded} />;
};

// Manage > Artists > Look-alikes: the same-artist review and the cleanup CSV.
const ArchiveLookalikes: React.FC = () => (
  <section className="space-y-4">
    <SameArtistPanel onChanged={() => undefined} />
  </section>
);

// An artist row on the list kit: the name sorts and pages it, the summary is what it shows.
type ArtistRow = ListItem & { artist: CanonicalArtistSummary };

// Recompute portrait health counts in memory after a single-artist portrait edit
// so Manage > Artists does not reload all artists and performances on every edit.
function portraitHealthFromArtists(list: CanonicalArtistSummary[]): PortraitHealthCounts {
  const counts: PortraitHealthCounts = {
    eligibleWithMbid: 0,
    ready: 0,
    missing: 0,
    failed: 0,
    suppressed: 0,
    manual: 0,
    unfetched: 0,
  };
  for (const a of list) {
    const p = a.portrait;
    if (p) {
      if (p.portraitStatus === 'ready') counts.ready++;
      else if (p.portraitStatus === 'missing') counts.missing++;
      else if (p.portraitStatus === 'failed') counts.failed++;
      else if (p.portraitStatus === 'suppressed') counts.suppressed++;
      if (p.portraitSource === 'manual') counts.manual++;
    }
    if (a.mbid) {
      counts.eligibleWithMbid++;
      if (!p) counts.unfetched++;
    }
  }
  return counts;
}

const ArchiveArtists: React.FC<{
  query: string;
  mode: 'all' | 'photos';
  initialPortraitFilter?: PortraitFilter;
  sort?: SortKey;
  onArtistsLoaded?: (artists: CanonicalArtistSummary[]) => void;
}> = ({
  query,
  mode,
  initialPortraitFilter,
  sort = 'az',
  onArtistsLoaded,
}) => {
  const [artists, setArtists] = useState<CanonicalArtistSummary[] | null>(null);
  const artistsRef = useRef<CanonicalArtistSummary[] | null>(null);
  artistsRef.current = artists;
  const [portraitHealth, setPortraitHealth] = useState<PortraitHealthCounts | null>(null);
  // "All" always shows every artist; "Needs a photo" starts on missing portraits.
  const [portraitFilter, setPortraitFilter] = useState<PortraitFilter>(
    mode === 'photos' ? (initialPortraitFilter ?? 'missing') : 'all',
  );
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [query, sort, portraitFilter]);
  const [detail, setDetail] = useState<{
    artist: CanonicalArtistRecord;
    appearances: ArtistAppearance[];
    portrait: ArtistPortrait | null;
    tours?: Array<{ slug: string; name: string; kind?: SeriesKind; qualifier?: string }>;
    brands?: Array<{ id: string; name: string }>;
  } | null>(null);
  const detailRef = useRef<typeof detail>(null);
  detailRef.current = detail;
  // The last saved change, with its Undo (the history entry's id).
  const [notice, setNotice] = useState<{ text: string; undo?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode === 'photos' && initialPortraitFilter) setPortraitFilter(initialPortraitFilter);
  }, [mode, initialPortraitFilter]);

  const loadList = useCallback(
    () =>
      canonicalApi
        .artists()
        .then((r) => {
          setArtists(r.artists);
          setPortraitHealth(r.portraitHealth ?? null);
          onArtistsLoaded?.(r.artists);
        })
        .catch((err) => setError(messageOf(err))),
    [onArtistsLoaded],
  );
  useEffect(() => {
    void loadList();
  }, [loadList]);

  const openArtist = useCallback(async (key: string) => {
    setError(null);
    try {
      const r = await canonicalApi.artist(key);
      setDetail({ artist: r.artist, appearances: r.appearances, portrait: r.portrait ?? null });
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  const handlePortraitUpdated = useCallback(
    (artistKey: string, next: ArtistPortrait | null) => {
      setDetail((prev) => (prev && prev.artist.key === artistKey ? { ...prev, portrait: next } : prev));
      const current = artistsRef.current;
      if (!current) return;
      const updated = current.map((a) => {
        if (a.key !== artistKey) return a;
        if (!next) {
          const { portrait: _drop, ...rest } = a;
          return rest;
        }
        return {
          ...a,
          portrait: {
            portraitStatus: next.portraitStatus,
            ...(next.portraitSource ? { portraitSource: next.portraitSource } : {}),
            ...(next.portraitKey ? { portraitKey: next.portraitKey } : {}),
            ...(next.portraitKey96 ? { portraitKey96: next.portraitKey96 } : {}),
            portraitLocked: next.portraitLocked,
            ...(next.portraitError ? { portraitError: next.portraitError } : {}),
          },
        };
      });
      setArtists(updated);
      setPortraitHealth(portraitHealthFromArtists(updated));
    },
    [],
  );

  const handleBackToArtists = useCallback(() => {
    if (typeof window !== 'undefined' && window.history.state?.fromManageList) {
      window.history.back();
    } else {
      const url = buildManageUrl(
        { scope: 'archive', section: 'artists', q: query || undefined },
        typeof window !== 'undefined' ? window.location.pathname : '/app',
      );
      window.history.replaceState(null, '', url);
      rememberManageSearch(new URL(url, window.location.origin).search);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  }, [query]);

  useEffect(() => {
    const syncFromUrl = () => {
      const params = parseManageParams(window.location.search);
      if (params.artist) {
        if (detailRef.current?.artist.key !== params.artist) {
          void openArtist(params.artist);
        }
      } else if (detailRef.current) {
        setDetail(null);
      }
    };
    syncFromUrl();
    window.addEventListener('popstate', syncFromUrl);
    return () => window.removeEventListener('popstate', syncFromUrl);
  }, [openArtist]);

  // A saved change: show it with Undo, then the artist where it now is (the list after a merge).
  const changed = async (entry: SavedChange, key: string | null) => {
    setNotice({ text: `${entry.summary}.`, undo: entry.id });
    await loadList();
    if (key === null) {
      handleBackToArtists();
    } else {
      const url = canonicalArtistUrl(key, { q: query || undefined });
      window.history.replaceState({ fromManageList: window.history.state?.fromManageList }, '', url);
      rememberManageSearch(new URL(url, window.location.origin).search);
      await openArtist(key);
    }
  };

  const undo = async (id: string) => {
    setBusy(true);
    try {
      const r = await entitiesApi.undo(id);
      setNotice({ text: `Undid: ${r.entry.summary}.` });
      handleBackToArtists();
      await loadList();
    } catch (err) {
      setNotice({ text: messageOf(err) });
    } finally {
      setBusy(false);
    }
  };

  const noticeLine = notice && (
    <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-text-muted">
      {notice.text}
      {notice.undo && (
        <button onClick={() => void undo(notice.undo!)} disabled={busy} className="min-h-11 rounded-control px-1.5 text-accent hover:underline disabled:opacity-40 sm:min-h-9">
          Undo
        </button>
      )}
    </p>
  );

  useKeptScroll('archive:artists', !detail, artists !== null);

  const noMbidCount = useMemo(() => (artists ?? []).filter((a) => !a.mbid).length, [artists]);

  const q = query.trim().toLowerCase();
  const matchesPortraitFilter = (a: CanonicalArtistSummary): boolean => {
    if (portraitFilter === 'all') return true;
    if (portraitFilter === 'ready') return a.portrait?.portraitStatus === 'ready';
    if (portraitFilter === 'missing') return a.portrait?.portraitStatus === 'missing' || (Boolean(a.mbid) && !a.portrait);
    if (portraitFilter === 'failed') return a.portrait?.portraitStatus === 'failed';
    if (portraitFilter === 'manual') return a.portrait?.portraitSource === 'manual';
    if (portraitFilter === 'suppressed') return a.portrait?.portraitStatus === 'suppressed';
    if (portraitFilter === 'no_mbid') return !a.mbid;
    return true;
  };
  const shown = (artists ?? []).filter(
    (a) =>
      matchesPortraitFilter(a) &&
      (!q || a.name.toLowerCase().includes(q) || a.key.includes(q) || a.akas.some((k) => k.includes(q))),
  );

  const rowItems: ArtistRow[] = shown.map((a) => ({ id: a.key, name: a.name, count: a.editionsCount, artist: a }));
  const sorted = sortItems<ArtistRow>(rowItems, sort);
  const pageNow = clampPage(page, sorted.length);
  const rows = pageSlice(sorted, pageNow);
  const letters = sort === 'az' || sort === 'za' ? letterPages(sorted) : undefined;
  const emptyLine =
    artists && artists.length === 0 ? 'No artists yet.' : q ? `No artist matches "${query}".` : 'No artists match this portrait filter.';

  return (
    <section className="space-y-3">
      {mode === 'photos' && portraitHealth && (
        <div className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-mono text-xs tabular-nums text-text-muted">
              {portraitHealth.ready} ready · {portraitHealth.missing} missing · {portraitHealth.failed} failed ·{' '}
              {portraitHealth.manual} manual · {portraitHealth.suppressed} suppressed · {noMbidCount} no MBID
              {portraitHealth.unfetched > 0 ? ` · ${portraitHealth.unfetched} unfetched` : ''}
            </p>
          </div>
          <Segmented
            compact
            label="Portrait status filter"
            options={PORTRAIT_FILTER_OPTIONS}
            value={portraitFilter}
            onChange={setPortraitFilter}
          />
        </div>
      )}

      {noticeLine}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className={detail ? 'lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-start lg:gap-4' : ''}>
        <ManageList
          items={rows}
          total={sorted.length}
          page={pageNow}
          onPage={(p) => {
            setPage(p);
            window.scrollTo({ top: 0 });
          }}
          noun={{ one: 'artist', many: 'artists' }}
          letters={letters}
          grouped={sort === 'az' || sort === 'za'}
          loading={artists === null}
          renderRow={(item) => {
            const a = item.artist;
            const url = canonicalArtistUrl(a.key, { q: query || undefined });
            const isOpen = detail?.artist.key === a.key;
            const thumbKey =
              a.portrait?.portraitStatus === 'ready' ? (a.portrait.portraitKey96 ?? a.portrait.portraitKey) : undefined;
            const portraitBadge =
              a.portrait?.portraitStatus === 'suppressed'
                ? { label: 'Suppressed', tone: 'neutral' as const }
                : a.portrait?.portraitStatus === 'failed'
                  ? { label: 'Failed', tone: 'warn' as const }
                  : a.portrait?.portraitStatus === 'missing'
                    ? { label: 'Missing', tone: 'neutral' as const }
                    : a.portrait?.portraitStatus === 'ready' && a.portrait?.portraitSource === 'manual'
                      ? { label: 'Manual', tone: 'accent' as const }
                      : null;
            return (
              <Ledger.Row edge="none" selected={isOpen} className="row-hover hover:border-l-4">
                <a
                  href={url}
                  onClick={(e) => {
                    if (isModifiedClick(e)) return;
                    e.preventDefault();
                    if (isOpen) {
                      handleBackToArtists();
                      return;
                    }
                    window.history.pushState({ fromManageList: true }, '', url);
                    rememberManageSearch(new URL(url, window.location.origin).search);
                    window.dispatchEvent(new PopStateEvent('popstate'));
                  }}
                  className="flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                >
                  <ArtistThumb artistKey={a.key} name={a.name} portraitKey={thumbKey} />
                  <span className="font-medium text-text">{a.name}</span>
                  {a.origins.map((o) => (
                    <Pill key={o} tone="neutral">{ORIGIN_LABEL[o]}</Pill>
                  ))}
                  {portraitBadge && <Pill tone={portraitBadge.tone}>{portraitBadge.label}</Pill>}
                  <span className="text-[11px] text-text-faint">{a.mbid ? 'MusicBrainz' : 'No MusicBrainz id'}</span>
                  {a.akas.length > 0 && <span className="basis-full pl-9 text-xs text-text-faint">Also known as {a.akas.join(', ')}</span>}
                  <span className="ml-auto font-mono text-xs tabular-nums text-text-muted">
                    {a.editionsCount} billed {a.editionsCount === 1 ? 'edition' : 'editions'}
                    {a.communityCount === null ? '' : ` · ${a.communityCount} community`}
                  </span>
                </a>
              </Ledger.Row>
            );
          }}
          empty={<p className="text-sm text-text-muted">{emptyLine}</p>}
        />
        {detail && (
          <ManagePanel open title={detail.artist.name} onClose={handleBackToArtists}>
            <CanonicalArtistEntry
              artist={detail.artist}
              appearances={detail.appearances}
              tours={detail.tours}
              brands={detail.brands}
              artists={artists ?? []}
              portrait={detail.portrait}
              onPortraitChanged={(next) => handlePortraitUpdated(detail.artist.key, next)}
              onBack={handleBackToArtists}
              onChanged={(entry, key) => void changed(entry, key)}
            />
          </ManagePanel>
        )}
      </div>
    </section>
  );
};

const ArchiveLookups: React.FC<{ onEventsChanged?: () => void; artistNames?: string[] }> = ({ onEventsChanged, artistNames }) => {
  const [name, setName] = useState('');
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lookups, setLookups] = useState<LookupJob[] | null>(null);
  const [filter, setFilter] = useState<LookupFilter>('all');
  const [reviewing, setReviewing] = useState<LookupJob | null>(null);
  const [openingReviewId, setOpeningReviewId] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [clearingDone, setClearingDone] = useState(false);

  const loadLookups = useCallback(async () => {
    try {
      setLookups(await canonicalApi.lookups());
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  useEffect(() => {
    void loadLookups();
  }, [loadLookups]);

  // While any lookup is queued, running or waiting for quota, the list checks again every 20 seconds (paused while tab is hidden).
  const anyActive = (lookups ?? []).some(isActive);
  useEffect(() => {
    if (!anyActive) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadLookups();
    }, 20_000);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) void loadLookups();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [anyActive, loadLookups]);

  const ingest = async () => {
    setError(null);
    const y = Number(year);
    if (!name.trim()) return setError('Enter the event or festival name.');
    if (!Number.isInteger(y)) return setError('Enter a four-digit year.');
    setBusy(true);
    try {
      const started = await canonicalApi.ingest({ name: name.trim(), year: y, lineupUrl: url.trim() || undefined });
      // Show the new job at once, at the top of the list, without waiting for the next poll.
      setLookups((prev) => [started, ...(prev ?? []).filter((j) => j.id !== started.id)]);
      setName('');
      setUrl('');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  const stop = async (id: string) => {
    setError(null);
    setRetrying(id);
    try {
      const latest = await lineupApi.stop(id);
      setLookups((prev) => (prev ?? []).map((j) => (j.id === id ? latest : j)));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setRetrying(null);
    }
  };

  const retry = async (id: string) => {
    setError(null);
    setRetrying(id);
    try {
      const latest = await lineupApi.retry(id);
      setLookups((prev) => (prev ?? []).map((j) => (j.id === id ? latest : j)));
      void loadLookups();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setRetrying(null);
    }
  };

  // List queries omit candidate JSONB to keep egress low; fetch the full job on Review click.
  const openReview = async (id: string) => {
    setError(null);
    setOpeningReviewId(id);
    try {
      setReviewing(await lineupApi.job(id));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setOpeningReviewId(null);
    }
  };

  const dismiss = async (id: string) => {
    setError(null);
    setRetrying(id);
    try {
      await lineupApi.dismiss(id);
      setLookups((prev) => (prev ?? []).filter((j) => j.id !== id));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setRetrying(null);
    }
  };

  const dismissDone = async (ids: string[]) => {
    if (!ids.length) return;
    setError(null);
    setClearingDone(true);
    try {
      const res = await canonicalApi.dismissDoneLookups(ids);
      const removed = new Set(res.ids);
      setLookups((prev) => (prev ?? []).filter((j) => !removed.has(j.id)));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setClearingDone(false);
    }
  };

  if (reviewing) {
    return (
      <LineupReview
        job={reviewing}
        mode="canonical"
        artistNames={artistNames}
        onClose={() => setReviewing(null)}
        onSaved={() => {
          setReviewing(null);
          void loadLookups();
          onEventsChanged?.();
        }}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
        <h3 className="font-display text-base font-normal text-text">Find a lineup for the catalog</h3>
        <p className="text-xs text-text-muted">Finds the lineup for an event you did not attend. Nothing is added to your log.</p>
        <div className="flex flex-wrap gap-2">
          <input aria-label="Event or festival name" className={`${field} min-w-[12rem] flex-1`} placeholder="Event or festival name" value={name} onChange={(e) => setName(e.target.value)} />
          <input aria-label="Year" className={`${field} w-24 font-mono tabular-nums`} inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} />
          <input aria-label="Lineup URL (optional)" className={`${field} min-w-[12rem] flex-1`} placeholder="Lineup URL (optional)" value={url} onChange={(e) => setUrl(e.target.value)} />
          {name.trim() && /^\d{4}$/.test(year) && (
            <VersionPicker
              key={`${name.trim()}-${year}`}
              load={async () => canonicalApi.versions(name.trim(), Number(year))}
              onPick={(v) => setUrl(v.url)}
            />
          )}
          <Button variant="primary" onClick={ingest} disabled={busy}>
            {busy && <Equalizer size="sm" />} Find lineup
          </Button>
        </div>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      </div>

      <section className="space-y-2" aria-labelledby="lookups-heading">
        {(() => {
          const all = lookups ?? [];
          const reviewJobs = all.filter((j) => j.status === 'needs_review');
          const activeJobs = all.filter(isActive);
          const doneJobs = all.filter(isDone);
          const shown =
            filter === 'review' ? reviewJobs : filter === 'active' ? activeJobs : filter === 'done' ? doneJobs : all;
          const tabs: Array<{ id: LookupFilter; label: string; count: number }> = [
            { id: 'all', label: 'All', count: all.length },
            { id: 'review', label: 'Ready to review', count: reviewJobs.length },
            { id: 'active', label: 'Active', count: activeJobs.length },
            { id: 'done', label: 'Done', count: doneJobs.length },
          ];
          return (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="lookups-heading" className="font-display text-base font-normal text-text">Lineup lookups</h3>
                {doneJobs.length > 0 && (
                  <Button variant="ghost" onClick={() => void dismissDone(doneJobs.map((j) => j.id))} disabled={clearingDone}>
                    {clearingDone && <Equalizer size="sm" />} Clear finished ({doneJobs.length})
                  </Button>
                )}
              </div>
              {all.length > 0 && (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter lineup lookups">
                  {tabs.map((tab) => {
                    const active = filter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setFilter(tab.id)}
                        className={`min-h-11 rounded-full border px-2.5 py-0.5 text-xs sm:min-h-9 ${
                          active
                            ? 'border-transparent bg-accent-tint text-text'
                            : 'border-transparent bg-neutral-soft text-text-muted hover:text-text'
                        }`}
                      >
                        {tab.label}
                        <span className="ml-1.5 font-mono text-[11px] tabular-nums text-text-muted">{tab.count}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              {lookups === null ? (
                <Equalizer />
              ) : all.length === 0 ? (
                <p className="text-sm text-text-muted">No lineup lookups yet. A new one shows here as soon as it starts.</p>
              ) : shown.length === 0 ? (
                <p className="text-sm text-text-muted">No lookups in this view.</p>
              ) : (
                <Ledger>
                  {shown.map((j) => (
                    <Ledger.Row key={j.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-medium text-text">{j.input.eventName}</span>
                      <span className="font-mono text-xs tabular-nums text-text-muted">{j.input.year}</span>
                      <HintPill tone={STATUS_HINT[j.status]}>{STATUS_WORDS[j.status]}</HintPill>
                      {j.status === 'failed' && j.lastError && <span className="basis-full text-xs text-bad">{j.lastError}</span>}
                      {j.status === 'waiting_quota' && j.waitingReason && <span className="basis-full text-xs text-warn">{j.waitingReason}</span>}
                      <span className="ml-auto flex gap-2">
                        {j.status === 'needs_review' && (
                          <Button variant="primary" onClick={() => void openReview(j.id)} disabled={openingReviewId === j.id}>
                            {openingReviewId === j.id && <Equalizer size="sm" />} Review
                          </Button>
                        )}
                        {(j.status === 'queued' || j.status === 'waiting_quota') && (
                          <Button variant="ghost" onClick={() => void stop(j.id)} disabled={retrying === j.id}>
                            Stop
                          </Button>
                        )}
                        {canRetry(j) && (
                          <Button onClick={() => void retry(j.id)} disabled={retrying === j.id}>
                            {retrying === j.id && <Equalizer size="sm" />} Retry
                          </Button>
                        )}
                        {isDone(j) && (
                          <Button variant="ghost" onClick={() => void dismiss(j.id)} disabled={retrying === j.id}>
                            Dismiss
                          </Button>
                        )}
                      </span>
                    </Ledger.Row>
                  ))}
                </Ledger>
              )}
            </>
          );
        })()}
      </section>
    </div>
  );
};

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// The Changes list (owner only): canonical changes, newest first, 50 a page through Load more.
// Undo is offered while a change is not undone. A refused Undo (409) leaves the row as it was and shows the server's message.
type ChangesList = { rows: CanonicalChangeRow[]; nextCursor: string | null; hasMore: boolean };

const ArchiveChanges: React.FC = () => {
  const [list, setList] = useState<ChangesList | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Reloads the first page. Entries already loaded past it stay, in order, so a refresh never shrinks the list.
  const loadFirst = useCallback(async () => {
    const first = await canonicalApi.changes();
    setList((prev) => {
      const fresh: ChangesList = { rows: first.changes, nextCursor: first.nextCursor, hasMore: first.hasMore };
      if (!prev) return fresh;
      const shown = new Set(first.changes.map((r) => r.id));
      const beyond = prev.rows.filter((r) => !shown.has(r.id));
      return beyond.length === 0 ? fresh : { rows: [...first.changes, ...beyond], nextCursor: prev.nextCursor, hasMore: prev.hasMore };
    });
  }, []);

  useEffect(() => {
    loadFirst().catch((err) => setError(messageOf(err)));
  }, [loadFirst]);

  // Appends the next page from the cursor. A failure keeps every row already shown.
  const loadMore = async () => {
    const cursor = list?.nextCursor;
    if (!cursor) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await canonicalApi.changes(cursor);
      setList((prev) =>
        prev && {
          rows: [...prev.rows, ...page.changes.filter((r) => !prev.rows.some((x) => x.id === r.id))],
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
        },
      );
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const undo = async (row: CanonicalChangeRow) => {
    setBusyId(row.id);
    setError(null);
    setDone(null);
    try {
      const r = await canonicalApi.undoChange(row.id);
      const undoneAt = r.entry?.undoneAt ?? r.undoneAt ?? new Date().toISOString();
      setList((prev) => prev && { ...prev, rows: prev.rows.map((x) => (x.id === row.id ? { ...x, undoneAt } : x)) });
      setDone(`Undid: ${row.summary}.`);
      await loadFirst();
    } catch (err) {
      // A 409 (UndoConflictError) keeps this row unchanged. The message is the server's.
      setError(err instanceof UndoConflictError ? err.message : messageOf(err));
    } finally {
      setBusyId(null);
    }
  };

  const rows = list?.rows ?? [];
  return (
    <section className="space-y-3">
      <Callout id="archive-changes">
        Undo puts the records back as they were before a change. A change can only be undone after the later changes to the same records.
      </Callout>
      {done && <Notice tone="success">{done}</Notice>}
      {error && <Notice tone="warning">{error}</Notice>}
      {list === null ? (
        error ? null : <Equalizer />
      ) : rows.length === 0 ? (
        <p className="text-sm text-text-muted">No changes yet.</p>
      ) : (
        <Ledger>
          {rows.map((r) => (
            <Ledger.Row key={r.id} className="space-y-1 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className={r.undoneAt ? 'text-text-faint line-through' : 'text-text'}>{r.summary}</span>
                <span className="font-mono text-[11px] tabular-nums text-text-muted">{when(r.time)}</span>
                {r.undoneAt ? (
                  <span className="font-mono text-[11px] tabular-nums text-text-muted">Undone {when(r.undoneAt)}</span>
                ) : (
                  <span className="ml-auto">
                    <Button onClick={() => void undo(r)} disabled={busyId !== null}>
                      {busyId === r.id && <Equalizer size="sm" />} Undo
                    </Button>
                  </span>
                )}
              </div>
              <p className={`text-xs ${r.undoneAt ? 'text-text-faint line-through' : 'text-text-muted'}`}>
                {r.before} → {r.after}
              </p>
            </Ledger.Row>
          ))}
        </Ledger>
      )}
      {list?.hasMore && (
        <div>
          <Button onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore && <Equalizer size="sm" />} Load more
          </Button>
        </div>
      )}
    </section>
  );
};

const BILLING_WORDS: Record<string, string> = { headliner: 'Headliner', support: 'Support' };

// One edition as a record (owner only). Missing data reads "Not known"; nothing is filled in.
// Each act shows its billing role, B2B partners, set, day, stage and set times, and each source
// shows its quote, or the "Admin curated" badge for the owner's own curation.
const EditionDetail: React.FC<{
  edition: Edition;
  onEditLineup: () => void;
  onFactsSaved: (edition: Edition) => void;
  onStartMerge?: () => void;
}> = ({ edition, onEditLineup, onFactsSaved, onStartMerge }) => {
  const [editingFacts, setEditingFacts] = useState(false);
  const [verifying, setVerifying] = useState(false);
  // The last verify or undo result, kept with its edition id so it never shows on another edition.
  const [verifyNote, setVerifyNote] = useState<{ editionId: string; text: string; changeId?: string; verifiedActs?: string[] } | null>(null);
  const verifyError = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');
  // Announced but not held (0084): the edition keeps its facts and is no longer offered as a match. Undo in History.
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelNote, setCancelNote] = useState<{ editionId: string; text: string } | null>(null);
  const toggleCancelled = async () => {
    const next = !edition.cancelled;
    setCancelBusy(true);
    try {
      await canonicalApi.setEditionCancelled(edition.id, next);
      setCancelNote({ editionId: edition.id, text: next ? 'Marked cancelled. It is no longer offered as a match. Undo in History.' : 'Cancelled mark cleared.' });
      onFactsSaved({ ...edition, cancelled: next ? true : null });
    } catch (e) {
      setCancelNote({ editionId: edition.id, text: `Could not save. ${verifyError(e)}` });
    } finally {
      setCancelBusy(false);
    }
  };
  const verifyEdition = async () => {
    setVerifying(true);
    try {
      const r = await canonicalApi.verifyEdition(edition.id);
      const verifiedActs = r.verifiedActs ?? edition.performances.filter((p) => p.verification === 'candidate').map((p) => p.artistKey);
      const actKeys = new Set(verifiedActs);
      const performances =
        actKeys.size > 0
          ? edition.performances.map((p) => (actKeys.has(p.artistKey) ? { ...p, verification: 'verified' as const } : p))
          : edition.performances;
      const text =
        verifiedActs.length > 0
          ? `Verified edition and ${verifiedActs.length} ${verifiedActs.length === 1 ? 'act' : 'acts'}. Members can now see them.`
          : 'Verified. Members can now see it.';
      setVerifyNote({ editionId: edition.id, text, changeId: r.changeId ?? undefined, verifiedActs });
      onFactsSaved({ ...edition, status: 'verified', performances });
    } catch (e) {
      setVerifyNote({ editionId: edition.id, text: `Could not verify. ${verifyError(e)}` });
    } finally {
      setVerifying(false);
    }
  };
  const undoVerify = async (changeId: string) => {
    setVerifying(true);
    try {
      await inboxApi.undo(changeId, edition.id);
      const revertKeys = new Set(verifyNote?.editionId === edition.id ? (verifyNote.verifiedActs ?? []) : []);
      const performances =
        revertKeys.size > 0
          ? edition.performances.map((p) => (revertKeys.has(p.artistKey) ? { ...p, verification: 'candidate' as const } : p))
          : edition.performances;
      setVerifyNote({ editionId: edition.id, text: 'Undone. The edition is provisional again.' });
      onFactsSaved({ ...edition, status: 'provisional', performances });
    } catch (e) {
      // Keep the change id so Undo can be tried again.
      setVerifyNote({ editionId: edition.id, text: `Could not undo. ${verifyError(e)}`, changeId });
    } finally {
      setVerifying(false);
    }
  };
  // Clashfinder "Find lineup" / "Reload lineup": starts an owner lookup with no event attached, so the result
  // goes to Lookups for review (preserving verified citations and set times).
  const [findingLineup, setFindingLineup] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);
  const [lineupNote, setLineupNote] = useState<{ editionId: string; text: string; lookupsLink?: boolean } | null>(null);
  const hasLineup = edition.performances.length > 0;
  const canLookupWithoutLink = edition.seriesKind === 'festival';
  const [lineupLink, setLineupLink] = useState('');
  const lookupsHref = buildManageUrl(
    { scope: 'archive', section: 'lookups' },
    typeof window !== 'undefined' ? window.location.pathname : '/app',
  );
  const findLineup = async (overrideUrl?: string) => {
    const chosenUrl = (overrideUrl ?? lineupLink).trim();
    if (!canLookupWithoutLink && !chosenUrl) {
      setLineupNote({ editionId: edition.id, text: 'Paste a lineup link to look up this edition.' });
      return;
    }
    setFindingLineup(true);
    try {
      const res = await fetch(`/api/manage/canonical/editions/${encodeURIComponent(edition.id)}/find-lineup`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(chosenUrl ? { lineupUrl: chosenUrl } : {}),
          ...(hasLineup ? { replaceConfirmed: true } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof body?.error === 'string' ? body.error : `Request failed (${res.status})`);
      setReloadOpen(false);
      setLineupLink('');
      setLineupNote({
        editionId: edition.id,
        text: hasLineup ? 'Lineup reload started.' : 'Lineup lookup started.',
        lookupsLink: true,
      });
    } catch (e) {
      setLineupNote({ editionId: edition.id, text: `Could not start the lookup. ${verifyError(e)}` });
    } finally {
      setFindingLineup(false);
    }
  };
  // Paste set times (docs/specs/pasted-set-times.md): read in code, the link is never visited. Reviewed under Lookups.
  const [pasting, setPasting] = useState(false);
  const pasteSets = async (url: string, text: string) => {
    setPasting(true);
    try {
      const res = await fetch(`/api/manage/canonical/editions/${encodeURIComponent(edition.id)}/paste-sets`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, text }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof body?.error === 'string' ? body.error : `Request failed (${res.status})`);
      setLineupNote({ editionId: edition.id, text: 'Pasted set times sent. Review them under Lookups.' });
    } catch (e) {
      setLineupNote({ editionId: edition.id, text: `Could not read the pasted set times. ${verifyError(e)}` });
    } finally {
      setPasting(false);
    }
  };
  const lineupStatus = lineupNote?.editionId === edition.id ? lineupNote : null;
  const note = verifyNote?.editionId === edition.id ? verifyNote : null;
  // Owner refresh of the edition's weather. A change is in the edition history, so Undo is there.
  const [weatherBusy, setWeatherBusy] = useState(false);
  const [weatherStatus, setWeatherStatus] = useState<{ editionId: string; text: string } | null>(null);
  const refreshWeather = async () => {
    setWeatherBusy(true);
    try {
      const r = await canonicalApi.refreshWeather(edition.id);
      if (r.changed && r.weather) onFactsSaved({ ...edition, weather: r.weather });
      setWeatherStatus({
        editionId: edition.id,
        text: r.changed ? 'Weather refreshed. The change is in the edition history.' : r.note ?? 'The archive has no new reading. The stored record is kept.',
      });
    } catch (e) {
      setWeatherStatus({ editionId: edition.id, text: `Could not refresh the weather. ${verifyError(e)}` });
    } finally {
      setWeatherBusy(false);
    }
  };
  const weatherNote = weatherStatus?.editionId === edition.id ? weatherStatus : null;
  const names = new Map(edition.performances.map((p) => [p.artistKey, p.name]));
  const dates = [edition.startDate, edition.endDate && edition.endDate !== edition.startDate ? `to ${edition.endDate}` : null].filter(Boolean).join(' ');
  const inheritSeriesPlace = edition.seriesKind !== 'tour';
  const facts: Array<{ label: string; value: string | undefined; fromSeries?: boolean }> = [
    { label: 'Year', value: String(edition.year) },
    { label: 'Dates', value: dates || undefined },
    { label: 'Venue', value: edition.venue },
    {
      label: 'City',
      value: edition.city || (inheritSeriesPlace ? edition.seriesCity : undefined),
      fromSeries: !edition.city && inheritSeriesPlace && Boolean(edition.seriesCity),
    },
    {
      label: 'Region',
      value: edition.region || (inheritSeriesPlace ? edition.seriesRegion : undefined),
      fromSeries: !edition.region && inheritSeriesPlace && Boolean(edition.seriesRegion),
    },
    {
      label: 'Country',
      value: edition.country || (inheritSeriesPlace ? edition.seriesCountry : undefined),
      fromSeries: !edition.country && inheritSeriesPlace && Boolean(edition.seriesCountry),
    },
    { label: 'Status', value: editionStatusWords(edition.status) },
  ];
  const artistLookup = useCanonicalArtistLookup();
  const seriesHref = edition.seriesSlug ? seriesUrl(edition.seriesSlug) : null;
  const brandHref = edition.seriesBrandId ? brandUrl(edition.seriesBrandId) : null;
  return (
    <div className="space-y-4">
      {(edition.seriesBrand || (edition.seriesArtistKeys && edition.seriesArtistKeys.length > 0) || edition.seriesSlug) && (
        <nav aria-label="Edition hierarchy" className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
          {edition.seriesBrand && (
            brandHref ? (
              <a href={brandHref} onClick={(ev) => openEditionLink(ev, brandHref)} className="font-medium text-accent hover:underline">
                {edition.seriesBrand}
              </a>
            ) : (
              <span className="font-medium text-text">{edition.seriesBrand}</span>
            )
          )}
          {!edition.seriesBrand && edition.seriesArtistKeys?.map((k, idx) => (
            <React.Fragment key={k}>
              {idx > 0 && <span aria-hidden>,</span>}
              <a href={canonicalArtistUrl(k)} onClick={(ev) => openEditionLink(ev, canonicalArtistUrl(k))} className="font-medium text-accent hover:underline">
                {artistLookup.labelOf(k)}
              </a>
            </React.Fragment>
          ))}
          {(edition.seriesBrand || (edition.seriesArtistKeys && edition.seriesArtistKeys.length > 0)) && edition.seriesSlug && <span aria-hidden>›</span>}
          {edition.seriesSlug && seriesHref && (
            <a href={seriesHref} onClick={(ev) => openEditionLink(ev, seriesHref)} className="font-medium text-accent hover:underline">
              {edition.seriesName ?? edition.seriesSlug}
            </a>
          )}
          <span aria-hidden>›</span>
          <span className="text-text">{edition.name}</span>
        </nav>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-xl font-normal text-text">
            {edition.name} {edition.cancelled && <Pill tone="warn">Cancelled</Pill>}
          </h3>
          <p className="text-xs text-text-muted">Catalog record. Your personal log is not changed.</p>
          {cancelNote?.editionId === edition.id && (
            <p className="text-xs text-text-muted" role="status">{cancelNote.text}</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {edition.status === 'provisional' && (
            <Button variant="primary" onClick={() => void verifyEdition()} disabled={verifying}>
              {verifying && <Equalizer size="sm" />} Verify for everyone
            </Button>
          )}
          {!editingFacts && <Button onClick={() => setEditingFacts(true)}>Edit facts</Button>}
          {!hasLineup && (
            <Button onClick={() => void findLineup()} disabled={findingLineup}>
              {findingLineup && <Equalizer size="sm" />} Find lineup
            </Button>
          )}
          {hasLineup && (
            <Button onClick={() => setReloadOpen((open) => !open)} disabled={findingLineup}>
              {findingLineup && <Equalizer size="sm" />} Reload lineup
            </Button>
          )}
          <Button onClick={onEditLineup}>Edit lineup</Button>
          {edition.weather && (
            <Button onClick={() => void refreshWeather()} disabled={weatherBusy}>
              {weatherBusy && <Equalizer size="sm" />} Refresh weather
            </Button>
          )}
          {onStartMerge && <Button onClick={onStartMerge}>Merge with…</Button>}
          <Button onClick={() => void toggleCancelled()} disabled={cancelBusy}>
            {cancelBusy && <Equalizer size="sm" />} {edition.cancelled ? 'Not cancelled' : 'Mark cancelled'}
          </Button>
        </div>
      </div>
      {(!hasLineup || reloadOpen) && (
        <div className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
          <p className="text-xs text-text-muted">
            {hasLineup
              ? 'Paste a lineup or Clashfinder link (or pick a version below) to reload this edition. The lookup waits in Lookups so you can review added and removed acts before saving.'
              : canLookupWithoutLink
                ? 'Optional: paste a lineup or Clashfinder link to look up this edition.'
                : 'Paste a lineup or Clashfinder link to look up this edition.'}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              className={`${field} min-w-[14rem] flex-1`}
              value={lineupLink}
              onChange={(e) => setLineupLink(e.target.value)}
              placeholder="https://clashfinder.com/m/... or lineup page link"
              aria-label="Lineup page"
            />
            {hasLineup && (
              <Button variant="primary" onClick={() => void findLineup()} disabled={findingLineup}>
                {findingLineup && <Equalizer size="sm" />} Start reload
              </Button>
            )}
            {hasLineup && (
              <Button onClick={() => setReloadOpen(false)} disabled={findingLineup}>
                Cancel
              </Button>
            )}
          </div>
          {edition.name.trim() && Number.isInteger(edition.year) && (
            <VersionPicker
              key={`${edition.id}-${edition.year}`}
              load={async () => canonicalApi.versions(edition.name.trim(), edition.year)}
              onPick={(v) => setLineupLink(v.url)}
            />
          )}
        </div>
      )}
      {edition.startDate && (
        <PasteSetTimes startDate={edition.startDate} endDate={edition.endDate} busy={pasting} onSubmit={(url, text) => void pasteSets(url, text)} />
      )}
      {lineupStatus && (
        <p className="text-sm text-text-muted" role="status">
          {lineupStatus.text}{' '}
          {lineupStatus.lookupsLink && (
            <>
              Review the result under{' '}
              <a href={lookupsHref} onClick={(ev) => openEditionLink(ev, lookupsHref)} className="text-accent hover:underline">
                Lookups
              </a>
              .
            </>
          )}
        </p>
      )}
      {edition.weather && (
        <div className="space-y-1 text-xs text-text-muted">
          <p className="text-text">Weather, {edition.weather.place}. Read from the Open-Meteo archive.</p>
          <ul className="space-y-0.5">
            {edition.weather.days.map((d) => (
              <li key={d.date}>
                <span className="font-mono tabular-nums">{d.date}</span>: {weatherLine(d) || 'No reading'}
              </li>
            ))}
          </ul>
        </div>
      )}
      {weatherNote && <p className="text-sm text-text-muted" role="status">{weatherNote.text}</p>}
      {(edition.status === 'provisional' || note) && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {edition.status === 'provisional' && <span className="text-xs text-text-muted">Members entered this. Verifying makes it autofill for everyone.</span>}
          {note && (
            <>
              <span className="text-text-muted" role="status">{note.text}</span>
              {note.changeId && (
                <button onClick={() => void undoVerify(note.changeId!)} disabled={verifying} className="text-accent hover:underline disabled:opacity-40">
                  Undo
                </button>
              )}
            </>
          )}
        </div>
      )}
      {editingFacts ? (
        <EditionFactsForm
          edition={edition}
          onCancel={() => setEditingFacts(false)}
          onSaved={(saved) => {
            setEditingFacts(false);
            onFactsSaved(saved);
          }}
        />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
            <div>
              <dt className="font-mono text-[11px] uppercase tracking-wider text-text-muted">Series</dt>
              <dd className="flex flex-wrap items-center gap-1.5">
                {edition.seriesSlug ? (
                  <>
                    {seriesHref ? (
                      <a
                        href={seriesHref}
                        onClick={(e) => {
                          if (isModifiedClick(e)) return;
                          e.preventDefault();
                          window.history.pushState({ fromManageList: true }, '', seriesHref);
                          rememberManageSearch(new URL(seriesHref, window.location.origin).search);
                          window.dispatchEvent(new PopStateEvent('popstate'));
                        }}
                        className="text-accent hover:underline"
                      >
                        {edition.seriesName ?? edition.seriesSlug}
                      </a>
                    ) : (
                      <span className="text-text">{edition.seriesName ?? edition.seriesSlug}</span>
                    )}
                    {edition.seriesBrand && (
                      brandHref ? (
                        <a href={brandHref} onClick={(ev) => openEditionLink(ev, brandHref)} className="hover:underline">
                          <Pill tone="accent">{edition.seriesBrand}</Pill>
                        </a>
                      ) : (
                        <Pill tone="accent">{edition.seriesBrand}</Pill>
                      )
                    )}
                  </>
                ) : (
                  <span className="italic text-text-muted">None</span>
                )}
              </dd>
            </div>
            {facts.map((item) => (
              <div key={item.label}>
                <dt className="font-mono text-[11px] uppercase tracking-wider text-text-muted">{item.label}</dt>
                <dd className={`${item.value ? 'text-text' : 'italic text-text-muted'}${item.value && (item.label === 'Year' || item.label === 'Dates') ? ' font-mono tabular-nums' : ''}`}>
                  {item.value ?? 'Not known'}
                  {item.fromSeries && <span className="ml-1 text-xs text-text-muted">(from series)</span>}
                </dd>
              </div>
            ))}
          </dl>
          {edition.weekends && edition.weekends.length > 0 && (
            <div className="space-y-1">
              <p className="font-mono text-[11px] uppercase tracking-wider text-text-muted">Weekends</p>
              <div className="flex flex-wrap gap-1.5">
                {edition.weekends.map((w) => (
                  <Pill key={w.weekend} tone="neutral">
                    {weekendLabel(w)}
                  </Pill>
                ))}
              </div>
            </div>
          )}
          <p className="text-xs text-text-muted">
            Facts source: {edition.factSourceNote ? <span className="text-text">{edition.factSourceNote}</span> : <span className="italic text-text-muted">No source note for these facts yet.</span>}
          </p>
        </>
      )}
      {edition.performances.length === 0 ? (
        <p className="text-sm text-text-muted">No acts recorded for this edition.</p>
      ) : (
        <>
          {(() => {
            const candidates = edition.performances.filter((p) => p.verification === 'candidate').length;
            return candidates > 0 ? (
              <p className="text-xs text-warn">
                {candidates} {candidates === 1 ? 'act' : 'acts'} not yet verified. Each shows as a candidate until a second source agrees or the owner verifies it.
              </p>
            ) : null;
          })()}
        <Ledger>
          {edition.performances.map((p) => (
            <ActRecord key={p.artistKey} act={p} partners={(p.b2b ?? []).map((k) => names.get(k) ?? k)} />
          ))}
        </Ledger>
        </>
      )}
    </div>
  );
};

// Edition facts (GA4, owner only). Name, dates, venue and city are edited with a required source note.
// The diff (old to new) is shown before Save, which stays disabled until a fact changes and a note is given.
// A blank fact is sent as blank (null) and reads "Not known"; nothing is defaulted.
const FACT_FIELDS: Array<{ key: 'name' | 'startDate' | 'endDate' | 'venue' | 'city' | 'region' | 'country'; label: string; type?: string }> = [
  { key: 'name', label: 'Name' },
  { key: 'startDate', label: 'Start date', type: 'date' },
  { key: 'endDate', label: 'End date', type: 'date' },
  { key: 'venue', label: 'Venue' },
  { key: 'city', label: 'City' },
  { key: 'region', label: 'Region' },
  { key: 'country', label: 'Country' },
];

function serializeWeekends(list: EditionWeekend[]): string {
  return JSON.stringify(
    list
      .map((w) => ({
        weekend: w.weekend,
        startDate: w.startDate.trim(),
        endDate: w.endDate?.trim() || undefined,
      }))
      .sort((a, b) => a.weekend - b.weekend),
  );
}

const EditionFactsForm: React.FC<{ edition: Edition; onCancel: () => void; onSaved: (edition: Edition) => void }> = ({ edition, onCancel, onSaved }) => {
  const stored = (key: (typeof FACT_FIELDS)[number]['key']): string => (edition[key] ?? '') as string;
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(FACT_FIELDS.map((f) => [f.key, stored(f.key)])));
  const [seriesSlug, setSeriesSlug] = useState<string>(edition.seriesSlug ?? '');
  const initialArtistKeys = useMemo(
    () => (edition.artistKeys ?? []).map((k) => normalizeName(k)).filter(Boolean),
    [edition.artistKeys],
  );
  const [artistKeys, setArtistKeys] = useState<string[]>(() => initialArtistKeys);
  const [artistDraft, setArtistDraft] = useState('');
  const [canonicalArtists, setCanonicalArtists] = useState<Array<{ key: string; name: string }>>([]);
  const [seriesList, setSeriesList] = useState<SeriesSummary[]>([]);
  const [newSeriesOpen, setNewSeriesOpen] = useState(false);
  const [newSeriesName, setNewSeriesName] = useState('');
  const [newSeriesBrand, setNewSeriesBrand] = useState('');
  const [creatingSeries, setCreatingSeries] = useState(false);

  const initialWeekends = edition.weekends ?? [];
  const [weekendsMode, setWeekendsMode] = useState<'single' | 'multi'>(initialWeekends.length > 0 ? 'multi' : 'single');
  const [weekends, setWeekends] = useState<EditionWeekend[]>(() =>
    initialWeekends.map((w) => ({ weekend: w.weekend, startDate: w.startDate, ...(w.endDate ? { endDate: w.endDate } : {}) })),
  );
  const [draftBadges, setDraftBadges] = useState<Record<number, string>>({});
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [lineupStatus, setLineupStatus] = useState<LineupStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [geminiChecking, setGeminiChecking] = useState(false);
  const [details, setDetails] = useState<EventDetails | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  const seriesBrands = useMemo(
    () => [...new Set(seriesList.map((s) => s.brand).filter((b): b is string => Boolean(b)))].sort(),
    [seriesList],
  );
  const seriesPastPlaces = useMemo(() => buildPastPlaces(seriesList), [seriesList]);
  const { setCityQuery, citySuggestions, mapOffer } = usePlaceAutofill({
    city: values.city,
    region: values.region,
    country: values.country,
    pastCities: seriesPastPlaces.cities,
  });

  const selectedSeries = seriesList.find((s) => s.slug === seriesSlug);
  const effectiveSeriesKind = selectedSeries?.kind ?? (seriesSlug === edition.seriesSlug ? edition.seriesKind : undefined);
  const effectiveSeriesCity = selectedSeries?.city ?? (seriesSlug === edition.seriesSlug ? edition.seriesCity : undefined);
  const effectiveSeriesRegion = selectedSeries?.region ?? (seriesSlug === edition.seriesSlug ? edition.seriesRegion : undefined);
  const effectiveSeriesCountry = selectedSeries?.country ?? (seriesSlug === edition.seriesSlug ? edition.seriesCountry : undefined);
  const seriesPlaceLabel =
    effectiveSeriesKind !== 'tour'
      ? formatPlaceLabel({ city: effectiveSeriesCity, region: effectiveSeriesRegion, country: effectiveSeriesCountry })
      : '';
  const editionPlaceEmpty = !values.city?.trim() && !values.region?.trim() && !values.country?.trim();

  // A venue with one known location fills the empty City, Region and Country (blanks only); several are offered.
  // Each venue text is looked up once, so a field you cleared is not filled again for the same venue.
  const [venueFilled, setVenueFilled] = useState<string[]>([]);
  const [venueChoices, setVenueChoices] = useState<VenueLocation[]>([]);
  const venueLooked = useRef<string>((edition.venue ?? '').trim().toLowerCase());
  const venueText = values.venue ?? '';
  useEffect(() => {
    const name = venueText.trim();
    const key = name.toLowerCase();
    if (!name || key === venueLooked.current) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      venueLooked.current = key;
      setVenueChoices([]);
      setVenueFilled([]);
      canonicalApi.venueLocation(name, ctrl.signal).then(
        (r) => {
          if (r.kind === 'several') setVenueChoices(r.choices);
          if (r.kind !== 'one') return;
          setValues((v) => {
            const patch = emptyPlaceFields({ city: v.city, region: v.region, country: v.country }, r.location);
            setVenueFilled(Object.keys(patch));
            return { ...v, ...patch };
          });
        },
        () => undefined,
      );
    }, 400);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [venueText]);

  useEffect(() => {
    let alive = true;
    lineupApi.status().then(
      (st) => {
        if (alive) setLineupStatus(st);
      },
      () => {
        if (alive) setLineupStatus(null);
      },
    );
    canonicalApi.series().then(
      (res) => {
        if (alive) setSeriesList(res.series);
      },
      () => {
        if (alive) setSeriesList([]);
      },
    );
    void sharedCanonicalArtistsOnce().then((rows) => {
      if (alive) setCanonicalArtists(rows);
    });
    return () => {
      alive = false;
    };
  }, []);

  const runResearch = async (useGemini: boolean) => {
    if (useGemini) {
      setGeminiChecking(true);
    } else {
      setChecking(true);
    }
    setCheckError(null);
    try {
      const res = await canonicalApi.researchEdition(edition.id, {
        name: values.name,
        startDate: values.startDate,
        endDate: values.endDate,
        venue: values.venue,
        city: values.city,
        useGemini,
      });
      setDetails(res);
    } catch (err) {
      setCheckError(messageOf(err));
    } finally {
      if (useGemini) {
        setGeminiChecking(false);
      } else {
        setChecking(false);
      }
    }
  };

  const handlePick = (id: string) => {
    setDetails((prev) => {
      if (!prev) return null;
      const picked = prev.candidates.find((c) => c.id === id);
      const remaining = prev.candidates.filter((c) => c.id !== id);
      return {
        ...prev,
        status: 'resolved',
        candidates: picked ? [picked, ...remaining] : prev.candidates,
      };
    });
  };

  const handleNone = () => {
    setDetails((prev) => (prev ? { ...prev, status: 'none' } : null));
  };

  const confirmed = details?.status === 'matched' || details?.status === 'resolved' ? details.candidates[0] : undefined;
  const checkFields: Array<{ key: 'startDate' | 'endDate' | 'venue' | 'city' | 'country'; label: string }> = [
    { key: 'startDate', label: 'Start date' },
    { key: 'endDate', label: 'End date' },
    { key: 'venue', label: 'Venue' },
    { key: 'city', label: 'City' },
    ...(FACT_FIELDS.some((f) => (f.key as string) === 'country') ? [{ key: 'country' as const, label: 'Country' }] : []),
  ];

  const appendNoteAttribution = (prev: string, attribution: string, sourceUrl?: string): string => {
    if ((sourceUrl && prev.includes(sourceUrl)) || (attribution && prev.includes(attribution))) {
      return prev;
    }
    return prev.trim() ? `${prev.trim()}; ${attribution}` : attribution;
  };

  const normalizedWeekends: EditionWeekend[] =
    weekendsMode === 'multi'
      ? weekends.map((w, i) => ({
          weekend: i + 1,
          startDate: w.startDate.trim(),
          ...(w.endDate?.trim() ? { endDate: w.endDate.trim() } : {}),
        }))
      : [];

  const fieldSuggestions: Suggestion[] = checkFields.flatMap(({ key: fieldKey, label }) => {
    if (!confirmed) return [];
    const v = confirmed[fieldKey as keyof DetailCandidate] as string | undefined;
    if (!v || !v.trim()) return [];
    const yours = (values[fieldKey] ?? '').trim();
    const same = fieldKey === 'country' ? sameCountry(v, yours) : v.trim() === yours;
    if (same) return [];
    const src = confirmed.sources.find((s) => s.fields.includes(fieldKey as any)) ?? confirmed.sources[0];
    const from = src ? (FIELD_SOURCE_LABELS[src.sourceType] ?? SOURCE_LABELS[src.sourceType] ?? src.sourceType) : 'a source';
    const sourceUrl = src?.sourceUrl || confirmed.sources.find((s) => s.sourceUrl)?.sourceUrl;
    const attribution = sourceUrl ? `${from} (${sourceUrl})` : from;
    return [{
      key: fieldKey,
      label,
      yours: yours || 'Not set',
      value: v,
      from,
      onUse: () => {
        setValues((prev) => ({ ...prev, [fieldKey]: v }));
        setNote((prev) => appendNoteAttribution(prev, attribution, sourceUrl));
      },
    }];
  });

  const weekendSuggestion: Suggestion[] = (() => {
    if (!confirmed?.weekends || confirmed.weekends.length < 2) return [];
    const sameWeekends =
      weekendsMode === 'multi' && serializeWeekends(normalizedWeekends) === serializeWeekends(confirmed.weekends);
    if (sameWeekends) return [];
    const src = confirmed.sources.find((s) => s.fields.includes('startDate')) ?? confirmed.sources[0];
    const from = src ? (FIELD_SOURCE_LABELS[src.sourceType] ?? SOURCE_LABELS[src.sourceType] ?? src.sourceType) : 'a source';
    const sourceUrl = src?.sourceUrl || confirmed.sources.find((s) => s.sourceUrl)?.sourceUrl;
    const attribution = sourceUrl ? `${from} (${sourceUrl})` : from;
    const yours =
      weekendsMode === 'multi' && normalizedWeekends.length > 0
        ? normalizedWeekends.map((w) => weekendLabel(w)).join(' · ')
        : values.startDate?.trim()
          ? (shortDateRange(values.startDate.trim(), values.endDate?.trim() || undefined) ?? values.startDate.trim())
          : 'Not set';
    const value = confirmed.weekends.map((w) => weekendLabel(w)).join(' · ');
    return [{
      key: 'weekends',
      label: 'Weekends',
      yours,
      value,
      from,
      onUse: () => {
        const nextWeekends = confirmed.weekends!.map((w) => ({
          weekend: w.weekend,
          startDate: w.startDate,
          ...(w.endDate ? { endDate: w.endDate } : {}),
        }));
        const starts = nextWeekends.map((w) => w.startDate).filter(Boolean).sort();
        const ends = nextWeekends.map((w) => w.endDate || w.startDate).filter(Boolean).sort();
        setWeekendsMode('multi');
        setWeekends(nextWeekends);
        setDraftBadges({});
        setValues((prev) => ({
          ...prev,
          ...(starts[0] ? { startDate: starts[0] } : {}),
          ...(ends[ends.length - 1] ? { endDate: ends[ends.length - 1] } : {}),
        }));
        setNote((prev) => appendNoteAttribution(prev, attribution, sourceUrl));
      },
    }];
  })();

  const suggestions: Suggestion[] = [...fieldSuggestions, ...weekendSuggestion];
  const weekendsMissingStart = weekendsMode === 'multi' && (normalizedWeekends.length === 0 || normalizedWeekends.some((w) => !w.startDate));
  const seriesChanged = seriesSlug !== (edition.seriesSlug ?? '');
  const artistKeysChanged =
    artistKeys.length !== initialArtistKeys.length || artistKeys.some((k, i) => k !== initialArtistKeys[i]);
  const weekendsChanged = serializeWeekends(normalizedWeekends) !== serializeWeekends(initialWeekends);

  const artistNameByKey = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of canonicalArtists) m.set(normalizeName(a.key), a.name);
    for (const p of edition.performances) m.set(normalizeName(p.artistKey), p.name);
    return m;
  }, [canonicalArtists, edition.performances]);

  const artistSuggestions = useMemo(() => {
    const q = normalizeName(artistDraft);
    const chosen = new Set(artistKeys);
    const matches = canonicalArtists.filter((a) => {
      const k = normalizeName(a.key);
      if (!k || chosen.has(k)) return false;
      return !q || k.includes(q) || normalizeName(a.name).includes(q);
    });
    return matches.slice(0, 8).map((a) => a.name);
  }, [artistDraft, artistKeys, canonicalArtists]);

  const addArtistKey = (raw: string) => {
    const byName = canonicalArtists.find((a) => normalizeName(a.name) === normalizeName(raw) || normalizeName(a.key) === normalizeName(raw));
    const key = normalizeName(byName?.key ?? raw);
    if (!key) return;
    setArtistKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
    setArtistDraft('');
  };

  const headlinerCandidateEdition = {
    name: values.name,
    seriesKind: effectiveSeriesKind,
    format: edition.format,
    seriesBrand: selectedSeries?.brand ?? (seriesSlug === edition.seriesSlug ? edition.seriesBrand : undefined),
    seriesBrandId: selectedSeries?.brandId ?? (seriesSlug === edition.seriesSlug ? edition.seriesBrandId : undefined),
    seriesArtistKeys: selectedSeries?.artistKeys ?? (seriesSlug === edition.seriesSlug ? edition.seriesArtistKeys : undefined),
    artistKeys,
    startDate: values.startDate,
    endDate: values.endDate,
  };
  const showHeadlinerEditor = artistKeys.length > 0 || isEligibleStandaloneConcert(headlinerCandidateEdition);
  const headlinerSuggestion = useMemo(
    () =>
      suggestEditionHeadlinersClient(
        headlinerCandidateEdition,
        edition.performances,
        canonicalArtists,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [values.name, values.startDate, values.endDate, effectiveSeriesKind, seriesSlug, artistKeys, edition.format, edition.performances, canonicalArtists, selectedSeries],
  );

  const trimmed = (key: string) => (values[key] ?? '').trim();
  const fieldChanges = FACT_FIELDS.filter((f) => trimmed(f.key) !== stored(f.key).trim());
  const hasChanges = fieldChanges.length > 0 || seriesChanged || weekendsChanged || artistKeysChanged;
  const nameBlank = trimmed('name') === '';
  const canSave = !saving && !nameBlank && !weekendsMissingStart && note.trim() !== '' && hasChanges;

  const createQuickSeries = async () => {
    const cleanName = newSeriesName.trim();
    if (!cleanName || creatingSeries) return;
    setCreatingSeries(true);
    setError(null);
    try {
      const created = await canonicalApi.createSeries({
        name: cleanName,
        ...(newSeriesBrand.trim() ? { brand: newSeriesBrand.trim() } : {}),
      });
      setSeriesList((prev) => [{ ...created, editionCount: 0 }, ...prev.filter((s) => s.slug !== created.slug)]);
      setSeriesSlug(created.slug);
      setNewSeriesName('');
      setNewSeriesBrand('');
      setNewSeriesOpen(false);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setCreatingSeries(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const saved = await canonicalApi.updateEdition(edition.id, {
        name: trimmed('name'),
        startDate: trimmed('startDate') || null,
        endDate: trimmed('endDate') || null,
        venue: trimmed('venue') || null,
        city: trimmed('city') || null,
        region: trimmed('region') || null,
        country: trimmed('country') || null,
        seriesSlug: seriesSlug || null,
        ...(weekendsChanged ? { weekends: normalizedWeekends } : {}),
        ...(artistKeysChanged ? { artistKeys: artistKeys.length > 0 ? artistKeys : null } : {}),
        sourceNote: note.trim(),
      });
      onSaved(saved);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="space-y-3 rounded-card border border-line bg-surface-1 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSave) void save();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-mono text-xs font-semibold uppercase tracking-wider text-text-muted">Edit facts</h4>
        <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => void runResearch(false)}
          disabled={checking || geminiChecking}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-control border border-line-strong px-2.5 text-xs text-text hover:bg-surface-2 hover:text-text disabled:opacity-50 sm:min-h-9"
        >
          {checking ? <Equalizer size="sm" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          Check details
        </button>
        {/* Deep search sits beside Check details once a check has run (CheckDetails inline leaves it to this header). */}
        {lineupStatus?.gemini && details?.checkedAt && (
          <button
            type="button"
            onClick={() => void runResearch(true)}
            disabled={checking || geminiChecking || (lineupStatus.quota ? lineupStatus.quota.used >= lineupStatus.quota.limit : false)}
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-control border border-line-strong px-2.5 text-xs text-text hover:bg-surface-2 hover:text-text disabled:opacity-50 sm:min-h-9"
          >
            {geminiChecking ? <Equalizer size="sm" /> : <Search className="h-3.5 w-3.5" aria-hidden="true" />}
            Deep search with AI
          </button>
        )}
        </div>
      </div>
      <CheckDetails
        inline
        busy={checking}
        geminiBusy={geminiChecking}
        checkedAt={details?.checkedAt}
        status={details?.status ?? 'pending'}
        candidates={details?.candidates ?? []}
        notes={details?.notes ?? []}
        lineupStatus={lineupStatus}
        suggestions={suggestions}
        onCheck={() => void runResearch(false)}
        onGemini={() => void runResearch(true)}
        onPick={handlePick}
        onNone={handleNone}
      />
      {checkError && <p role="alert" className="text-xs text-bad">{checkError}</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {FACT_FIELDS.map((f) => {
          if (f.key === 'city') {
            return (
              <label key={f.key} className="space-y-1 text-xs text-text-muted">
                <span className="block font-mono text-[11px] uppercase tracking-wider text-text-muted">{f.label}</span>
                <SuggestInput
                  aria-label={f.label}
                  className={`${field} w-full`}
                  placeholder="Not known"
                  value={values.city ?? ''}
                  suggestions={citySuggestions}
                  onChange={(e) => {
                    setValues((v) => ({ ...v, city: e.target.value }));
                    setCityQuery(e.target.value);
                  }}
                  onPick={(picked) => {
                    const patch = cityPickPatch(picked, seriesPastPlaces.places, values.country);
                    setValues((v) => ({
                      ...v,
                      city: patch.city ?? '',
                      region: patch.region ?? '',
                      ...(patch.country !== undefined ? { country: patch.country } : {}),
                    }));
                    setCityQuery(patch.city ?? '');
                  }}
                />
              </label>
            );
          }
          if (f.key === 'region') {
            return (
              <div key={f.key} className="space-y-1 text-xs text-text-muted">
                <label className="block space-y-1">
                  <span className="block font-mono text-[11px] uppercase tracking-wider text-text-muted">{f.label}</span>
                  <input
                    type="text"
                    aria-label={f.label}
                    className={`${field} w-full`}
                    placeholder="Not known"
                    value={values.region ?? ''}
                    onChange={(e) => setValues((v) => ({ ...v, region: e.target.value }))}
                  />
                </label>
                {mapOffer && (
                  <button
                    type="button"
                    onClick={() =>
                      setValues((v) => ({
                        ...v,
                        ...(mapOffer.patch.city ? { city: mapOffer.patch.city } : {}),
                        ...(mapOffer.patch.region ? { region: mapOffer.patch.region } : {}),
                        ...(mapOffer.patch.country ? { country: mapOffer.patch.country } : {}),
                      }))
                    }
                    className="block text-left text-xs text-accent hover:underline"
                  >
                    Use “{mapOffer.value}” from {mapOffer.from}
                  </button>
                )}
                {venueFilled.length > 0 && (
                  <p className="text-xs text-text-muted">Filled from venue records: {venueFilled.map((k) => (k === 'region' ? 'region' : k)).join(', ')}.</p>
                )}
                {venueChoices.map((c) => (
                  <button
                    key={formatPlaceLabel(c)}
                    type="button"
                    onClick={() => {
                      setValues((v) => ({ ...v, ...emptyPlaceFields({ city: v.city, region: v.region, country: v.country }, c) }));
                      setVenueChoices([]);
                    }}
                    className="block text-left text-xs text-accent hover:underline"
                  >
                    Use “{formatPlaceLabel(c)}” from venue records
                  </button>
                ))}
                {effectiveSeriesKind !== 'tour' && editionPlaceEmpty && seriesPlaceLabel && (
                  <button
                    type="button"
                    onClick={() =>
                      setValues((v) => ({
                        ...v,
                        city: effectiveSeriesCity ?? '',
                        region: effectiveSeriesRegion ?? '',
                        country: effectiveSeriesCountry ?? '',
                      }))
                    }
                    className="block text-left text-xs text-accent hover:underline"
                  >
                    Use “{seriesPlaceLabel}” from series
                  </button>
                )}
              </div>
            );
          }
          const selectedSeries = seriesList.find((s) => s.slug === seriesSlug);
          const derivedTourName =
            f.key === 'name' && selectedSeries?.kind === 'tour'
              ? tourNightName(selectedSeries, {
                  id: edition.id,
                  city: values.city || edition.city,
                  venue: values.venue || edition.venue,
                  startDate: values.startDate || edition.startDate,
                  format: edition.format,
                })
              : null;
          return (
            <div key={f.key} className="space-y-1 text-xs text-text-muted">
              <label className="block space-y-1">
                <span className="block font-mono text-[11px] uppercase tracking-wider text-text-muted">{f.label}</span>
                <input
                  type={f.type ?? 'text'}
                  aria-label={f.label}
                  className={`${field} w-full`}
                  placeholder={f.type ? undefined : 'Not known'}
                  value={values[f.key] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                />
              </label>
              {derivedTourName && derivedTourName !== (values.name ?? '').trim() && (
                <button
                  type="button"
                  onClick={() => setValues((v) => ({ ...v, name: derivedTourName }))}
                  className="block text-left text-xs text-accent hover:underline"
                >
                  Use “{derivedTourName}”
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="space-y-2 rounded-card border border-line bg-surface-2/40 p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[11px] uppercase tracking-wider text-text-muted">Series</span>
          <div className="flex items-center gap-2">
            {seriesSlug && (
              <button type="button" onClick={() => setSeriesSlug('')} className="text-xs text-text-muted hover:text-text">
                Detach
              </button>
            )}
            <button type="button" onClick={() => setNewSeriesOpen((o) => !o)} className="text-xs text-accent hover:underline">
              {newSeriesOpen ? 'Close' : '+ New series'}
            </button>
          </div>
        </div>
        <select
          aria-label="Edition series"
          value={seriesSlug}
          onChange={(e) => setSeriesSlug(e.target.value)}
          className={`${field} w-full`}
        >
          <option value="">None (standalone)</option>
          {seriesSlug && !seriesList.some((s) => s.slug === seriesSlug) && (
            <option value={seriesSlug}>{edition.seriesName ?? seriesSlug}</option>
          )}
          {seriesList.map((s) => (
            <option key={s.slug} value={s.slug}>
              {s.name}{s.brand ? ` (${s.brand})` : ''}
            </option>
          ))}
        </select>
        {newSeriesOpen && (
          <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
            <input
              type="text"
              aria-label="New series name"
              placeholder="Series name"
              value={newSeriesName}
              onChange={(e) => setNewSeriesName(e.target.value)}
              className={field}
            />
            <SuggestInput
              type="text"
              aria-label="New series brand"
              placeholder="Brand (optional)"
              value={newSeriesBrand}
              suggestions={seriesBrands}
              onChange={(e) => setNewSeriesBrand(e.target.value)}
              onPick={(b) => setNewSeriesBrand(b)}
              className={`${field} w-full`}
            />
            <Button type="button" onClick={() => void createQuickSeries()} disabled={creatingSeries || !newSeriesName.trim()}>
              {creatingSeries ? 'Creating…' : 'Create & attach'}
            </Button>
          </div>
        )}
      </div>
      {showHeadlinerEditor && (
        <div className="space-y-2 rounded-card border border-line bg-surface-2/40 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] uppercase tracking-wider text-text-muted">Headlining artists</span>
            {headlinerSuggestion && (
              <button
                type="button"
                onClick={() => {
                  setArtistKeys(headlinerSuggestion.artistKeys);
                  setNote((prev) => prev.trim() || `Headliner linked (${headlinerSuggestion.reason})`);
                }}
                className="inline-flex items-center gap-1 rounded-control border border-accent/40 bg-accent-tint px-2 py-0.5 text-xs font-medium text-text hover:border-accent"
                title={headlinerSuggestion.reason}
              >
                + Use {headlinerSuggestion.artistNames.join(' & ')}
              </button>
            )}
          </div>
          {artistKeys.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {artistKeys.map((k) => (
                <span
                  key={k}
                  className="inline-flex items-center gap-1 rounded-control border border-line bg-surface-1 px-2 py-0.5 text-xs text-text"
                >
                  <span>{artistNameByKey.get(k) ?? k}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${artistNameByKey.get(k) ?? k}`}
                    onClick={() => setArtistKeys((prev) => prev.filter((x) => x !== k))}
                    className="text-text-muted hover:text-bad"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <SuggestInput
              type="text"
              aria-label="Add headlining artist"
              placeholder="Add headlining artist…"
              value={artistDraft}
              suggestions={artistSuggestions}
              onChange={(e) => setArtistDraft(e.target.value)}
              onPick={(picked) => addArtistKey(picked)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && artistDraft.trim()) {
                  e.preventDefault();
                  addArtistKey(artistDraft);
                }
              }}
              className={`${field} w-full`}
            />
            <Button type="button" variant="secondary" disabled={!artistDraft.trim()} onClick={() => addArtistKey(artistDraft)}>
              Add
            </Button>
          </div>
        </div>
      )}
      <div className="space-y-2 rounded-card border border-line bg-surface-2/40 p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[11px] uppercase tracking-wider text-text-muted">Schedule</span>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setWeekendsMode('single')}
              className={`min-h-11 sm:min-h-9 rounded-control border px-2.5 py-1 text-xs ${weekendsMode === 'single' ? 'border-transparent bg-accent-tint text-text' : 'border-transparent bg-neutral-soft text-text-muted hover:text-text'}`}
            >
              Single date range
            </button>
            <button
              type="button"
              onClick={() => {
                setWeekendsMode('multi');
                if (weekends.length === 0) {
                  const seeded = seedMultiWeekends({
                    name: values.name,
                    startDate: values.startDate,
                    endDate: values.endDate,
                    confirmedWeekends: confirmed?.weekends,
                  });
                  setWeekends(seeded.weekends);
                  setDraftBadges(seeded.draftBadges);
                }
              }}
              className={`min-h-11 sm:min-h-9 rounded-control border px-2.5 py-1 text-xs ${weekendsMode === 'multi' ? 'border-transparent bg-accent-tint text-text' : 'border-transparent bg-neutral-soft text-text-muted hover:text-text'}`}
            >
              Multiple weekends
            </button>
          </div>
        </div>
        {weekendsMode === 'multi' && (
          <div className="space-y-2">
            {weekends.map((w, idx) => (
              <div key={idx} className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[auto_1fr_1fr_auto]">
                <div className="flex flex-wrap items-center gap-1.5 sm:pb-2">
                  <span className="font-mono text-xs font-semibold tabular-nums text-text">Weekend {idx + 1}</span>
                  {draftBadges[w.weekend] && <Pill tone="warn">{draftBadges[w.weekend]}</Pill>}
                </div>
                <label className="space-y-1 text-xs text-text-muted">
                  <span className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">Start date</span>
                  <input
                    type="date"
                    aria-label={`Weekend ${idx + 1} start date`}
                    className={`${field} w-full`}
                    value={w.startDate}
                    onChange={(e) => {
                      setWeekends((prev) => prev.map((item, j) => (j === idx ? { ...item, startDate: e.target.value } : item)));
                      setDraftBadges((prev) => {
                        if (!(w.weekend in prev)) return prev;
                        const next = { ...prev };
                        delete next[w.weekend];
                        return next;
                      });
                    }}
                  />
                </label>
                <label className="space-y-1 text-xs text-text-muted">
                  <span className="block font-mono text-[10px] uppercase tracking-wider text-text-muted">End date</span>
                  <input
                    type="date"
                    aria-label={`Weekend ${idx + 1} end date`}
                    className={`${field} w-full`}
                    value={w.endDate ?? ''}
                    onChange={(e) => {
                      setWeekends((prev) => prev.map((item, j) => (j === idx ? { ...item, endDate: e.target.value || undefined } : item)));
                      setDraftBadges((prev) => {
                        if (!(w.weekend in prev)) return prev;
                        const next = { ...prev };
                        delete next[w.weekend];
                        return next;
                      });
                    }}
                  />
                </label>
                {weekends.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const nextBadges: Record<number, string> = {};
                      weekends.forEach((item, j) => {
                        if (j === idx) return;
                        const newNum = j > idx ? j : j + 1;
                        if (draftBadges[item.weekend]) nextBadges[newNum] = draftBadges[item.weekend];
                      });
                      setDraftBadges(nextBadges);
                      setWeekends((prev) => prev.filter((_, j) => j !== idx).map((item, k) => ({ ...item, weekend: k + 1 })));
                    }}
                    className="text-xs text-bad hover:underline sm:pb-2"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
            {weekends.length < 9 && (
              <button
                type="button"
                onClick={() => setWeekends((prev) => [...prev, { weekend: prev.length + 1, startDate: '' }])}
                className="text-xs text-accent hover:underline"
              >
                + Add weekend
              </button>
            )}
            {weekendsMissingStart && <p className="text-xs text-bad">Every weekend needs a start date.</p>}
          </div>
        )}
      </div>
      {nameBlank && <p className="text-xs text-bad">An edition needs a name.</p>}
      <label className="block space-y-1 text-xs text-text-muted">
        <span className="block font-mono text-[11px] uppercase tracking-wider text-text-muted">Source note (required)</span>
        <textarea
          aria-label="Source note"
          rows={2}
          className={`${field} w-full`}
          placeholder="Where these facts came from, e.g. the festival's site, with a link if you have one"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div className="space-y-1 text-xs text-text-muted">
        {!hasChanges ? (
          <p className="text-text-faint">No fact has changed yet.</p>
        ) : (
          <>
            <p className="font-mono text-[11px] uppercase tracking-wider text-text-muted">Changes to save</p>
            <ul className="space-y-0.5">
              {fieldChanges.map((f) => (
                <li key={f.key}>
                  {f.label}: <span className="text-text-faint">{stored(f.key) || 'Not known'}</span> → <span className="text-text">{trimmed(f.key) || 'Not known (cleared)'}</span>
                </li>
              ))}
              {seriesChanged && (
                <li>
                  Series: <span className="text-text-faint">{edition.seriesSlug || 'None'}</span> → <span className="text-text">{seriesSlug || 'None (detached)'}</span>
                </li>
              )}
              {weekendsChanged && (
                <li>
                  Weekends: <span className="text-text-faint">{initialWeekends.length ? `${initialWeekends.length} weekend(s)` : 'Single date range'}</span> →{' '}
                  <span className="text-text">{normalizedWeekends.length ? `${normalizedWeekends.length} weekend(s)` : 'Single date range'}</span>
                </li>
              )}
            </ul>
          </>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={!canSave}>{saving ? 'Saving…' : 'Save facts'}</Button>
        <Button variant="ghost" onClick={onCancel} disabled={saving}>Cancel</Button>
      </div>
    </form>
  );
};

const ActRecord: React.FC<{ act: EditionPerformance; partners: string[] }> = ({ act, partners }) => {
  const artistKey = (act as { canonicalArtistKey?: string }).canonicalArtistKey || act.artistKey || act.name;
  const artistLink = artistKey ? canonicalArtistUrl(artistKey) : null;
  return (
    <Ledger.Row className="space-y-2 text-sm">
      <div className="flex flex-wrap items-baseline gap-2">
        {artistLink ? (
          <a
            href={artistLink}
            onClick={(e) => {
              if (isModifiedClick(e)) return;
              e.preventDefault();
              window.history.pushState({ fromManageList: true }, '', artistLink);
              rememberManageSearch(new URL(artistLink, window.location.origin).search);
              window.dispatchEvent(new PopStateEvent('popstate'));
            }}
            className="font-medium text-text hover:text-accent hover:underline"
          >
            {act.name}
          </a>
        ) : (
          <span className="font-medium text-text">{act.name}</span>
        )}
        <Pill tone="neutral">{BILLING_WORDS[act.billing ?? ''] ?? 'Artist'}</Pill>
        {act.verification === 'candidate' && <Pill tone="warn">Candidate</Pill>}
        {partners.length > 0 && <span className="text-xs text-text-muted">B2B with {partners.join(', ')}</span>}
      </div>
    <p className="text-xs text-text-muted">
      Set: {act.set ?? 'Not known'} · Day: {act.days.join(', ') || 'Not known'} · Stage: {act.stages.join(', ') || 'Not known'}
    </p>
    {act.schedule && act.schedule.length > 0 && !act.sources.some((s) => s.sets && s.sets.length > 0) && (
      <div className="space-y-0.5 border-l-2 border-line pl-2.5 text-xs">
        {act.schedule.map((t, j) => (
          <p key={j} className="font-mono tabular-nums text-text-muted">
            Set time: {[t.day, t.stage, t.start && t.end ? `${t.start} to ${t.end}` : t.start ?? t.end].filter(Boolean).join(' · ') || 'Not known'}
          </p>
        ))}
      </div>
    )}
    {act.sources.length === 0 && <p className="text-xs text-bad">No source stored for this act.</p>}
    {act.sources.map((s, i) => {
      const curated = s.extractor === 'admin_curation';
      return (
        <div key={i} className="space-y-1 border-l-2 border-line pl-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {curated ? <Pill tone="accent">Admin curated</Pill> : <span className="text-text">{SOURCE_LABELS[s.sourceType] ?? s.sourceType}</span>}
            {s.sourceUrl ? (
              <a href={s.sourceUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">Source link</a>
            ) : (
              <span className="text-text-muted">No link</span>
            )}
          </div>
          {s.quotedSpan ? <blockquote className="font-display italic text-text">“{s.quotedSpan}”</blockquote> : <p className="text-text-muted">{curated ? 'Curated by you, no quote.' : 'No quote stored.'}</p>}
          {s.sets && s.sets.length > 0 ? (
            s.sets.map((t, j) => (
              <p key={j} className="font-mono tabular-nums text-text-muted">
                Set time: {[t.day, t.stage, t.start && t.end ? `${t.start} to ${t.end}` : t.start ?? t.end].filter(Boolean).join(' · ') || 'Not known'}
              </p>
            ))
          ) : (
            <p className="text-text-muted">Set times: not timed by this source.</p>
          )}
        </div>
      );
    })}
  </Ledger.Row>
  );
};

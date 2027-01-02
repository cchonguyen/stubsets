import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  canonicalApi,
  entitiesApi,
  type ArtistPortrait,
  type CanonicalArtistSummary,
  type PortraitHealthCounts,
} from '../../services/lineupApi';
import type { SeriesKind } from '../../server/lineup/types';
import type { ArtistAppearance, CanonicalArtistRecord } from '../../server/entities/canonicalManage';
import { CanonicalArtistEntry, ORIGIN_LABEL, type SavedChange } from '../CanonicalArtistEntry';
import { Ledger } from '../ui/Ledger';
import { Pill } from '../ui/Pill';
import { Segmented } from '../ui/Segmented';
import { buildManageUrl, canonicalArtistUrl, isModifiedClick, parseManageParams, rememberManageSearch } from '../../services/manageNav';
import { useKeptScroll } from '../useKeptScroll';
import { ManageList } from '../manage/ManageList';
import { ManagePanel } from '../manage/ManagePanel';
import { clampPage, letterPages, pageSlice, sortItems, type ListItem, type SortKey } from '../../services/manageList';
import { PORTRAIT_FILTER_OPTIONS, messageOf, type PortraitFilter } from './types';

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

export const ArchiveArtists: React.FC<{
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

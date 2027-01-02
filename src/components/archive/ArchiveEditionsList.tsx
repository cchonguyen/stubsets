import React, { useCallback, useEffect, useRef, useState } from 'react';
import { canonicalApi } from '../../services/lineupApi';
import { reviewSubjectFromEdition } from '../../services/reviewRows';
import type { Edition } from '../../server/lineup/types';
import type { CanonicalEditionSummary } from '../../server/entities/canonicalManage';
import { LineupReview } from '../LineupReview';
import { MergeEditionModal } from '../MergeEditionModal';
import { Button } from '../ui/Button';
import { Equalizer } from '../ui/Equalizer';
import { Ledger } from '../ui/Ledger';
import { buildManageUrl, editionUrl, isModifiedClick, parseManageParams, rememberManageSearch } from '../../services/manageNav';
import { useKeptScroll } from '../useKeptScroll';
import { ManageList } from '../manage/ManageList';
import { PAGE_SIZE, type SortKey } from '../../services/manageList';
import { type EditionStatus, editionStatusWords, messageOf } from './types';

export interface ArchiveEditionsProps {
  query: string;
  status: EditionStatus;
  onEventsChanged?: () => void;
  sort?: SortKey;
  artistNames?: string[];
  renderEditionDetail: (args: {
    edition: Edition;
    onEditLineup: () => void;
    onFactsSaved: (next: Edition) => void;
    onStartMerge: () => void;
  }) => React.ReactNode;
}

export const ArchiveEditions: React.FC<ArchiveEditionsProps> = ({
  query,
  status,
  onEventsChanged,
  artistNames,
  sort,
  renderEditionDetail,
}) => {
  // The list kit's sort for editions: A to Z, Z to A, or the newest year (the server's default).
  const serverSort: 'recent' | 'az' | 'za' = sort === 'az' || sort === 'za' ? sort : 'recent';
  const [pageNo, setPageNo] = useState(1);
  useEffect(() => {
    setPageNo(1);
  }, [query, status, serverSort]);
  // The page is the first 200 matches of the filter (searched across the whole catalog); `total` counts every match.
  const [debouncedQuery, setDebouncedQuery] = useState(query);
  const [page, setPage] = useState<{ editions: CanonicalEditionSummary[]; total: number; hasMore: boolean } | null>(null);
  const [detail, setDetail] = useState<Edition | null>(null);
  const detailRef = useRef<Edition | null>(null);
  detailRef.current = detail;
  // Edit lineup: the review screen, seeded from the saved edition (canonical mode).
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Merge selection mode
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [mergeEditions, setMergeEditions] = useState<Edition[] | null>(null);
  const [loadingMerge, setLoadingMerge] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), 300);
    return () => window.clearTimeout(t);
  }, [query]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setPage(
          await canonicalApi.editions(debouncedQuery, status, signal, { offset: (pageNo - 1) * PAGE_SIZE, limit: PAGE_SIZE, sort: serverSort }),
        );
        setError(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(messageOf(err));
      }
    },
    [debouncedQuery, status, pageNo, serverSort],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const openEdition = useCallback(async (id: string) => {
    setError(null);
    try {
      setDetail((await canonicalApi.edition(id)).edition);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  const handleBackToEditions = useCallback(() => {
    if (typeof window !== 'undefined' && window.history.state?.fromManageList) {
      window.history.back();
    } else {
      const url = buildManageUrl(
        { scope: 'archive', section: 'editions', status, q: query || undefined },
        typeof window !== 'undefined' ? window.location.pathname : '/app',
      );
      window.history.replaceState(null, '', url);
      rememberManageSearch(new URL(url, window.location.origin).search);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  }, [status, query]);

  useEffect(() => {
    const syncFromUrl = () => {
      const params = parseManageParams(window.location.search);
      if (params.edition) {
        if (detailRef.current?.id !== params.edition) {
          void openEdition(params.edition);
        }
      } else if (detailRef.current) {
        setDetail(null);
      }
    };
    syncFromUrl();
    window.addEventListener('popstate', syncFromUrl);
    return () => window.removeEventListener('popstate', syncFromUrl);
  }, [openEdition]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startSelectedMerge = async () => {
    if (selectedIds.size < 2 || loadingMerge) return;
    setLoadingMerge(true);
    setError(null);
    try {
      const loaded = await Promise.all([...selectedIds].map((id) => canonicalApi.edition(id).then((r) => r.edition)));
      setMergeEditions(loaded);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setLoadingMerge(false);
    }
  };

  useKeptScroll('archive:editions', !detail, page !== null);

  if (detail && editing) {
    return (
      <LineupReview
        job={reviewSubjectFromEdition(detail)}
        mode="canonical"
        edition={detail}
        artistNames={artistNames}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          void openEdition(detail.id);
          onEventsChanged?.();
        }}
      />
    );
  }

  if (detail) {
    return (
      <div className="space-y-4">
        <a
          href={buildManageUrl(
            { scope: 'archive', section: 'editions', status, q: query || undefined },
            typeof window !== 'undefined' ? window.location.pathname : '/app',
          )}
          onClick={(e) => {
            if (isModifiedClick(e)) return;
            e.preventDefault();
            handleBackToEditions();
          }}
          className="text-sm text-accent hover:underline"
        >
          ← Back to editions
        </a>
        {renderEditionDetail({
          edition: detail,
          onEditLineup: () => setEditing(true),
          onFactsSaved: (next) => {
            setDetail(next);
            onEventsChanged?.();
          },
          onStartMerge: () => setMergeEditions([detail]),
        })}
        {mergeEditions && (
          <MergeEditionModal
            initialEditions={mergeEditions}
            onClose={() => setMergeEditions(null)}
            onMerged={(kept) => {
              setMergeEditions(null);
              void load();
              const url = editionUrl(kept.id, { status, q: query || undefined });
              window.history.replaceState({ fromManageList: window.history.state?.fromManageList }, '', url);
              rememberManageSearch(new URL(url, window.location.origin).search);
              setDetail(kept);
              onEventsChanged?.();
            }}
          />
        )}
      </div>
    );
  }

  return (
    <section className="space-y-2">
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {page === null ? (
        <Equalizer />
      ) : page.editions.length === 0 ? (
        <p className="text-sm text-text-muted">{query || status !== 'all' ? 'No editions match.' : 'No editions yet. Find a lineup under Lineup lookups to add one.'}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {selectMode && (
                <>
                  <span className="font-mono text-xs tabular-nums text-text-muted">{selectedIds.size} selected</span>
                  <Button
                    variant="primary"
                    disabled={selectedIds.size < 2 || loadingMerge}
                    onClick={() => void startSelectedMerge()}
                  >
                    {loadingMerge && <Equalizer size="sm" />} Merge selected…
                  </Button>
                </>
              )}
              <Button
                onClick={() => {
                  setSelectMode((v) => !v);
                  setSelectedIds(new Set());
                }}
              >
                {selectMode ? 'Cancel' : 'Select to merge'}
              </Button>
            </div>
          </div>
          <ManageList
            items={page.editions}
            total={page.total}
            page={pageNo}
            onPage={(p) => {
              setPageNo(p);
              window.scrollTo({ top: 0 });
            }}
            noun={{ one: 'edition', many: 'editions' }}
            grouped={serverSort !== 'recent'}
            renderRow={(e) => {
              const url = editionUrl(e.id, { status, q: query || undefined });
              const checked = selectedIds.has(e.id);
              const dateSummary = e.weekends.length > 1
                ? `${e.weekends.length} weekends`
                : e.startDate;
              const placeSummary = [e.venue, e.city].filter(Boolean).join(' · ');
              return (
                <Ledger.Row key={e.id} className="flex items-center p-0">
                  {selectMode && (
                    <label className="flex cursor-pointer items-center pl-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(e.id)}
                        aria-label={`Select ${e.name}`}
                        className="h-4 w-4 accent-[var(--accent)]"
                      />
                    </label>
                  )}
                  <a
                    href={url}
                    onClick={(eNav) => {
                      if (selectMode) {
                        eNav.preventDefault();
                        toggleSelect(e.id);
                        return;
                      }
                      if (isModifiedClick(eNav)) return;
                      eNav.preventDefault();
                      window.history.pushState({ fromManageList: true }, '', url);
                      rememberManageSearch(new URL(url, window.location.origin).search);
                      window.dispatchEvent(new PopStateEvent('popstate'));
                    }}
                    className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 px-3 py-2.5 text-left text-sm row-hover"
                  >
                    <span className="font-medium text-text">{e.name}</span>
                    {e.seriesName && (
                      <span className="text-xs text-accent">
                        {e.seriesName}{e.seriesBrand ? ` · ${e.seriesBrand}` : ''}
                      </span>
                    )}
                    {(dateSummary || placeSummary) ? (
                      <span className="text-xs text-text-muted">
                        {dateSummary && <span className="font-mono tabular-nums">{dateSummary}</span>}
                        {dateSummary && placeSummary && ' · '}
                        {placeSummary}
                      </span>
                    ) : (
                      <span className="text-xs text-text-muted">Details missing</span>
                    )}
                    <span className="ml-auto font-mono text-xs tabular-nums text-text-muted">{e.performanceCount} billed · {editionStatusWords(e.status).split(' (')[0].toLowerCase()}{e.hasSetTimes ? ' · set times' : ''}</span>
                  </a>
                </Ledger.Row>
              );
            }}
          />
        </>
      )}
      {mergeEditions && (
        <MergeEditionModal
          initialEditions={mergeEditions}
          onClose={() => setMergeEditions(null)}
          onMerged={(kept) => {
            setMergeEditions(null);
            setSelectMode(false);
            setSelectedIds(new Set());
            void load();
            const url = editionUrl(kept.id, { status, q: query || undefined });
            window.history.pushState({ fromManageList: true }, '', url);
            rememberManageSearch(new URL(url, window.location.origin).search);
            window.dispatchEvent(new PopStateEvent('popstate'));
            onEventsChanged?.();
          }}
        />
      )}
    </section>
  );
};

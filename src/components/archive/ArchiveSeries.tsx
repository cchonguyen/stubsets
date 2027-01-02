import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { canonicalApi } from '../../services/lineupApi';
import type { SeriesKind, SeriesSummary } from '../../server/lineup/types';
import { hasEffectiveLogo } from '../../services/logoUpload';
import { FestivalsImport } from '../FestivalsImport';
import { usePlaceAutofill } from '../PlaceFields';
import { SuggestInput } from '../SuggestInput';
import { buildPastPlaces, cityPickPatch, formatPlaceLabel } from '../../services/placeAutofill';
import { Button } from '../ui/Button';
import { Equalizer } from '../ui/Equalizer';
import { Ledger } from '../ui/Ledger';
import { Notice } from '../ui/Notice';
import { Pill } from '../ui/Pill';
import { Segmented } from '../ui/Segmented';
import { buildManageUrl, isModifiedClick, parseManageParams, rememberManageSearch, seriesUrl } from '../../services/manageNav';
import { useKeptScroll } from '../useKeptScroll';
import { ManageList } from '../manage/ManageList';
import type { ToolbarAction } from '../manage/ManageToolbar';
import { clampPage, letterPages, pageSlice, sortItems, type ListItem, type SortKey } from '../../services/manageList';
import { RecordLink } from '../manage/RecordLink';
import { SeriesDetail } from './SeriesDetail';
import { field, messageOf, parseAliasText } from './types';

// A series row on the list kit: the name sorts and pages it, the summary is what it shows.
type SeriesRow = ListItem & { s: SeriesSummary };

export const ArchiveSeries: React.FC<{ query: string; sort?: SortKey; onActions?: (a: { primary?: ToolbarAction; more?: ToolbarAction[] }) => void }> = ({
  query,
  sort = 'az',
  onActions,
}) => {
  const [debouncedQuery, setDebouncedQuery] = useState(query);
  const [brandFilter, setBrandFilter] = useState('');
  const [debouncedBrand, setDebouncedBrand] = useState('');
  const [seriesList, setSeriesList] = useState<SeriesSummary[] | null>(null);
  const [detailSlug, setDetailSlug] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return parseManageParams(window.location.search).series ?? null;
  });
  const detailSlugRef = useRef<string | null>(detailSlug);
  detailSlugRef.current = detailSlug;

  const [creating, setCreating] = useState(false);
  const [importingFestivals, setImportingFestivals] = useState(false);
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [query, brandFilter, sort]);
  const [newKind, setNewKind] = useState<SeriesKind>('festival');
  const [newName, setNewName] = useState('');
  const [newBrand, setNewBrand] = useState('');
  const [newCity, setNewCity] = useState('');
  const [newRegion, setNewRegion] = useState('');
  const [newCountry, setNewCountry] = useState('');
  const [newAliases, setNewAliases] = useState('');
  const [newLineupUrl, setNewLineupUrl] = useState('');
  const [savingNew, setSavingNew] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const seriesPastPlaces = useMemo(() => buildPastPlaces(seriesList ?? []), [seriesList]);
  const { setCityQuery, citySuggestions, mapOffer } = usePlaceAutofill({
    city: newCity,
    region: newRegion,
    country: newCountry,
    pastCities: seriesPastPlaces.cities,
    enabled: creating && newKind === 'festival',
  });

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), 300);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedBrand(brandFilter), 300);
    return () => window.clearTimeout(t);
  }, [brandFilter]);

  const loadSeries = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await canonicalApi.series(debouncedQuery, debouncedBrand, signal);
        setSeriesList(res.series);
        setError(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(messageOf(err));
      }
    },
    [debouncedQuery, debouncedBrand],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSeries(controller.signal);
    return () => controller.abort();
  }, [loadSeries]);

  useEffect(() => {
    const syncFromUrl = () => {
      const params = parseManageParams(window.location.search);
      setDetailSlug(params.series ?? null);
    };
    syncFromUrl();
    window.addEventListener('popstate', syncFromUrl);
    return () => window.removeEventListener('popstate', syncFromUrl);
  }, []);

  const handleBackToSeries = useCallback(() => {
    if (typeof window !== 'undefined' && window.history.state?.fromManageList) {
      window.history.back();
    } else {
      const url = buildManageUrl(
        { scope: 'archive', section: 'series', q: query || undefined },
        typeof window !== 'undefined' ? window.location.pathname : '/app',
      );
      window.history.replaceState(null, '', url);
      rememberManageSearch(new URL(url, window.location.origin).search);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  }, [query]);

  const openSeries = (slug: string) => {
    const url = seriesUrl(slug, { q: query || undefined });
    window.history.pushState({ fromManageList: true }, '', url);
    rememberManageSearch(new URL(url, window.location.origin).search);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  const createNewSeries = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || savingNew) return;
    setSavingNew(true);
    setError(null);
    setNotice(null);
    try {
      const created = await canonicalApi.createSeries({
        name: newName.trim(),
        kind: newKind,
        ...(newBrand.trim() ? { brand: newBrand.trim() } : {}),
        ...(newKind === 'festival' && newCity.trim() ? { city: newCity.trim() } : {}),
        ...(newKind === 'festival' && newRegion.trim() ? { region: newRegion.trim() } : {}),
        ...(newKind === 'festival' && newCountry.trim() ? { country: newCountry.trim() } : {}),
        ...(parseAliasText(newAliases).length ? { aliases: parseAliasText(newAliases) } : {}),
        ...(newLineupUrl.trim() ? { lineupUrl: newLineupUrl.trim() } : {}),
      });
      setNewKind('festival');
      setNewName('');
      setNewBrand('');
      setNewCity('');
      setNewRegion('');
      setNewCountry('');
      setNewAliases('');
      setNewLineupUrl('');
      setCreating(false);
      setNotice(`Created series "${created.name}".`);
      await loadSeries();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSavingNew(false);
    }
  };

  useKeptScroll('archive:series', !detailSlug, seriesList !== null);

  // The toolbar actions for this list. None while a series is open.
  useEffect(() => {
    if (detailSlug) {
      onActions?.({});
      return;
    }
    onActions?.({
      primary: { label: 'Import festivals', onClick: () => setImportingFestivals(true) },
      more: [{ label: creating ? 'Cancel new series' : 'New series', onClick: () => setCreating((v) => !v) }],
    });
    return () => onActions?.({});
  }, [onActions, creating, detailSlug]);

  if (detailSlug) {
    return (
      <div className="space-y-4">
        <a
          href={buildManageUrl(
            { scope: 'archive', section: 'series', q: query || undefined },
            typeof window !== 'undefined' ? window.location.pathname : '/app',
          )}
          onClick={(e) => {
            if (isModifiedClick(e)) return;
            e.preventDefault();
            handleBackToSeries();
          }}
          className="inline-flex min-h-11 items-center text-sm text-accent hover:underline sm:min-h-9"
        >
          ← Back to series
        </a>
        <SeriesDetail
          slug={detailSlug}
          allSeries={seriesList ?? []}
          onUpdated={() => void loadSeries()}
          onMerged={(keepSlug) => {
            void loadSeries();
            const url = seriesUrl(keepSlug, { q: query || undefined });
            window.history.replaceState({ fromManageList: window.history.state?.fromManageList }, '', url);
            rememberManageSearch(new URL(url, window.location.origin).search);
            window.dispatchEvent(new PopStateEvent('popstate'));
          }}
        />
      </div>
    );
  }

  const [kindFilter, setKindFilter] = useState<'all' | 'festival' | 'tour'>('all');
  const [logoFilter, setLogoFilter] = useState<'all' | 'missing'>('all');
  const brands = [...new Set((seriesList ?? []).map((s) => s.brand).filter((b): b is string => Boolean(b)))].sort();

  const filteredSeries = (seriesList ?? []).filter((s) => {
    const kindOk = kindFilter === 'all' ? true : kindFilter === 'tour' ? s.kind === 'tour' : s.kind !== 'tour';
    if (!kindOk) return false;
    if (logoFilter === 'missing') return s.kind !== 'tour' && !hasEffectiveLogo(s);
    return true;
  });
  const rowItems: SeriesRow[] = filteredSeries.map((s) => ({ id: s.slug, name: s.name, count: s.editionCount, s }));
  const sorted = sortItems<SeriesRow>(rowItems, sort);
  const pageNow = clampPage(page, sorted.length);
  const rows = pageSlice(sorted, pageNow);
  const letters = sort === 'az' || sort === 'za' ? letterPages(sorted) : undefined;

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          compact
          label="Filter series by type"
          value={kindFilter}
          onChange={(v) => {
            setKindFilter(v as 'all' | 'festival' | 'tour');
            setPage(1);
          }}
          options={[
            { value: 'all', label: 'All' },
            { value: 'festival', label: 'Festivals' },
            { value: 'tour', label: 'Tours' },
          ]}
        />
        <Segmented
          compact
          label="Filter series by logo"
          value={logoFilter}
          onChange={(v) => {
            setLogoFilter(v as 'all' | 'missing');
            setPage(1);
          }}
          options={[
            { value: 'all', label: 'All logos' },
            { value: 'missing', label: 'Missing logo' },
          ]}
        />
        <input
          type="search"
          aria-label="Filter series by brand"
          placeholder="Filter by brand…"
          value={brandFilter}
          onChange={(e) => setBrandFilter(e.target.value)}
          list="archive-series-brands"
          className={`${field} w-48`}
        />
        <datalist id="archive-series-brands">
          {brands.map((b) => (
            <option key={b} value={b} />
          ))}
        </datalist>
      </div>

      {importingFestivals && (
        <FestivalsImport onClose={() => setImportingFestivals(false)} onDone={() => void loadSeries()} />
      )}

      {creating && (
        <form onSubmit={(e) => void createNewSeries(e)} className="space-y-3 rounded-card border border-line bg-surface-1 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-base font-normal text-text">Create series</h3>
            <div className="flex items-center gap-2">
              <span className="text-[11px] uppercase text-text-muted">Type</span>
              <Segmented
                label="Series type"
                value={newKind}
                onChange={setNewKind}
                options={[
                  { value: 'festival', label: 'Festival' },
                  { value: 'tour', label: 'Tour' },
                ]}
              />
            </div>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="space-y-1 text-xs text-text-muted">
              <span className="block text-[11px] uppercase text-text-muted">Name *</span>
              <input
                required
                className={`${field} w-full`}
                placeholder="e.g. EDC Las Vegas"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs text-text-muted">
              <span className="block text-[11px] uppercase text-text-muted">Brand (optional)</span>
              <SuggestInput
                className={`${field} w-full`}
                placeholder="e.g. Insomniac"
                value={newBrand}
                suggestions={brands}
                onChange={(e) => setNewBrand(e.target.value)}
                onPick={(b) => setNewBrand(b)}
              />
            </label>
            {newKind === 'festival' ? (
              <>
                <label className="space-y-1 text-xs text-text-muted">
                  <span className="block text-[11px] uppercase text-text-muted">City (optional)</span>
                  <SuggestInput
                    className={`${field} w-full`}
                    placeholder="e.g. Las Vegas"
                    value={newCity}
                    suggestions={citySuggestions}
                    onChange={(e) => {
                      setNewCity(e.target.value);
                      setCityQuery(e.target.value);
                    }}
                    onPick={(picked) => {
                      const patch = cityPickPatch(picked, seriesPastPlaces.places, newCountry);
                      setNewCity(patch.city ?? '');
                      setNewRegion(patch.region ?? '');
                      if (patch.country !== undefined) setNewCountry(patch.country ?? '');
                      setCityQuery(patch.city ?? '');
                    }}
                  />
                </label>
                <div className="space-y-1 text-xs text-text-muted">
                  <label className="block space-y-1">
                    <span className="block text-[11px] uppercase text-text-muted">State (optional)</span>
                    <input
                      className={`${field} w-full`}
                      placeholder="NV, or the region"
                      value={newRegion}
                      onChange={(e) => setNewRegion(e.target.value)}
                    />
                  </label>
                  {mapOffer && (
                    <button
                      type="button"
                      onClick={() => {
                        if (mapOffer.patch.city) setNewCity(mapOffer.patch.city);
                        if (mapOffer.patch.region) setNewRegion(mapOffer.patch.region);
                        if (mapOffer.patch.country) setNewCountry(mapOffer.patch.country);
                      }}
                      className="block text-left text-xs text-accent hover:underline"
                    >
                      Use “{mapOffer.value}” from {mapOffer.from}
                    </button>
                  )}
                </div>
                <label className="space-y-1 text-xs text-text-muted">
                  <span className="block text-[11px] uppercase text-text-muted">Country (optional)</span>
                  <input
                    className={`${field} w-full`}
                    placeholder="e.g. United States"
                    value={newCountry}
                    onChange={(e) => setNewCountry(e.target.value)}
                  />
                </label>
              </>
            ) : (
              <p className="text-xs text-text-muted sm:col-span-2">
                Tour series are location-agnostic; each stop carries its own venue and city.
              </p>
            )}
            <label className="space-y-1 text-xs text-text-muted">
              <span className="block text-[11px] uppercase text-text-muted">Aliases (comma-separated)</span>
              <input
                className={`${field} w-full`}
                placeholder="e.g. EDC, EDCLV"
                value={newAliases}
                onChange={(e) => setNewAliases(e.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs text-text-muted">
              <span className="block text-[11px] uppercase text-text-muted">Lineup URL (optional)</span>
              <input
                className={`${field} w-full`}
                placeholder="https://…"
                value={newLineupUrl}
                onChange={(e) => setNewLineupUrl(e.target.value)}
              />
            </label>
          </div>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={savingNew || !newName.trim()}>
              {savingNew && <Equalizer size="sm" />} Create series
            </Button>
          </div>
        </form>
      )}

      {notice && <Notice tone="success">{notice}</Notice>}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}

      {seriesList === null ? (
        <span role="status" aria-label="Loading series" className="inline-flex items-center text-text-muted">
          <Equalizer />
        </span>
      ) : seriesList.length === 0 ? (
        <p className="text-sm text-text-muted">{query || brandFilter ? 'No series match.' : 'No series yet.'}</p>
      ) : (
        <ManageList
          items={rows}
          total={sorted.length}
          page={pageNow}
          onPage={(p) => {
            setPage(p);
            window.scrollTo({ top: 0 });
          }}
          noun={{ one: 'series', many: 'series' }}
          letters={letters}
          grouped={sort === 'az' || sort === 'za'}
          renderRow={({ s }) => {
            const url = seriesUrl(s.slug, { q: query || undefined });
            const place = s.kind !== 'tour' ? formatPlaceLabel(s) : '';
            return (
              <Ledger.Row key={s.slug} edge={s.kind === 'festival' ? 'festival' : s.kind === 'tour' ? 'show' : 'none'} className="row-hover hover:border-l-4">
                <RecordLink
                  href={url}
                  onOpen={() => openSeries(s.slug)}
                  className="flex w-full flex-wrap items-center gap-2 px-3 py-2.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                >
                  <span className="font-medium text-text">{s.name}</span>
                  <Pill tone="neutral">{s.kind === 'tour' ? 'Tour' : s.kind === 'festival' ? 'Festival' : 'Not set'}</Pill>
                  {s.brand && <Pill tone="accent">{s.brand}</Pill>}
                  {place && <span className="text-xs text-text-muted">{place}</span>}
                  {s.aliases && s.aliases.length > 0 && (
                    <span className="text-xs text-text-faint">AKA {s.aliases.join(', ')}</span>
                  )}
                  <span className="ml-auto font-mono text-xs tabular-nums text-text-muted">
                    {s.editionCount} {s.editionCount === 1 ? 'edition' : 'editions'}
                  </span>
                </RecordLink>
              </Ledger.Row>
            );
          }}
        />
      )}
    </section>
  );
};

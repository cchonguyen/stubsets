import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { canonicalApi, SOURCE_LABELS } from '../../services/lineupApi';
import type { SeriesKind, SeriesRecord, SeriesSummary, SourceType } from '../../server/lineup/types';
import type { CanonicalEditionSummary } from '../../server/entities/canonicalManage';
import { LogoUploadPanel } from '../LogoUploadPanel';
import { TourImport } from '../TourImport';
import { usePlaceAutofill } from '../PlaceFields';
import { SuggestInput } from '../SuggestInput';
import { weekendLabel } from '../../services/format';
import { buildPastPlaces, cityPickPatch, formatPlaceLabel, unanimousPlace } from '../../services/placeAutofill';
import { seriesDisplayName } from '../../services/series';
import { Button } from '../ui/Button';
import { Equalizer } from '../ui/Equalizer';
import { Ledger } from '../ui/Ledger';
import { TourLedger } from '../TourLedger';
import { Notice } from '../ui/Notice';
import { Pill } from '../ui/Pill';
import { Segmented } from '../ui/Segmented';
import { brandUrl, canonicalArtistUrl, editionUrl } from '../../services/manageNav';
import {
  SOURCE_PRIORITY_OPTIONS,
  editionStatusWords,
  field,
  messageOf,
  openEditionLink,
  parseAliasText,
  useCanonicalArtistLookup,
} from './types';

export const SeriesDetail: React.FC<{
  slug: string;
  allSeries: SeriesSummary[];
  onUpdated: () => void;
  onMerged: (keepSlug: string) => void;
}> = ({ slug, allSeries, onUpdated, onMerged }) => {
  const [series, setSeries] = useState<SeriesRecord | null>(null);
  const [editions, setEditions] = useState<CanonicalEditionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [importing, setImporting] = useState(false);
  // null = Not set: a series with no type yet is saved without one, never as festival (series type fix).
  const [kind, setKind] = useState<SeriesKind | null>(null);
  const [name, setName] = useState('');
  const [brand, setBrand] = useState('');
  const [artistKeys, setArtistKeys] = useState<string[]>([]);
  const [artistInput, setArtistInput] = useState('');
  const [qualifier, setQualifier] = useState('');
  const artistLookup = useCanonicalArtistLookup();
  const [city, setCity] = useState('');
  const [region, setRegion] = useState('');
  const [country, setCountry] = useState('');
  const [aliases, setAliases] = useState('');
  const [lineupUrl, setLineupUrl] = useState('');
  const [sourcePriority, setSourcePriority] = useState<SourceType[]>([]);
  const [saving, setSaving] = useState(false);

  const [merging, setMerging] = useState(false);
  const [targetSlug, setTargetSlug] = useState('');
  const [mergeBusy, setMergeBusy] = useState(false);

  const seriesBrands = useMemo(
    () => [...new Set(allSeries.map((s) => s.brand).filter((b): b is string => Boolean(b)))].sort(),
    [allSeries],
  );
  const seriesPastPlaces = useMemo(() => buildPastPlaces(allSeries), [allSeries]);
  const editionsPlace = useMemo(() => unanimousPlace(editions), [editions]);
  const { setCityQuery, citySuggestions, mapOffer } = usePlaceAutofill({
    city,
    region,
    country,
    pastCities: seriesPastPlaces.cities,
    enabled: editing && kind !== 'tour',
  });

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await canonicalApi.seriesEditions(slug);
      setSeries(res.series);
      setEditions(res.editions);
      setKind(res.series.kind === 'tour' || res.series.kind === 'festival' ? res.series.kind : null);
      setName(res.series.name);
      setBrand(res.series.brand ?? '');
      setArtistKeys(res.series.artistKeys ?? []);
      setArtistInput('');
      setQualifier(res.series.qualifier ?? '');
      setCity(res.series.city ?? '');
      setRegion(res.series.region ?? '');
      setCountry(res.series.country ?? '');
      setAliases((res.series.aliases ?? []).join(', '));
      setLineupUrl(res.series.lineupUrl ?? '');
      setSourcePriority(res.series.sourcePriority ?? []);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const togglePriority = (src: SourceType) => {
    setSourcePriority((prev) => (prev.includes(src) ? prev.filter((x) => x !== src) : [...prev, src]));
  };

  // With a brand and a place or tour name, the name is built from them and not typed (series cleanup).
  const builtName =
    brand.trim() && qualifier.trim() ? seriesDisplayName({ name, brand, qualifier, kind: kind ?? undefined }) : null;

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!(builtName ?? name).trim() || saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await canonicalApi.updateSeries(slug, {
        name: (builtName ?? name).trim(),
        ...(kind ? { kind } : {}),
        brand: brand.trim() || null,
        artistKeys,
        qualifier: qualifier.trim() || null,
        ...(kind !== 'tour'
          ? {
              city: city.trim() || null,
              region: region.trim() || null,
              country: country.trim() || null,
            }
          : { city: null, region: null, country: null }),
        aliases: parseAliasText(aliases),
        lineupUrl: lineupUrl.trim() || null,
        sourcePriority,
      });
      setSeries(updated);
      setEditing(false);
      setNotice('Series updated.');
      onUpdated();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  };

  const runMerge = async () => {
    if (!targetSlug || mergeBusy) return;
    setMergeBusy(true);
    setError(null);
    try {
      await canonicalApi.mergeSeries(targetSlug, slug);
      onMerged(targetSlug);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setMergeBusy(false);
    }
  };

  if (loading && !series) {
    return (
      <span role="status" aria-label="Loading series" className="inline-flex items-center text-text-muted">
        <Equalizer />
      </span>
    );
  }
  if (!series) return <p role="alert" className="text-sm text-bad">{error ?? 'Series not found.'}</p>;

  const mergeTargets = allSeries.filter((s) => s.slug !== slug);
  const seriesPlaceLabel = series.kind !== 'tour' ? formatPlaceLabel(series) : '';
  const seriesPlaceEmpty = !city.trim() && !region.trim() && !country.trim();

  return (
    <div className="space-y-4">
      {(series.brand || (series.artistKeys && series.artistKeys.length > 0)) && (
        <nav aria-label="Series hierarchy" className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
          {series.brand && (
            series.brandId ? (
              <a
                href={brandUrl(series.brandId)}
                onClick={(ev) => openEditionLink(ev, brandUrl(series.brandId!))}
                className="font-medium text-accent hover:underline"
              >
                {series.brand}
              </a>
            ) : (
              <span className="font-medium text-text">{series.brand}</span>
            )
          )}
          {series.brand && series.artistKeys && series.artistKeys.length > 0 && <span aria-hidden>·</span>}
          {series.artistKeys?.map((k, idx) => (
            <React.Fragment key={k}>
              {idx > 0 && <span aria-hidden>,</span>}
              <a
                href={canonicalArtistUrl(k)}
                onClick={(ev) => openEditionLink(ev, canonicalArtistUrl(k))}
                className="font-medium text-accent hover:underline"
              >
                {artistLookup.labelOf(k)}
              </a>
            </React.Fragment>
          ))}
          <span aria-hidden>›</span>
          <span className="text-text">{series.name}</span>
        </nav>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-display text-xl font-normal text-text">{series.name}</h3>
            <Pill tone="neutral">{series.kind === 'tour' ? 'Tour' : series.kind === 'festival' ? 'Festival' : 'Not set'}</Pill>
            {series.brand && (
              series.brandId ? (
                <a href={brandUrl(series.brandId)} onClick={(ev) => openEditionLink(ev, brandUrl(series.brandId!))} className="hover:underline">
                  <Pill tone="accent">{series.brand}</Pill>
                </a>
              ) : (
                <Pill tone="accent">{series.brand}</Pill>
              )
            )}
            {seriesPlaceLabel && <span className="text-xs text-text-muted">{seriesPlaceLabel}</span>}
          </div>
          <p className="font-mono text-xs text-text-faint">Slug: {series.slug}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!editing && <Button onClick={() => setEditing(true)}>Edit series</Button>}
          {series.kind === 'tour' && <Button onClick={() => setImporting(true)}>Import a tour</Button>}
          {series.kind === 'festival' && <Button onClick={() => setImporting(true)}>Import a festival</Button>}
          {mergeTargets.length > 0 && (
            <Button onClick={() => setMerging((v) => !v)}>
              {merging ? 'Cancel merge' : 'Merge into…'}
            </Button>
          )}
        </div>
      </div>

      {importing && (
        <TourImport
          kind={series.kind === 'festival' ? 'festival' : 'tour'}
          seriesSlug={series.slug}
          seriesName={series.name}
          onClose={() => setImporting(false)}
          onDone={() => onUpdated()}
        />
      )}
      {notice && <Notice tone="success">{notice}</Notice>}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}

      {series.kind !== 'tour' && (
        <LogoUploadPanel
          scope="series"
          name={series.name}
          ownLogo={{
            key: series.logoKey,
            width: series.logoWidth,
            height: series.logoHeight,
            treatment: series.logoTreatment,
          }}
          inheritedLogo={{
            key: series.brandLogoKey,
            width: series.brandLogoWidth,
            height: series.brandLogoHeight,
            treatment: series.brandLogoTreatment,
            sourceName: series.brand,
          }}
          onUpload={async (payload) => {
            const res = await canonicalApi.uploadSeriesLogo(series.slug, payload);
            setSeries(res.series);
            setNotice('Series logo updated.');
            onUpdated();
          }}
          onRemove={async () => {
            const res = await canonicalApi.removeSeriesLogo(series.slug);
            setSeries(res.series);
            setNotice(series.brandLogoKey ? 'Cleared series logo override; reverted to brand logo.' : 'Removed series logo.');
            onUpdated();
          }}
        />
      )}

      {merging && (
        <div className="space-y-2 rounded-card border border-line bg-warn-soft p-3 text-sm text-text">
          <p className="font-semibold text-text">Merge "{series.name}" into another series</p>
          <p className="text-xs text-text-muted">
            All attached editions move onto the target series, and "{series.name}" plus its aliases are kept as aliases on the target.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Target series"
              value={targetSlug}
              onChange={(e) => setTargetSlug(e.target.value)}
              className={`${field} min-w-[14rem] flex-1`}
            >
              <option value="">Choose target series…</option>
              {mergeTargets.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.name}{s.brand ? ` (${s.brand})` : ''} · {s.editionCount} editions
                </option>
              ))}
            </select>
            <Button variant="primary" onClick={() => void runMerge()} disabled={!targetSlug || mergeBusy}>
              {mergeBusy && <Equalizer size="sm" />} Merge series
            </Button>
          </div>
        </div>
      )}

      {editing ? (
        <form onSubmit={(e) => void saveEdit(e)} className="space-y-3 rounded-card border border-line bg-surface-1 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] uppercase text-text-muted">Type</span>
            <Segmented
              label="Series type"
              value={kind ?? ''}
              onChange={(v) => setKind(v as SeriesKind)}
              options={[
                { value: 'festival', label: 'Festival' },
                { value: 'tour', label: 'Tour' },
              ]}
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs text-text-muted">
              <span className="block text-[11px] uppercase text-text-muted">Name</span>
              <input
                required
                readOnly={builtName !== null}
                title={builtName !== null ? 'Built from the brand and the place or tour name.' : undefined}
                className={`${field} w-full`}
                value={builtName ?? name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="space-y-1 text-xs text-text-muted">
              <span className="block text-[11px] uppercase text-text-muted">Brand</span>
              <SuggestInput
                className={`${field} w-full`}
                placeholder="Optional"
                value={brand}
                suggestions={seriesBrands}
                onChange={(e) => setBrand(e.target.value)}
                onPick={(b) => setBrand(b)}
              />
            </label>
            <label className="space-y-1 text-xs text-text-muted">
              <span className="block text-[11px] uppercase text-text-muted">{kind === 'tour' ? 'Tour name' : 'Place'}</span>
              <input
                className={`${field} w-full`}
                placeholder={kind === 'tour' ? 'Optional, e.g. Duality Tour' : 'Optional, e.g. SoCal'}
                value={qualifier}
                onChange={(e) => setQualifier(e.target.value)}
                maxLength={120}
              />
            </label>
            <div className="space-y-1 text-xs text-text-muted">
              <span className="block text-[11px] uppercase text-text-muted">Headlining artists</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {artistKeys.map((k) => (
                  <Pill key={k} tone="neutral">
                    {artistLookup.labelOf(k)}
                    <button
                      type="button"
                      aria-label={`Remove ${artistLookup.labelOf(k)}`}
                      className="inline-flex min-h-5 min-w-5 items-center justify-center text-text-muted hover:text-text"
                      onClick={() => setArtistKeys((prev) => prev.filter((x) => x !== k))}
                    >
                      <X className="h-3 w-3" aria-hidden />
                    </button>
                  </Pill>
                ))}
                <SuggestInput
                  aria-label="Add headlining artist"
                  className={`${field} w-48`}
                  placeholder="Add artist…"
                  value={artistInput}
                  suggestions={artistLookup.names}
                  onChange={(e) => setArtistInput(e.target.value)}
                  onPick={(picked) => {
                    const key = artistLookup.keyOf(picked);
                    if (key && !artistKeys.includes(key)) setArtistKeys((prev) => [...prev, key]);
                    setArtistInput('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && artistInput.trim()) {
                      e.preventDefault();
                      const key = artistLookup.keyOf(artistInput);
                      if (key && !artistKeys.includes(key)) setArtistKeys((prev) => [...prev, key]);
                      setArtistInput('');
                    }
                  }}
                />
              </div>
            </div>
            {kind !== 'tour' ? (
              <>
                <label className="space-y-1 text-xs text-text-muted">
                  <span className="block text-[11px] uppercase text-text-muted">City</span>
                  <SuggestInput
                    className={`${field} w-full`}
                    placeholder="Optional"
                    value={city}
                    suggestions={citySuggestions}
                    onChange={(e) => {
                      setCity(e.target.value);
                      setCityQuery(e.target.value);
                    }}
                    onPick={(picked) => {
                      const patch = cityPickPatch(picked, seriesPastPlaces.places, country);
                      setCity(patch.city ?? '');
                      setRegion(patch.region ?? '');
                      if (patch.country !== undefined) setCountry(patch.country ?? '');
                      setCityQuery(patch.city ?? '');
                    }}
                  />
                </label>
                <div className="space-y-1 text-xs text-text-muted">
                  <label className="block space-y-1">
                    <span className="block text-[11px] uppercase text-text-muted">State</span>
                    <input
                      className={`${field} w-full`}
                      placeholder="NV, or the region"
                      value={region}
                      onChange={(e) => setRegion(e.target.value)}
                    />
                  </label>
                  {mapOffer && (
                    <button
                      type="button"
                      onClick={() => {
                        if (mapOffer.patch.city) setCity(mapOffer.patch.city);
                        if (mapOffer.patch.region) setRegion(mapOffer.patch.region);
                        if (mapOffer.patch.country) setCountry(mapOffer.patch.country);
                      }}
                      className="block text-left text-xs text-accent hover:underline"
                    >
                      Use “{mapOffer.value}” from {mapOffer.from}
                    </button>
                  )}
                  {seriesPlaceEmpty && editionsPlace && (
                    <button
                      type="button"
                      onClick={() => {
                        setCity(editionsPlace.city ?? '');
                        setRegion(editionsPlace.region ?? '');
                        setCountry(editionsPlace.country ?? '');
                      }}
                      className="block text-left text-xs text-accent hover:underline"
                    >
                      Use “{editionsPlace.label}” from attached editions
                    </button>
                  )}
                </div>
                <label className="space-y-1 text-xs text-text-muted">
                  <span className="block text-[11px] uppercase text-text-muted">Country</span>
                  <input
                    className={`${field} w-full`}
                    placeholder="Optional"
                    value={country}
                    onChange={(e) => setCountry(e.target.value)}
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
              <input className={`${field} w-full`} placeholder="e.g. EDC, EDCLV" value={aliases} onChange={(e) => setAliases(e.target.value)} />
            </label>
            <label className="space-y-1 text-xs text-text-muted">
              <span className="block text-[11px] uppercase text-text-muted">Lineup URL</span>
              <input className={`${field} w-full`} placeholder="https://…" value={lineupUrl} onChange={(e) => setLineupUrl(e.target.value)} />
            </label>
          </div>
          <div className="space-y-1">
            <span className="block text-[11px] uppercase text-text-muted">Source priority</span>
            <div className="flex flex-wrap gap-1.5">
              {SOURCE_PRIORITY_OPTIONS.map((src) => {
                const active = sourcePriority.includes(src);
                return (
                  <button
                    key={src}
                    type="button"
                    aria-pressed={active}
                    onClick={() => togglePriority(src)}
                    className={`min-h-11 rounded-full border px-2.5 py-0.5 text-xs sm:min-h-9 ${
                      active
                        ? 'border-transparent bg-accent-tint text-text'
                        : 'border-transparent bg-neutral-soft text-text-muted hover:text-text'
                    }`}
                  >
                    {SOURCE_LABELS[src] ?? src}
                    {active ? ` #${sourcePriority.indexOf(src) + 1}` : ''}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={saving || !name.trim()}>
              {saving ? 'Saving…' : 'Save series'}
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)} disabled={saving}>Cancel</Button>
          </div>
        </form>
      ) : (
        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-[11px] uppercase text-text-muted">Aliases</dt>
            <dd className={series.aliases?.length ? 'text-text' : 'italic text-text-faint'}>
              {series.aliases?.length ? series.aliases.join(', ') : 'None'}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase text-text-muted">Lineup URL</dt>
            <dd className="truncate">
              {series.lineupUrl ? (
                <a href={series.lineupUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                  {series.lineupUrl}
                </a>
              ) : (
                <span className="italic text-text-faint">Not set</span>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase text-text-muted">Place</dt>
            <dd className={seriesPlaceLabel ? 'text-text' : 'italic text-text-faint'}>
              {series.kind === 'tour' ? 'Location-agnostic (tour)' : seriesPlaceLabel || 'Not set'}
            </dd>
          </div>
          {series.sourcePriority && series.sourcePriority.length > 0 && (
            <div className="sm:col-span-2">
              <dt className="text-[11px] uppercase text-text-muted">Source priority</dt>
              <dd className="text-text">
                {series.sourcePriority.map((s) => SOURCE_LABELS[s] ?? s).join(' → ')}
              </dd>
            </div>
          )}
        </dl>
      )}

      <section className="space-y-2">
        <h4 className="text-sm font-semibold text-text">
          Editions (<span className="font-mono tabular-nums">{editions.length}</span>)
        </h4>
        {editions.length === 0 ? (
          <p className="text-sm text-text-muted">No editions attached to this series yet.</p>
        ) : series.kind === 'tour' ? (
          <TourLedger
            seriesSlug={slug}
            editions={editions}
            onChanged={() => void loadDetail()}
            editionHref={editionUrl}
            onOpenEdition={openEditionLink}
          />
        ) : (
          <Ledger>
            {editions.map((e) => {
              const url = editionUrl(e.id);
              const dateText = e.weekends.length > 1
                ? e.weekends.map((w) => weekendLabel(w, 'WK')).join(' · ')
                : e.startDate ?? String(e.year);
              return (
                <Ledger.Row key={e.id} edge="none" className="row-hover hover:border-l-4">
                  <a
                    href={url}
                    onClick={(ev) => openEditionLink(ev, url)}
                    className="flex w-full flex-wrap items-baseline gap-x-3 px-3 py-2.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                  >
                    <span className="font-medium text-text">{e.name}</span>
                    <span className="font-mono text-xs tabular-nums text-text-muted">
                      {[dateText, e.venue, e.city].filter(Boolean).join(' · ')}
                    </span>
                    <span className="ml-auto font-mono text-xs tabular-nums text-text-muted">
                      {e.performanceCount} billed · {editionStatusWords(e.status).split(' (')[0].toLowerCase()}
                    </span>
                  </a>
                </Ledger.Row>
              );
            })}
          </Ledger>
        )}
      </section>
    </div>
  );
};

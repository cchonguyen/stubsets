import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import {
  canonicalApi,
  FIELD_SOURCE_LABELS,
  lineupApi,
  sharedCanonicalArtistsOnce,
  SOURCE_LABELS,
  type LineupStatus,
} from '../../services/lineupApi';
import type { Edition, EditionWeekend, SeriesSummary } from '../../server/lineup/types';
import type { DetailCandidate, EventDetails } from '../../server/events/types';
import { sameCountry } from '../../server/events/regions';
import { normalizeName } from '../../server/lineup/normalizeName';
import { isEligibleStandaloneConcert, suggestEditionHeadlinersClient } from '../../services/headlinerSuggest';
import { emptyPlaceFields, type VenueLocation } from '../../server/canon/venueLocation';
import { CheckDetails, type Suggestion } from '../CheckDetails';
import { usePlaceAutofill } from '../PlaceFields';
import { SuggestInput } from '../SuggestInput';
import { shortDateRange, weekendLabel } from '../../services/format';
import { buildPastPlaces, cityPickPatch, formatPlaceLabel } from '../../services/placeAutofill';
import { seedMultiWeekends } from '../../services/weekends';
import { tourNightName } from '../../server/tours/nightName';
import { Button } from '../ui/Button';
import { Equalizer } from '../ui/Equalizer';
import { Pill } from '../ui/Pill';
import { field, messageOf } from './types';

// Edition facts (owner only). Name, dates, venue and city are edited with a required source note.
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

export const EditionFactsForm: React.FC<{ edition: Edition; onCancel: () => void; onSaved: (edition: Edition) => void }> = ({ edition, onCancel, onSaved }) => {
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
          const selSeries = seriesList.find((s) => s.slug === seriesSlug);
          const derivedTourName =
            f.key === 'name' && selSeries?.kind === 'tour'
              ? tourNightName(selSeries, {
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

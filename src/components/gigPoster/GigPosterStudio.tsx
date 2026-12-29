import React, { useEffect, useMemo, useState } from 'react';
import type { LoggedEvent } from '../../server/events/types';
import type { MemberPortraitsResponse } from '../../services/portraits';
import {
  buildGigPosterModel,
  defaultPressForTheme,
  loadGigPosterPrefs,
  POSTER_FILTERS,
  POSTER_PRESSES,
  POSTER_TEMPLATES,
  saveGigPosterPrefs,
  type GigPosterModel,
  type GigPosterOptions,
  type PosterFilter,
  type PosterPressId,
  type PosterRatio,
  type PosterScope,
  type PosterTemplateId,
} from '../../services/gigPoster';
import { isSampleMode } from '../../services/sampleMode';
import { artistHash } from '../../services/nav';
import { canSharePngFile, exportGigPosterPng } from '../../services/gigPosterCanvas';
import { Segmented } from '../ui/Segmented';
import { SwissPoster } from './SwissPoster';
import { RisoPoster } from './RisoPoster';
import { TourPoster } from './TourPoster';
import { ThermalPoster } from './ThermalPoster';
import './gigPoster.css';

export interface GigPosterStudioProps {
  events: LoggedEvent[];
  portraits?: Partial<MemberPortraitsResponse> | null;
  today: string;
  /** Years that have attended events, newest first. */
  years: number[];
  /** Synced default year (e.g. from Year in review); falls back to All-Time if empty. */
  defaultYear?: number | null;
  /** External override to jump scope to a specific year (e.g. from YearStory). */
  forcedYear?: number | null;
  /** Hard-lock shareSafe: true and hide Personal Keepsake toggle (used in Share > Event cards). */
  lockShareSafe?: boolean;
  /** Sample mode gate called on PNG download/share in /demo. */
  sample?: () => void;
  onOpenEvent?: (id: string) => void;
  onOpenArtist?: (key: string) => void;
  /** Optional export handler wired when Canvas PNG export is active. */
  onExportPng?: (model: GigPosterModel) => Promise<void> | void;
  exportBusy?: boolean;
  exportLabel?: string;
}

function defaultOpenArtist(key: string): void {
  if (typeof window === 'undefined') return;
  const nextUrl = `${window.location.pathname}?view=ranking${artistHash(key)}`;
  window.history.pushState(null, '', nextUrl);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export const GigPosterStudio: React.FC<GigPosterStudioProps> = ({
  events,
  portraits,
  today,
  years,
  defaultYear,
  forcedYear,
  lockShareSafe = false,
  sample,
  onOpenEvent,
  onOpenArtist,
  onExportPng,
  exportBusy,
  exportLabel,
}) => {
  const initialPrefs = useMemo(() => loadGigPosterPrefs(), []);
  const [internalBusy, setInternalBusy] = useState(false);
  const isBusy = exportBusy ?? internalBusy;
  const buttonLabel = exportLabel ?? (canSharePngFile() ? 'Share / Save PNG' : 'Download PNG');

  const [template, setTemplate] = useState<PosterTemplateId>(initialPrefs.template ?? 'swiss');
  const [press, setPress] = useState<PosterPressId>(() => initialPrefs.press ?? defaultPressForTheme());
  const [ratio, setRatio] = useState<PosterRatio>(initialPrefs.ratio ?? '4:5');
  const [filter, setFilter] = useState<PosterFilter>('all');
  const [scope, setScope] = useState<PosterScope>(() => {
    const y = forcedYear ?? defaultYear ?? years[0];
    return y ? { kind: 'year', year: y } : { kind: 'all_time' };
  });
  const [highlightFavorites, setHighlightFavorites] = useState(true);
  const [proportionalScale, setProportionalScale] = useState(true);
  const [showGrain, setShowGrain] = useState(initialPrefs.showGrain ?? true);
  const [showPortrait, setShowPortrait] = useState(initialPrefs.showPortrait ?? true);
  const [showLogos, setShowLogos] = useState(initialPrefs.showLogos ?? true);
  // Always boot into shareSafe: true; never persisted as false.
  const [shareSafe, setShareSafe] = useState(true);

  useEffect(() => {
    if (forcedYear && years.includes(forcedYear)) {
      setScope({ kind: 'year', year: forcedYear });
    }
  }, [forcedYear, years]);

  useEffect(() => {
    saveGigPosterPrefs({ template, press, ratio, showGrain, showPortrait, showLogos });
  }, [template, press, ratio, showGrain, showPortrait, showLogos]);

  const effectiveShareSafe = lockShareSafe ? true : shareSafe;

  const options: GigPosterOptions = useMemo(
    () => ({
      template,
      ratio,
      press,
      scope,
      filter,
      highlightFavorites,
      proportionalScale,
      misregistrationPx: template === 'riso' ? 2 : 0,
      showGrain,
      showPortrait,
      showLogos,
      shareSafe: effectiveShareSafe,
    }),
    [
      template,
      ratio,
      press,
      scope,
      filter,
      highlightFavorites,
      proportionalScale,
      showGrain,
      showPortrait,
      showLogos,
      effectiveShareSafe,
    ],
  );

  const model = useMemo(
    () =>
      buildGigPosterModel(events, options, {
        today,
        portraits,
        sampleMode: isSampleMode(),
      }),
    [events, options, today, portraits],
  );

  const handleOpenArtist = onOpenArtist ?? defaultOpenArtist;
  const handleOpenEvent = onOpenEvent ?? (() => {});

  const scopeValue = scope.kind === 'all_time' ? 'all_time' : String(scope.year);
  const handleScopeChange = (val: string) => {
    if (val === 'all_time') setScope({ kind: 'all_time' });
    else setScope({ kind: 'year', year: Number(val) });
  };

  const handleExport = async () => {
    if (model.empty || isBusy) return;
    if (sample) {
      sample();
      return;
    }
    if (onExportPng) {
      await onExportPng(model);
      return;
    }
    setInternalBusy(true);
    try {
      await exportGigPosterPng(model);
    } finally {
      setInternalBusy(false);
    }
  };

  const frameStyle = {
    '--gp-paper': model.press.paper,
    '--gp-ink': model.press.ink,
    '--gp-ink-muted': model.press.inkMuted,
    '--gp-spot1': model.press.spot1,
    '--gp-spot2': model.press.spot2,
    '--gp-blend': model.press.blendMode,
  } as React.CSSProperties;

  return (
    <div className="space-y-4">
      {/* Compact Studio Toolbar */}
      <div className="space-y-3 rounded-card border border-line bg-surface-2/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented<PosterTemplateId>
            label="Poster template"
            compact
            value={template}
            onChange={setTemplate}
            options={POSTER_TEMPLATES.map((t) => ({ value: t.id, label: t.label }))}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Segmented<PosterRatio>
              label="Aspect ratio"
              compact
              value={ratio}
              onChange={setRatio}
              options={[
                { value: '4:5', label: '4:5' },
                { value: '9:16', label: '9:16' },
              ]}
            />

            <label className="sr-only" htmlFor="gp-scope-select">
              Poster scope
            </label>
            <select
              id="gp-scope-select"
              value={scopeValue}
              onChange={(e) => handleScopeChange(e.target.value)}
              className="min-h-9 rounded-control border border-line-strong bg-surface-1 px-2.5 text-xs font-medium text-text"
            >
              {years.map((y) => (
                <option key={y} value={String(y)}>
                  {y}
                </option>
              ))}
              <option value="all_time">All-Time</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Press swatch strip */}
          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Ink and paper press">
            {POSTER_PRESSES.map((p) => {
              const active = p.id === press;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setPress(p.id)}
                  title={p.label}
                  className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                    active
                      ? 'border-accent bg-surface-1 font-semibold text-text'
                      : 'border-line bg-surface-1/60 text-text-muted hover:text-text'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border border-black/20"
                    style={{ backgroundColor: p.paper }}
                  >
                    <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: p.spot1 }} />
                  </span>
                  <span>{p.label}</span>
                </button>
              );
            })}
          </div>

          <Segmented<PosterFilter>
            label="Show filter"
            compact
            value={filter}
            onChange={setFilter}
            options={POSTER_FILTERS.map((f) => ({ value: f.id, label: f.label }))}
          />
        </div>

        {/* Fine-tune & Privacy row */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-text-muted">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={showGrain}
                onChange={(e) => setShowGrain(e.target.checked)}
              />
              Paper grain
            </label>
            {(template === 'swiss' || template === 'riso') && (
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={highlightFavorites}
                  onChange={(e) => setHighlightFavorites(e.target.checked)}
                />
                Pop favorites
              </label>
            )}
            {template === 'riso' && (
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={proportionalScale}
                  onChange={(e) => setProportionalScale(e.target.checked)}
                />
                Tier scale
              </label>
            )}
            {template === 'riso' && model.hasAvailablePortrait && (
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showPortrait}
                  onChange={(e) => setShowPortrait(e.target.checked)}
                />
                Top artist photo
              </label>
            )}
            {(template === 'swiss' || template === 'tour') && model.hasAvailableLogos && (
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showLogos}
                  onChange={(e) => setShowLogos(e.target.checked)}
                />
                Festival logos
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {lockShareSafe ? (
              <span className="rounded-full border border-line bg-surface-1 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-text-muted">
                Share-Safe
              </span>
            ) : (
              <label className="inline-flex items-center gap-1.5 text-text-muted">
                <input
                  type="checkbox"
                  checked={!shareSafe}
                  onChange={(e) => setShareSafe(!e.target.checked)}
                />
                <span>Personal Keepsake</span>
                {!shareSafe && (
                  <span className="rounded-full border border-warn/50 bg-warn-soft px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-text">
                    LOCAL ONLY · NOT ON /s/:code
                  </span>
                )}
              </label>
            )}

            <button
              type="button"
              onClick={() => void handleExport()}
              disabled={model.empty || isBusy}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-control bg-accent-fill px-3 py-1.5 text-xs font-semibold text-on-accent hover:brightness-110 disabled:opacity-50"
            >
              {isBusy ? 'Rendering…' : buttonLabel}
            </button>
          </div>
        </div>
      </div>

      {/* Poster Canvas / Empty State */}
      {model.empty ? (
        <div className="rounded-card border border-dashed border-line bg-surface-2/40 p-8 text-center">
          <p className="text-sm font-medium text-text">No attended shows match this view.</p>
          <p className="mt-1 text-xs text-text-muted">
            Switch the filter to All or choose a different year to build a poster.
          </p>
        </div>
      ) : (
        <div
          className={`gp-frame ${ratio === '9:16' ? 'gp-frame--9-16' : 'gp-frame--4-5'}`}
          style={frameStyle}
          data-poster-template={template}
          data-poster-ratio={ratio}
          data-poster-press={press}
          aria-label={`Gig poster: ${POSTER_TEMPLATES.find((t) => t.id === template)?.label} for ${model.scopeLabel}`}
        >
          {showGrain && <div aria-hidden="true" className="gp-grain" />}
          {template === 'swiss' && (
            <SwissPoster model={model} onOpenArtist={handleOpenArtist} onOpenEvent={handleOpenEvent} />
          )}
          {template === 'riso' && (
            <RisoPoster model={model} onOpenArtist={handleOpenArtist} onOpenEvent={handleOpenEvent} />
          )}
          {template === 'tour' && (
            <TourPoster model={model} onOpenArtist={handleOpenArtist} onOpenEvent={handleOpenEvent} />
          )}
          {template === 'thermal' && (
            <ThermalPoster model={model} onOpenArtist={handleOpenArtist} onOpenEvent={handleOpenEvent} />
          )}
        </div>
      )}
    </div>
  );
};

import { useEffect, useState } from 'react';
import { Check, ExternalLink, RefreshCw, Search } from 'lucide-react';
import { Equalizer } from './ui/Equalizer';
import type { BundleApplyPayload, DetailCandidate, DetailsStatus, StagedPerformer } from '../server/events/types';
import type { LineupStatus } from '../services/lineupApi';
import { getDetailsDiagnostics, setCandidateResolutionOrigin, SOURCE_LABELS, type DetailsLookupDiagnostics, type DetailsPasteDiagnostics } from '../services/lineupApi';
import { candidateDateLabel, candidateRowParts, checkedLabel, checkRows, type CheckRow } from '../services/checkDetails';
import { weekendLabel } from '../services/format';
import { formatLabel } from '../shared/formats';
import { buildPickerView, type PickerChip } from '../services/pickerGroups';
import { candidateProvenance } from '../shared/candidateProvenance';
import { Button } from './ui/Button';
import { Pill } from './ui/Pill';
import { SourceIcon } from './ui/SourceIcon';

export type FormatSelectionState =
  | { mode: 'hidden' }
  | { mode: 'default_on'; format: string; label: string; reason: string; replaceFormat: false }
  | { mode: 'confirmed'; format: string; label: string }
  | { mode: 'conflict'; currentFormat: string; currentLabel: string; format: string; label: string; reason: string; replaceFormat: true };

// 4-state inferredFormat UI rule:
// 1. current null -> checked by default (sends format)
// 2. current === inferred -> read-only confirmation pill (omitted from payload)
// 3. current !== inferred -> unchecked diff toggle (sends replaceFormat: true only when checked)
// 4. inferred null -> hidden
export function initialFormatSelection(
  currentFormat: string | null | undefined,
  inferred?: { format: string; reason: string } | null,
): FormatSelectionState {
  if (!inferred?.format) return { mode: 'hidden' };
  const label = formatLabel(inferred.format) ?? inferred.format;
  const cur = currentFormat?.trim() || null;
  if (!cur) return { mode: 'default_on', format: inferred.format, label, reason: inferred.reason, replaceFormat: false };
  if (cur === inferred.format) return { mode: 'confirmed', format: inferred.format, label };
  return {
    mode: 'conflict',
    currentFormat: cur,
    currentLabel: formatLabel(cur) ?? cur,
    format: inferred.format,
    label,
    reason: inferred.reason,
    replaceFormat: true,
  };
}

// Default checked state for stagedPerformers chips:
// - already in logged_event_sets -> disabled ("Added")
// - unmatched (artistKey === null) -> read-only "Unlinked" (logged_event_sets.artist_key is NOT NULL)
// - matched & non-festival (<= 6 acts and format !== 'festival') -> checked by default
// - matched & festival (format === 'festival' or > 6 acts) -> unchecked by default
export function initialPerformerSelection(
  performers: StagedPerformer[] | undefined,
  existingSeenKeys: string[],
  effectiveFormat?: string | null,
): { checked: string[]; addedKeys: Set<string>; isFestivalBill: boolean } {
  const addedKeys = new Set(existingSeenKeys.map((k) => k.trim().toLowerCase()).filter(Boolean));
  const list = performers ?? [];
  const isFestivalBill = effectiveFormat === 'festival' || list.length > 6;
  const checked: string[] = [];
  if (!isFestivalBill) {
    for (const p of list) {
      if (!p.artistKey) continue;
      const norm = p.artistKey.trim().toLowerCase();
      if (!addedKeys.has(norm)) checked.push(p.artistKey);
    }
  }
  return { checked, addedKeys, isFestivalBill };
}

export interface PickBundleOptions {
  eventFormat?: string | null;
  existingSeenKeys?: string[];
  formatToggle?: boolean;
  selectedPerformerKeys?: string[];
}

export function buildCandidatePickBundle(
  c: DetailCandidate,
  opts: PickBundleOptions = {},
): { bundle: BundleApplyPayload; needsReview: boolean } {
  const fmtState = initialFormatSelection(opts.eventFormat ?? null, c.inferredFormat);
  const fmtChecked =
    fmtState.mode === 'default_on'
      ? (opts.formatToggle ?? true)
      : fmtState.mode === 'conflict'
        ? (opts.formatToggle ?? false)
        : false;
  const perfDefaults = initialPerformerSelection(
    c.stagedPerformers,
    opts.existingSeenKeys ?? [],
    fmtState.mode === 'default_on' || fmtState.mode === 'conflict' ? fmtState.format : (opts.eventFormat ?? null),
  );
  const selectedKeys = new Set(opts.selectedPerformerKeys ?? perfDefaults.checked);
  const pickedPerformers = (c.stagedPerformers ?? [])
    .filter((p) => p.artistKey && selectedKeys.has(p.artistKey))
    .map((p) => ({ rawName: p.rawName, artistKey: p.artistKey }));
  const bundle: BundleApplyPayload = {
    ...(c.endDate ? { endDate: c.endDate } : {}),
    ...(c.region ? { region: c.region } : {}),
    ...(c.seriesSlug ? { seriesSlug: c.seriesSlug } : {}),
    ...(c.seriesName ? { seriesName: c.seriesName } : {}),
    ...(fmtChecked && (fmtState.mode === 'default_on' || fmtState.mode === 'conflict')
      ? { format: fmtState.format, ...(fmtState.replaceFormat ? { replaceFormat: true } : {}) }
      : {}),
    ...(pickedPerformers.length ? { performers: pickedPerformers } : {}),
  };
  const needsReview =
    fmtState.mode === 'conflict' ||
    (perfDefaults.isFestivalBill && Boolean(c.stagedPerformers && c.stagedPerformers.length > 0));
  return { bundle, needsReview };
}

export function prepareCandidatePick(
  c: DetailCandidate,
  opts: PickBundleOptions = {},
): { bundle: BundleApplyPayload; needsReview: boolean } {
  setCandidateResolutionOrigin(c.id, candidateProvenance(c).resolutionOrigin);
  return buildCandidatePickBundle(c, opts);
}

export interface EditionCheckStripProps {
  busy: boolean;
  pickBusy: boolean;
  status: DetailsStatus;
  candidates: DetailCandidate[];
  error: string | null;
  justChecked?: boolean;
  canDeepSearch?: boolean;
  eventFormat?: string | null;
  existingSeenKeys?: string[];
  onPick: (id: string, bundle?: BundleApplyPayload) => void;
  onJumpToSources: () => void;
}

export function EditionCheckStrip({
  busy,
  pickBusy,
  status,
  candidates,
  error,
  justChecked = false,
  canDeepSearch = false,
  eventFormat = null,
  existingSeenKeys = [],
  onPick,
  onJumpToSources,
}: EditionCheckStripProps) {
  const hasChoices = (status === 'choose' || status === 'candidates') && candidates.length > 0;
  const showNone = !busy && justChecked && status === 'none';

  if (!busy && !error && !hasChoices && !showNone) return null;

  const single = hasChoices && candidates.length === 1 ? candidates[0] : null;
  const singleRow = single ? candidateRowParts(single) : null;
  const singleProv = single ? candidateProvenance(single) : null;
  const singleIsCanon = Boolean(single?.editionId);
  const singleMeta = single ? buildCandidatePickBundle(single, { eventFormat, existingSeenKeys }) : null;

  const handleInlinePick = () => {
    if (!single) return;
    const { bundle } = prepareCandidatePick(single, { eventFormat, existingSeenKeys });
    onPick(single.id, bundle);
  };

  return (
    <div className="space-y-2 rounded-control border border-line bg-accent-tint p-2.5 text-xs">
      {busy && (
        <div role="status" aria-live="polite" className="flex items-center gap-2 text-text">
          <Equalizer size="sm" />
          <span>Checking sources…</span>
        </div>
      )}

      {!busy && single && singleRow && singleProv && singleMeta && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-text">Found 1 match</span>
              <Pill tone={single.origin === 'catalog_tier0' ? 'good' : 'neutral'}>{singleProv.label}</Pill>
            </div>
            <p className="truncate text-text-muted">
              {singleRow.date} · {singleRow.venue} · {singleRow.place}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {singleMeta.needsReview ? (
              <Button variant="primary" onClick={onJumpToSources} disabled={pickBusy}>
                Review &amp; apply ↓
              </Button>
            ) : (
              <>
                <Button variant="primary" onClick={handleInlinePick} disabled={pickBusy}>
                  {pickBusy ? (
                    <>
                      <Equalizer size="sm" /> {singleIsCanon ? 'Linking…' : 'Applying…'}
                    </>
                  ) : singleIsCanon ? (
                    'Link'
                  ) : (
                    <>
                      <Check className="h-3.5 w-3.5" aria-hidden="true" /> Apply
                    </>
                  )}
                </Button>
                <button
                  type="button"
                  onClick={onJumpToSources}
                  className="inline-flex min-h-11 items-center text-xs text-text-muted hover:text-text hover:underline sm:min-h-8"
                >
                  View details ↓
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {!busy && hasChoices && candidates.length > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-text">
            Found {candidates.length} {status === 'candidates' ? 'matching editions' : 'matches'}
          </span>
          <Button variant="primary" onClick={onJumpToSources} disabled={pickBusy}>
            View details ↓
          </Button>
        </div>
      )}

      {showNone && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-text-muted">No matching listing found.</span>
          <button
            type="button"
            onClick={onJumpToSources}
            className="inline-flex min-h-11 items-center text-xs font-medium text-accent hover:underline sm:min-h-8"
          >
            {canDeepSearch ? 'Try Deep search ↓' : 'View details ↓'}
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

export function candidateProvenanceLabel(c: DetailCandidate): string {
  return candidateProvenance(c).label;
}

export function candidateCacheKey(eventId: string | undefined, effectiveSearchQuery: string): string {
  return `${eventId ?? ''}::${effectiveSearchQuery.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

const retainedCandidatesByKey = new Map<string, DetailCandidate[]>();

export function clearRetainedCandidates(eventId: string): void {
  const prefix = `${eventId}::`;
  for (const key of retainedCandidatesByKey.keys()) {
    if (key.startsWith(prefix)) retainedCandidatesByKey.delete(key);
  }
}

export interface Suggestion {
  key: string;
  label: string;
  yours: string;
  value: string;
  from: string;
  onUse: () => void;
}

interface Props {
  busy: boolean;
  geminiBusy: boolean;
  checkedAt?: string;
  status: DetailsStatus;
  candidates: DetailCandidate[];
  notes: string[];
  lineupStatus: LineupStatus | null;
  suggestions: Suggestion[];
  onCheck: () => void;
  onGemini: () => void;
  onPick: (id: string, bundle?: BundleApplyPayload) => void;
  onNone: () => void;
  onDismissCanon?: () => void;
  dismissBusy?: boolean;
  pickBusy?: boolean;
  error?: string | null;
  // Inside a card whose header holds the Check details button: no frame, title or button of its own, and the
  // Gemini step only once a check has run.
  inline?: boolean;
  // Stage 5.3 "Did you mean?": close matches kept when research filled the event on its own. A tap takes one;
  // "Keep mine" removes them. yours: the event's current values, to show what differs.
  nearMatches?: DetailCandidate[];
  yours?: { startDate?: string; venue?: string; city?: string };
  onKeepMine?: () => void;
  // Phase 1 escape hatches & Enrichment Bundle context.
  eventId?: string;
  eventFormat?: string | null;
  existingSeenKeys?: string[];
  eventName?: string;
  eventYear?: number;
  eventCity?: string;
  onSearchAs?: (query: string, useGemini?: boolean) => void;
  onPasteText?: (text: string) => Promise<void> | void;
  pasteBusy?: boolean;
  diagnostics?: DetailsLookupDiagnostics | DetailsPasteDiagnostics | null;
}

const ROW_TEXT: Record<CheckRow['state'], string> = {
  checking: 'checking',
  found: 'found',
  none: 'no listing',
  off: 'not set up',
};

// A wrapping row of filter chips. Tapping the chosen chip again clears it.
function ChipRow({ label, chips, active, onPick }: { label: string; chips: PickerChip[]; active: string | null; onPick: (key: string | null) => void }) {
  if (chips.length < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      <span className="text-xs text-text-muted">{label}</span>
      {chips.map((c) => (
        <button key={c.key || 'none'} type="button" aria-pressed={active === c.key} onClick={() => onPick(active === c.key ? null : c.key)} className="inline-flex min-h-11 items-center sm:min-h-9 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <Pill tone={active === c.key ? 'accent' : 'neutral'}>
            {c.label} ({c.count})
          </Pill>
        </button>
      ))}
    </div>
  );
}

// Check details: searches the sources for this date and place. Nothing you typed changes. Suggestions are offered, never applied,
// and Gemini is a separate, opt-in second step.
export function CheckDetails({
  busy,
  geminiBusy,
  checkedAt,
  status,
  candidates,
  notes,
  lineupStatus,
  suggestions,
  onCheck,
  onGemini,
  onPick,
  onNone,
  onDismissCanon,
  dismissBusy = false,
  pickBusy = false,
  error = null,
  inline = false,
  nearMatches,
  yours,
  onKeepMine,
  eventId,
  eventFormat = null,
  existingSeenKeys = [],
  eventName,
  eventYear,
  eventCity,
  onSearchAs,
  onPasteText,
  pasteBusy = false,
  diagnostics,
}: Props) {
  const resolvedDiagnostics = diagnostics !== undefined ? diagnostics : getDetailsDiagnostics(checkedAt);
  const [used, setUsed] = useState<string[]>([]);
  const [pickingId, setPickingId] = useState<string | null>(null);
  const [nearOpen, setNearOpen] = useState(false);
  const [searchAsOpen, setSearchAsOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [searchAs, setSearchAs] = useState(eventName ?? '');
  const [pasteText, setPasteText] = useState('');
  // Per-candidate toggle states for Enrichment Bundle format & stagedPerformers chips.
  const [formatToggles, setFormatToggles] = useState<Record<string, boolean>>({});
  const [performerSelections, setPerformerSelections] = useState<Record<string, string[]>>({});
  useEffect(() => {
    setUsed([]);
    setFormatToggles({});
    setPerformerSelections({});
  }, [checkedAt]);
  useEffect(() => {
    setSearchAs(eventName ?? '');
  }, [eventName]);
  useEffect(() => {
    if (!pickBusy) setPickingId(null);
  }, [pickBusy]);

  // Keyed (eventId, effectiveSearchQuery) Run 1 candidate retention.
  // Invalidates immediately when eventId, eventName, or Search as query changes.
  const effectiveQuery = (searchAsOpen ? searchAs : eventName) ?? '';
  const cacheKey = candidateCacheKey(eventId, effectiveQuery);
  useEffect(() => {
    if (eventId && candidates.length > 0) {
      if (retainedCandidatesByKey.size >= 30) {
        const oldest = retainedCandidatesByKey.keys().next().value;
        if (oldest !== undefined) retainedCandidatesByKey.delete(oldest);
      }
      retainedCandidatesByKey.set(cacheKey, candidates);
    }
  }, [eventId, cacheKey, candidates]);
  const displayCandidates =
    candidates.length > 0
      ? candidates
      : eventId && status !== 'none' && status !== 'resolved'
        ? (retainedCandidatesByKey.get(cacheKey) ?? [])
        : [];

  const pickWithOrigin = (c: DetailCandidate) => {
    setPickingId(c.id);
    const { bundle } = prepareCandidatePick(c, {
      eventFormat,
      existingSeenKeys,
      formatToggle: formatToggles[c.id],
      selectedPerformerKeys: performerSelections[c.id],
    });
    onPick(c.id, bundle);
  };
  const [search, setSearch] = useState('');
  const [city, setCity] = useState<string | null>(null);
  const [month, setMonth] = useState<string | null>(null);
  const view = buildPickerView(displayCandidates, { city, month, search }, (c) =>
    [...new Set(c.sources.map((s) => SOURCE_LABELS[s.sourceType] + (s.readBy === 'gemini' ? ' (read by AI)' : '')))].join(', '),
  );
  const renderCandidate = (c: DetailCandidate) => {
    const row = candidateRowParts(c);
    const provenance = candidateProvenanceLabel(c);
    const fmtState = initialFormatSelection(eventFormat, c.inferredFormat);
    const fmtChecked =
      fmtState.mode === 'default_on'
        ? (formatToggles[c.id] ?? true)
        : fmtState.mode === 'conflict'
          ? (formatToggles[c.id] ?? false)
          : false;
    const perfDefaults = initialPerformerSelection(
      c.stagedPerformers,
      existingSeenKeys,
      fmtState.mode === 'default_on' || fmtState.mode === 'conflict' ? fmtState.format : eventFormat,
    );
    const selectedKeys = new Set(performerSelections[c.id] ?? perfDefaults.checked);
    const togglePerformer = (artistKey: string) => {
      setPerformerSelections((prev) => {
        const cur = new Set(prev[c.id] ?? perfDefaults.checked);
        if (cur.has(artistKey)) cur.delete(artistKey);
        else cur.add(artistKey);
        return { ...prev, [c.id]: [...cur] };
      });
    };
    const dateSpan =
      c.startDate && c.endDate && c.endDate !== c.startDate
        ? `${candidateDateLabel(c.startDate) ?? c.startDate} – ${candidateDateLabel(c.endDate) ?? c.endDate}`
        : row.date;
    const placeLine = [row.place, c.region && !row.place.includes(c.region) ? c.region : null].filter(Boolean).join(', ');
    const isCanonLink = Boolean(c.editionId);
    return (
      <div
        key={c.id}
        className="space-y-2 rounded-control border border-line bg-page p-2.5 text-left"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-sm font-medium text-text">{row.name}</span>
              <Pill tone={c.origin === 'catalog_tier0' ? 'good' : 'neutral'}>{provenance}</Pill>
              {c.seriesName && <Pill tone="neutral">{c.seriesName}</Pill>}
            </div>
            <p className="truncate text-xs text-text-muted">
              {dateSpan} · {row.venue} · {placeLine}
            </p>
            {c.weekends && c.weekends.length > 1 && (
              <p className="text-[11px] text-accent">
                {c.weekends.length} weekends ({c.weekends.map((w) => weekendLabel(w, 'WK')).join(' · ')})
              </p>
            )}
            {!isCanonLink && (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-text-muted">
                {[...new Map(c.sources.map((s) => [`${s.sourceType}|${s.readBy ?? ''}`, s])).values()].map((s) => (
                  <SourceIcon key={`${s.sourceType}|${s.readBy ?? ''}`} source={s.sourceType} readBy={s.readBy} />
                ))}
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!isCanonLink && <Pill tone={row.sourceCount > 1 ? 'good' : 'neutral'}>{row.sourceText}</Pill>}
            <Button variant="primary" onClick={() => pickWithOrigin(c)} disabled={dismissBusy || pickBusy}>
              {pickBusy && pickingId === c.id ? (
                <>
                  <Equalizer size="sm" /> {isCanonLink ? 'Linking…' : 'Applying…'}
                </>
              ) : isCanonLink ? (
                'Link'
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden="true" /> Apply
                </>
              )}
            </Button>
          </div>
        </div>

        {fmtState.mode === 'confirmed' && (
          <div className="flex items-center gap-1.5 text-[11px] text-good">
            <Pill tone="good">✓ {fmtState.label}</Pill>
          </div>
        )}
        {fmtState.mode === 'default_on' && (
          <label className="flex cursor-pointer items-center gap-2 text-xs text-text" title={fmtState.reason}>
            <input
              type="checkbox"
              checked={fmtChecked}
              onChange={(e) => setFormatToggles((prev) => ({ ...prev, [c.id]: e.target.checked }))}
              className="rounded border-line-strong"
            />
            <span>Format: <span className="font-medium">{fmtState.label}</span></span>
            <span className="text-[11px] text-text-muted">({fmtState.reason})</span>
          </label>
        )}
        {fmtState.mode === 'conflict' && (
          <label className="flex cursor-pointer items-center gap-2 text-xs text-text" title={fmtState.reason}>
            <input
              type="checkbox"
              checked={fmtChecked}
              onChange={(e) => setFormatToggles((prev) => ({ ...prev, [c.id]: e.target.checked }))}
              className="rounded border-line-strong"
            />
            <span>
              {fmtChecked
                ? <>Switch to <span className="font-medium">{fmtState.label}</span></>
                : <>Keep &ldquo;{fmtState.currentLabel}&rdquo; (switch to &ldquo;{fmtState.label}&rdquo;)</>}
            </span>
            <span className="text-[11px] text-text-muted">({fmtState.reason})</span>
          </label>
        )}

        {c.stagedPerformers && c.stagedPerformers.length > 0 && (
          <div className="space-y-1">
            {perfDefaults.isFestivalBill && (
              <p className="text-[11px] text-text-muted">Select sets you saw</p>
            )}
            <div className="flex flex-wrap gap-1.5">
              {c.stagedPerformers.map((p) => {
                if (!p.artistKey) {
                  return (
                    <span
                      key={`unlinked-${p.rawName}`}
                      className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[11px] text-text-muted"
                      title="Unlinked artist — add in Lineup"
                    >
                      {p.rawName} · Unlinked
                    </span>
                  );
                }
                const isAdded = perfDefaults.addedKeys.has(p.artistKey.trim().toLowerCase());
                if (isAdded) {
                  return (
                    <span
                      key={`added-${p.artistKey}`}
                      className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-2 px-2 py-0.5 text-[11px] text-text-muted"
                    >
                      {p.rawName} · Added
                    </span>
                  );
                }
                const checked = selectedKeys.has(p.artistKey);
                return (
                  <button
                    key={p.artistKey}
                    type="button"
                    aria-pressed={checked}
                    onClick={() => togglePerformer(p.artistKey!)}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${
                      checked ? 'border-accent bg-accent-tint text-text' : 'border-line text-text-muted hover:border-line-strong'
                    }`}
                  >
                    {checked ? <Check className="h-3 w-3 text-accent" aria-hidden="true" /> : null}
                    {p.rawName}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };
  const left = lineupStatus?.quota ? Math.max(0, lineupStatus.quota.limit - lineupStatus.quota.used) : null;
  const rows = checkRows({
    busy,
    checkedAt,
    status,
    candidates,
    enabled: (type) => lineupStatus?.sources.find((s) => s.id === type)?.enabled,
  });
  const shown = suggestions.filter((s) => !used.includes(s.key));
  const geminiNotes = notes.filter((n) => n.startsWith('gemini:'));
  const last = checkedLabel(checkedAt, Date.now());
  const gemini = Boolean(lineupStatus?.gemini) && (!inline || Boolean(checkedAt));
  const live = (
    <p role="status" aria-live="polite" className="sr-only">
      {busy ? 'Checking details' : rows.length ? 'Check finished' : ''}
    </p>
  );
  const hasCanonCandidates = displayCandidates.some((c) => Boolean(c.editionId));
  const showChoice = status === 'choose' || (status === 'candidates' && displayCandidates.length > 0);
  const near = status === 'matched' ? (nearMatches ?? []) : [];
  const rawAnchorNote = notes.find((n) => n.startsWith('anchor: '));
  const anchorText = rawAnchorNote
    ? rawAnchorNote.replace(/^anchor:\s*(?:using\s+)?/i, '').replace(/\.$/, '').trim()
    : null;
  const showEmptyHelpers = status === 'none' || status === 'needs_date';
  const showSearchAs = Boolean(onSearchAs) && (showEmptyHelpers || searchAsOpen);
  const showPasteHelper = Boolean(onPasteText) && (showEmptyHelpers || pasteOpen);
  const appendedHints = [
    eventYear ? `year (${eventYear})` : null,
    eventCity ? `city (${eventCity})` : null,
  ].filter(Boolean) as string[];
  const handlePasteSubmit = async () => {
    if (!onPasteText || !pasteText.trim()) return;
    await onPasteText(pasteText);
    setPasteText('');
  };
  if (inline && !rows.length && !last && !showChoice && !shown.length && !gemini && !near.length && !showEmptyHelpers && !error) return live;
  // The fields that differ from what you typed, for one near match (date, venue, city). Venue and city compare
  // case-insensitively here; the server compares them normalized.
  const nearDiffs = (c: DetailCandidate) => {
    const y = yours ?? {};
    const out: Array<{ key: string; label: string; yours: string; value: string }> = [];
    if (c.startDate && c.startDate !== y.startDate) {
      out.push({ key: 'date', label: 'Date', yours: y.startDate ? (candidateDateLabel(y.startDate) ?? y.startDate) : '—', value: candidateDateLabel(c.startDate) ?? c.startDate });
    }
    if (c.venue && c.venue.trim().toLowerCase() !== (y.venue ?? '').trim().toLowerCase()) {
      out.push({ key: 'venue', label: 'Venue', yours: y.venue?.trim() || '—', value: c.venue.trim() });
    }
    const bare = (s?: string) => (s ?? '').split(',')[0].trim().toLowerCase();
    if (c.city && bare(c.city) !== bare(y.city)) {
      out.push({ key: 'city', label: 'City', yours: bare(y.city) ? (y.city ?? '').split(',')[0].trim() : '—', value: c.city.split(',')[0].trim() });
    }
    return out;
  };

  return (
    <div className={inline ? 'space-y-3' : 'space-y-3 rounded-card border border-line p-3'}>
      {!inline && <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <p className="text-sm font-semibold text-text">Check details</p>
          <p className="text-xs text-text-muted">Searches Ticketmaster, setlist.fm, Clashfinder (when set up) and the web for this date and place. Nothing you typed is changed.</p>
        </div>
        <Button onClick={onCheck} disabled={busy || geminiBusy}>
          {busy ? <Equalizer size="sm" /> : <RefreshCw className="h-3.5 w-3.5" />} Check details
        </Button>
      </div>}
      {last && !busy && <p className="text-xs text-text-muted">{last}</p>}
      {live}

      {near.length > 0 && (
        <div className="space-y-2">
          <Button className="px-2 py-1 text-xs" aria-expanded={nearOpen} onClick={() => setNearOpen((o) => !o)}>
            Did you mean…?
          </Button>
          {nearOpen && (
            <div className="space-y-2 rounded-control border border-line bg-accent-tint p-2.5">
              <p className="text-sm text-text">Another listing is close to what you typed. Nothing changes unless you pick it.</p>
              {near.map((c) => (
                <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line bg-page p-2.5">
                  <div className="min-w-0 space-y-0.5">
                    <p className="truncate text-sm text-text">{candidateRowParts(c).name}</p>
                    {nearDiffs(c).map((d) => (
                      <p key={d.key} className="text-xs text-text-muted">
                        {d.label}: {d.yours} → <span className="font-semibold text-second">{d.value}</span>
                      </p>
                    ))}
                  </div>
                  <Button variant="primary" onClick={() => { setPickingId(c.id); onPick(c.id); }} disabled={pickBusy || dismissBusy}>
                    {pickBusy && pickingId === c.id ? <><Equalizer size="sm" /> Applying…</> : 'Use this'}
                  </Button>
                </div>
              ))}
              {onKeepMine && (
                <button type="button" onClick={onKeepMine} className="inline-flex min-h-11 items-center sm:min-h-9 text-xs text-text-muted hover:underline">
                  Keep mine
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {rows.length > 0 && (
        // The sources it asks sit side by side once the card is wide enough.
        <ul className="grid gap-1 text-xs @[760px]:grid-cols-3 @[760px]:gap-2">
          {rows.map((r) => (
            <li
              key={r.label}
              className="flex items-center justify-between gap-2 text-text-muted @[760px]:rounded-control @[760px]:border @[760px]:border-line @[760px]:px-2.5 @[760px]:py-1.5"
            >
              <span>{r.label}</span>
              <span className={r.state === 'found' ? 'text-good' : 'text-text-muted'}>{ROW_TEXT[r.state]}</span>
            </li>
          ))}
        </ul>
      )}

      {anchorText && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Pill tone="neutral">Anchored to: {anchorText}</Pill>
        </div>
      )}

      {showChoice && (
        <div className="space-y-2 rounded-control border border-line bg-accent-tint p-2.5">
          <p className="text-sm text-text">
            {status === 'candidates' || hasCanonCandidates
              ? 'Is it one of these?'
              : candidates.length && status === 'choose'
                ? 'Sources give different dates. Is it one of these?'
                : 'Is it one of these?'}
          </p>
          {view.grouped && (
            <div className="space-y-2">
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search these choices"
                aria-label="Search these choices"
                className="w-full rounded-control border border-line-strong bg-page px-2.5 py-1.5 text-sm text-text placeholder:text-text-muted"
              />
              <ChipRow label="City" chips={view.cityChips} active={city} onPick={setCity} />
              <ChipRow label="Month" chips={view.monthChips} active={month} onPick={setMonth} />
              <p role="status" aria-live="polite" className="text-xs text-text-muted">
                Showing {view.shown} of {view.total}
                {view.shown === 0 && (
                  <>
                    . Nothing matches.{' '}
                    <button type="button" className="inline-flex min-h-11 items-center sm:min-h-9 underline" onClick={() => { setSearch(''); setCity(null); setMonth(null); }}>Clear filters</button>
                  </>
                )}
              </p>
            </div>
          )}
          {view.groups.map((g) => (
            <div key={g.key} className="space-y-2">
              {view.grouped && <p className="pt-1 text-xs font-semibold text-text-muted">{g.label} ({g.items.length})</p>}
              {g.items.map(renderCandidate)}
            </div>
          ))}
          {status === 'candidates' && onDismissCanon ? (
            <button type="button" onClick={onDismissCanon} disabled={dismissBusy} className="inline-flex min-h-11 items-center sm:min-h-9 text-xs text-text-muted hover:underline disabled:opacity-50">
              {dismissBusy ? 'Dismissing…' : 'None of these — search web / keep mine'}
            </button>
          ) : (
            <button type="button" onClick={onNone} disabled={pickBusy || dismissBusy} className="inline-flex min-h-11 items-center sm:min-h-9 text-xs text-text-muted hover:underline disabled:opacity-50">
              None of these
            </button>
          )}
        </div>
      )}

      {error && <p role="alert" className="text-xs text-bad">{error}</p>}

      {shown.map((s) => (
        <div key={s.key} className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line bg-accent-tint p-2.5 text-sm">
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs text-text-muted">{s.label}</p>
            <p className="text-text-muted">
              Yours: <span className="text-text">{s.yours}</span>
            </p>
            <p className="text-text-muted">
              Found: <span className="font-semibold text-text">{s.value}</span> <span className="text-xs text-text-muted">from {s.from}</span>
            </p>
          </div>
          <Button
            variant="primary"
            onClick={() => {
              setUsed((u) => [...u, s.key]);
              s.onUse();
            }}
          >
            Use
          </Button>
        </div>
      ))}

      {gemini && lineupStatus && (
        // Inline (in "Where every detail came from") the Deep search button sits beside Check details in the card's
        // header and its explanation is in the card's info tooltip, so only its status lines show here.
        <div className={inline ? 'space-y-1' : 'space-y-2 border-t border-line pt-3'}>
          {!inline && (
            <>
              <p className="text-xs text-text-muted">
                Still missing something? Deep search has AI read the pages found above for details the quick check missed.
                {left !== null && lineupStatus.quota ? ` Uses up to 3 of the ${left} AI reads left today (of ${lineupStatus.quota.limit}).` : ''}
              </p>
              <Button
                onClick={() => {
                  const trimmed = searchAsOpen ? searchAs.trim() : '';
                  if (trimmed && onSearchAs) onSearchAs(trimmed, true);
                  else onGemini();
                }}
                disabled={busy || geminiBusy || left === 0}
              >
                {geminiBusy ? <Equalizer size="sm" /> : <Search className="h-3.5 w-3.5" />} Deep search with AI
              </Button>
            </>
          )}
          {left === 0 && <p className="text-xs text-warn">No AI reads left today{lineupStatus.quota?.exhaustedUntil ? `; the limit resets ${new Date(lineupStatus.quota.exhaustedUntil).toLocaleString()}` : ''}.</p>}
          {geminiNotes.length > 0 && (
            <ul className="space-y-0.5 text-[11px] text-text-muted">
              {geminiNotes.map((n, i) => (
                <li key={i} className="break-all">
                  {n.replace(/^gemini: /, 'Deep search: ')}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {checkedAt && ((onSearchAs && !showEmptyHelpers && !searchAsOpen) || (onPasteText && !showPasteHelper)) && (
        <div className="flex flex-wrap items-center gap-3">
          {onSearchAs && !showEmptyHelpers && !searchAsOpen && (
            <button
              type="button"
              onClick={() => setSearchAsOpen(true)}
              className="inline-flex min-h-11 items-center sm:min-h-8 text-xs text-text-muted hover:text-text hover:underline"
            >
              Search with a different name…
            </button>
          )}
          {onPasteText && !showPasteHelper && (
            <button
              type="button"
              onClick={() => setPasteOpen(true)}
              className="inline-flex min-h-11 items-center sm:min-h-8 text-xs text-text-muted hover:text-text hover:underline"
            >
              Paste event / ticket text…
            </button>
          )}
        </div>
      )}

      {(showEmptyHelpers || showSearchAs || showPasteHelper) && (
        <div className="space-y-3 rounded-control border border-line bg-surface-2/40 p-3">
          {showEmptyHelpers && (
            <p className="text-xs text-text-muted">
              {status === 'needs_date'
                ? 'Add a year (or search with a venue/city below) to narrow down listings.'
                : 'No matching listing turned up for this exact title. Try shortening it to the artist or venue name, or paste details from a ticket email or post.'}
              {appendedHints.length > 0
                ? ` Searches automatically include your ${appendedHints.join(' and ')}.`
                : ' No year or city is attached yet.'}
            </p>
          )}
          {showSearchAs && (
            <div className="space-y-1.5">
              <label htmlFor="check-details-search-as" className="block text-xs font-medium text-text">
                Search as…
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="check-details-search-as"
                  type="text"
                  value={searchAs}
                  onChange={(e) => setSearchAs(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && searchAs.trim() && !busy && !geminiBusy) {
                      e.preventDefault();
                      onSearchAs?.(searchAs.trim(), false);
                    }
                  }}
                  placeholder="Artist, festival, or venue name"
                  className="min-h-11 min-w-[200px] flex-1 rounded-control border border-line-strong bg-page px-2.5 text-sm text-text placeholder:text-text-muted focus:border-accent focus:outline-none sm:min-h-8"
                />
                <Button
                  onClick={() => searchAs.trim() && onSearchAs?.(searchAs.trim(), false)}
                  disabled={busy || geminiBusy || !searchAs.trim()}
                >
                  {busy ? <Equalizer size="sm" /> : <RefreshCw className="h-3.5 w-3.5" />} Search
                </Button>
                {lineupStatus?.gemini && (
                  <Button
                    onClick={() => searchAs.trim() && onSearchAs?.(searchAs.trim(), true)}
                    disabled={busy || geminiBusy || left === 0 || !searchAs.trim()}
                  >
                    {geminiBusy ? <Equalizer size="sm" /> : <Search className="h-3.5 w-3.5" />} Deep search
                  </Button>
                )}
              </div>
              <p className="text-[11px] text-text-muted">Only changes this search — your event title stays as you typed it.</p>
            </div>
          )}
          {showPasteHelper && (
            <div className="space-y-1.5 border-t border-line pt-2.5">
              <label htmlFor="check-details-paste-text" className="block text-xs font-medium text-text">
                Paste event / ticket text
              </label>
              <textarea
                id="check-details-paste-text"
                rows={3}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="Paste a copied AXS confirmation, RA event blurb, or Instagram caption…"
                className="w-full rounded-control border border-line-strong bg-page p-2 text-xs text-text placeholder:text-text-muted focus:border-accent focus:outline-none"
              />
              <Button
                onClick={() => void handlePasteSubmit()}
                disabled={pasteBusy || busy || geminiBusy || !pasteText.trim()}
              >
                {pasteBusy ? <Equalizer size="sm" /> : null} Extract details
              </Button>
            </div>
          )}
        </div>
      )}
      {status === 'off' && <p className="text-xs text-text-muted"><ExternalLink className="hidden" aria-hidden="true" />No event source is set up, so details are as you typed them.</p>}

      {resolvedDiagnostics && (
        <details className="rounded-control border border-line px-2.5 py-1.5 text-[11px] text-text-muted">
          <summary className="cursor-pointer select-none font-medium text-text-muted hover:text-text">
            Search trace
          </summary>
          {resolvedDiagnostics.event === 'details_lookup' ? (
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt>Mode</dt>
              <dd className="text-text">{resolvedDiagnostics.mode}{resolvedDiagnostics.usedSearchAs ? ' (Search as)' : ''} · {resolvedDiagnostics.durationMs}ms</dd>
              <dt>Blurb</dt>
              <dd className="text-text">
                artist: {resolvedDiagnostics.blurb.artistMatched ? 'yes' : 'no'} ({resolvedDiagnostics.blurb.artistLookupsUsed} lookups)
                {' · '}venue: {resolvedDiagnostics.blurb.venueMatched ? 'yes' : 'no'}
                {' · '}afterparty: {resolvedDiagnostics.blurb.isAfterparty ? 'yes' : 'no'}
              </dd>
              <dt>Anchor</dt>
              <dd className="text-text">{resolvedDiagnostics.blurb.anchorSource}{resolvedDiagnostics.blurb.hasAnchorWindow ? ' (±1d window)' : ''}</dd>
              <dt>Fallback</dt>
              <dd className="text-text">
                {resolvedDiagnostics.structured.fallbackTriggered
                  ? `triggered (${resolvedDiagnostics.structured.fallbackCount} hits)`
                  : `skipped (${resolvedDiagnostics.structured.fallbackSkipReason})`}
              </dd>
              <dt>Relevance</dt>
              <dd className="text-text">
                {resolvedDiagnostics.structured.rawCount} raw → {resolvedDiagnostics.structured.afterRelevanceCount} kept ({resolvedDiagnostics.relevance.droppedCount} dropped)
              </dd>
              {resolvedDiagnostics.relevance.droppedSamples && resolvedDiagnostics.relevance.droppedSamples.length > 0 && (
                <>
                  <dt>Dropped</dt>
                  <dd className="break-all text-text">{resolvedDiagnostics.relevance.droppedSamples.join(' · ')}</dd>
                </>
              )}
              {resolvedDiagnostics.deep && (
                <>
                  <dt>Deep / snippets</dt>
                  <dd className="text-text">
                    {resolvedDiagnostics.deep.braveResultCount} Brave · {resolvedDiagnostics.deep.fetchedCandidateCount} page hits · {resolvedDiagnostics.deep.snippetsWithDateCount} dated snippets · snippet AI: {resolvedDiagnostics.deep.snippetGeminiCalled ? `yes (${resolvedDiagnostics.deep.snippetCandidateCount})` : 'no'}
                    {(resolvedDiagnostics.deep.pagesAttempted ?? 0) > 0 && (
                      <>
                        {' · '}{resolvedDiagnostics.deep.pagesAttempted} fetched ({resolvedDiagnostics.deep.fetchBlockedCount ?? 0} blocked, {resolvedDiagnostics.deep.fetchErrorCount ?? 0} err, {resolvedDiagnostics.deep.pagesFailedNamesEvent ?? 0} off-topic)
                      </>
                    )}
                  </dd>
                </>
              )}
              <dt>Final</dt>
              <dd className="text-text">
                {resolvedDiagnostics.finalCandidateCount} candidate(s)
                {resolvedDiagnostics.origins.length ? ` (${resolvedDiagnostics.origins.join(', ')})` : ''}
              </dd>
            </dl>
          ) : (
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt>Input</dt>
              <dd className="text-text">{resolvedDiagnostics.inputLength} chars · {resolvedDiagnostics.datesFoundCount} date(s) · {resolvedDiagnostics.durationMs}ms</dd>
              <dt>Extracted</dt>
              <dd className="text-text">
                date: {resolvedDiagnostics.extractedFields.hasDate ? 'yes' : 'no'}
                {' · '}venue: {resolvedDiagnostics.extractedFields.hasVenue ? 'yes' : 'no'}
                {' · '}city: {resolvedDiagnostics.extractedFields.hasCity ? 'yes' : 'no'}
                {' · '}title: {resolvedDiagnostics.extractedFields.hasTitle ? 'yes' : 'no'}
              </dd>
              <dt>Result</dt>
              <dd className="text-text">{resolvedDiagnostics.candidateProduced ? 'candidate produced' : 'no candidate'}</dd>
            </dl>
          )}
        </details>
      )}
    </div>
  );
}

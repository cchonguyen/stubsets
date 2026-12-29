import { useVault } from './VaultContext';
import { useIsOwner } from './MeContext';
import { noteView } from '../services/vaultSession';
import { draftAfterStoredChange } from '../services/fieldDraft';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Calendar, CalendarCheck, CalendarRange, Check, ChevronDown, CircleHelp, CloudSun, ExternalLink, FolderCog, Globe, Heart, Info, Lightbulb, Layers, ListFilter, ListMusic, Loader2, MapPin, Plus, RefreshCw, RotateCcw, Search, Sparkles, Star, StickyNote, Tag, Ticket, Trash2, Type, Users, X, type LucideIcon } from 'lucide-react';
import {
  ArtistSuggestion,
  canonicalApi,
  DetailCandidate,
  Edition,
  EventField,
  EventPatch,
  eventsApi,
  isActive,
  importsApi,
  lineupApi,
  LineupStatus,
  LoggedEvent,
  LookupJob,
  FIELD_SOURCE_LABELS,
  SOURCE_LABELS,
  sharedVenueNamesOnce,
} from '../services/lineupApi';
import { editionUrl, isModifiedClick, rememberManageSearch } from '../services/manageNav';
import { artistsOf, dateConfirmations, datesBetween, formatsOf, isGuessedFormat, matchNames, pastArtistNames, pastCompanionNames, pastSets, supportOf, weekendLabel, weatherLine, whenLabel } from '../services/format';
import { actSets, setLabel } from '../server/events/sets';
import { eventScale, KIND_LABELS, lineupFacts } from '../server/events/scale';
import { LineupReview } from './LineupReview';
import { LineupTable } from './LineupTable';
import { EventSources, sourceHighlightKey } from './EventSources';
import { LineupDna } from './LineupDna';
import { pendingReplacement, reviewSubjectFromEdition } from '../services/reviewRows';
import { norm } from '../services/listImport';
import { placeForVenue } from '../services/venuePlace';
import { emptyPlaceFields, type VenueLocation } from '../server/canon/venueLocation';
import { isSampleMode } from '../services/sampleMode';
import { addGuest, leaveB2b, pairB2b, removeGuest, seenSlots, SET_LABELS, setSolo, SlotAct, slotId, toSeenInput } from '../server/events/seen';
import { SetPill, SetTypePicker } from './SetTypePicker';
import { eventTitle, seriesList, seriesOffers, sharedSeriesName } from '../services/series';
import { SuggestInput } from './SuggestInput';
import { NameList } from './ui/NameList';
import { editionGuests, guestOffers, type GuestOffer } from '../services/editionGuests';
import { FormatPicker } from './FormatPicker';
import { BadgeRow } from './ui/BadgeRow';
import { CountBubble } from './ui/Pill';
import { Stars } from './ui/Stars';
import { badgesFor } from '../services/badges';
import { formatLabel, HOUSE_RULES, settingOf, SETTING_LABELS } from '../shared/formats';
import { usePlaceAutofill } from './PlaceFields';
import { buildPastPlaces, cityPickPatch } from '../services/placeAutofill';
import { SeenGenres } from './SeenGenres';
import { EventTitle } from './EventTitle';
import { hasGap, type Gap } from '../services/table';
import { dateText, GAP_SECTION, needsWeekendPrompt, thingsLeft } from '../services/poster';
import { rememberSection, sectionOpen } from '../services/sectionMemory';
import { Popover } from './ui/Popover';
import { Burst } from './ui/Burst';
import { burstConfetti } from './ui/confetti';
import { PosterHeader, type TearState } from './PosterHeader';
import { HeroBar } from './HeroBar';
import type { TicketFacts } from '../server/events/email/ticketFacts';
import { showNumber as showNumberFor } from '../services/ticket';
import { Tabs } from './ui/Tabs';
import { cityWithRegion, sameCountry } from '../server/events/regions';
import { attendanceOf } from '../server/events/attendance';
import type { EditionPerformance, InferenceField, SourceType } from '../server/lineup/types';
import type { InferredField } from '../server/canon/inferences';
// The inferred value with its member votes and standing, as GET /events/:id returns it.
type InferredView = InferredField & { votes?: number; standing?: 'inferred' | 'candidate' };
import type { InferredBilling } from '../server/canon/inferredBilling';
import type { ManageTarget } from './ManageView';
import { DetailShell, type DetailRow } from './ui/DetailShell';
import { Confirm } from './ui/Confirm';
import { VersionPicker } from './ui/VersionPicker';
import { PasteSetTimes } from './PasteSetTimes';
import { useToast } from './ui/Toast';
import { Switch } from './ui/Switch';
import { Sheet } from './ui/Sheet';
import { LineupProgress } from './LineupProgress';
import {
  buildCandidatePickBundle,
  CheckDetails,
  clearRetainedCandidates,
  EditionCheckStrip,
  type Suggestion,
} from './CheckDetails';
import { Pill } from './ui/Pill';
import { Button } from './ui/Button';
import { Notice } from './ui/Notice';
import { IconButton } from './ui/IconButton';
import { Equalizer } from './ui/Equalizer';
import { Segmented } from './ui/Segmented';
import { ReadList, ReadRow } from './ui/ReadRow';
import { priceLabel, usdHint } from '../services/money';
import { useFx } from './useFx';
import { sourceGlyph } from './ui/SourceIcon';
import { SaveStatus } from './ui/SaveStatus';
import { ArtistAvatar } from './ui/ArtistAvatar';
import { mergePortraitMaps, resolveArtistPortraits, useEditionPortraits, useMemberPortraits, type MemberPortraitsResponse } from '../services/portraits';
import { beginSave, emptyTrack, failSave, hintVisit, succeedSave, takeFailed, type SaveTrack } from '../services/saveStatus';
import { scrollBehavior } from '../services/motion';
import { motion, useReducedMotion } from 'motion/react';

interface EventDetailProps {
  event: LoggedEvent;
  // Your whole log, for venue and city suggestions.
  events: LoggedEvent[];
  onChange: (event: LoggedEvent) => void;
  onDeleted: () => void;
  onClose: () => void;
  // The list this event sits in (split view and the header's previous, next and next-with-gaps), and how to open another row.
  rows: DetailRow[];
  onOpen: (id: string) => void;
  // Open a name's record in the Manage tab, to change it on every event.
  onManage?: (target: ManageTarget) => void;
  onOpenHistory?: (eventId: string) => void; // Opens the Log filtered to this show.
}

// The names on this event that have a record, for "Edit everywhere".
function manageLinks(event: LoggedEvent): Array<{ label: string; target: ManageTarget }> {
  const refs = event.refs;
  if (!refs) return [];
  const out: Array<{ label: string; target: ManageTarget }> = [];
  if (event.venue && refs.venueId) out.push({ label: event.venue, target: { kind: 'venue', id: refs.venueId } });
  if (event.city && refs.placeId) out.push({ label: event.city, target: { kind: 'place', id: refs.placeId } });
  if (event.series && refs.seriesId) out.push({ label: event.series, target: { kind: 'series', id: refs.seriesId } });
  event.companions.forEach((name, i) => {
    const id = refs.companionIds[i];
    if (id) out.push({ label: name, target: { kind: 'person', id } });
  });
  return out;
}

// Notes: plain text on a single-owner install; encrypted in the browser when
// the member's vault is on, and read-only while it is locked.
const NotesField: React.FC<{ stored?: string | null; onSave: (v: string | null) => void; onDone?: () => void }> = ({ stored, onSave, onDone }) => {
  const vault = useVault();
  const [shown, setShown] = useState<string | null>(stored ? null : '');
  const skipBlur = useRef(false);
  useEffect(() => {
    let live = true;
    vault.readNote(stored ?? undefined).then((v) => live && setShown(v), () => live && setShown(null));
    return () => {
      live = false;
    };
  }, [stored, vault.status]);
  const view = noteView(shown);
  const locked = !view.editable;
  return (
    <label className="block space-y-1">
      <span className="text-[11px] font-semibold text-text-muted">
        Notes {locked && <span className="ml-1 rounded bg-surface-3 px-1.5 py-0.5 text-[10px] text-warn">{view.badge}</span>}
      </span>
      <textarea
        key={`${stored ?? ''}|${locked}`}
        className={input}
        rows={3}
        readOnly={locked}
        placeholder={locked ? 'Vault locked: unlock it in Your account to read or edit.' : undefined}
        defaultValue={shown ?? ''}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            skipBlur.current = true;
            e.currentTarget.value = shown ?? '';
            onDone?.();
          }
        }}
        onBlur={async (e) => {
          if (skipBlur.current) {
            skipBlur.current = false;
            return;
          }
          const v = e.target.value.trim();
          if (locked || v === (shown ?? '')) return;
          if (!v) return onSave(null);
          onSave(vault.status === 'unlocked' ? await vault.encryptNote(v) : v);
        }}
      />
    </label>
  );
};

const NotesReadRow: React.FC<{
  stored?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (v: string | null) => void;
  flash?: boolean;
}> = ({ stored, open, onOpenChange, onSave, flash }) => {
  const vault = useVault();
  const [shown, setShown] = useState<string | null>(stored ? null : '');
  useEffect(() => {
    let live = true;
    vault.readNote(stored ?? undefined).then((v) => live && setShown(v), () => live && setShown(null));
    return () => {
      live = false;
    };
  }, [stored, vault.status]);
  const view = noteView(shown);
  const locked = !view.editable;
  return (
    <ReadRow
      icon={StickyNote}
      label="Notes"
      value={locked ? `🔒 ${view.badge}` : shown ? shown : undefined}
      emptyText="Write some notes about this event"
      disabled={locked}
      flash={flash}
      open={open}
      onOpenChange={onOpenChange}
      editor={(close) => <NotesField stored={stored} onSave={onSave} onDone={close} />}
    />
  );
};

const input =
  'w-full rounded-control border border-line bg-surface-2 px-3 py-2 text-sm text-text placeholder-text-faint focus:border-accent focus:outline-none';
const sectionTitle = 'text-xs font-bold uppercase tracking-wide text-text-muted';
// A card's own title: the poster heading of the landing look (docs/specs/landing-look.md).
const cardTitle = 'poster-head text-2xl text-text';
const card = 'scroll-mt-16 space-y-3 rounded-card border border-line bg-surface-1 p-4';
// A card under folder tabs: square on top, with the tab row's stronger line.
const tabbedCard = 'scroll-mt-16 space-y-3 rounded-b-card border border-t-0 border-line-strong bg-surface-1 p-4';

// A "?" beside a section title, with two or three sentences on how the section works.
const SectionHelp: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <Popover label={`About ${label}`} content={<p className="max-w-xs text-xs leading-relaxed text-text">{children}</p>}>
    <button type="button" aria-label={`About ${label}`} className="flex h-9 w-9 items-center justify-center rounded-control text-text-muted hover:text-text sm:h-7 sm:w-7">
      <CircleHelp className="h-4 w-4" aria-hidden="true" />
    </button>
  </Popover>
);

// Typing saves 500 ms after the last key, so a sheet closed at once (iOS Safari) still gets its last value through the blur flush.
const SAVE_DELAY_MS = 500;
// Counts how many times an event has been opened on this device, for the "Changes save as you go" hint.
const HINT_KEY = 'liveArchive.saveHint';
// The fields a save has just written; each one flashes for a moment.
const FlashContext = React.createContext<string[]>([]);
const EditionIdContext = React.createContext<string | undefined>(undefined);
const SourceHighlightContext = React.createContext<(key: string | null) => void>(() => undefined);

type FieldSource = LoggedEvent['sources'][keyof LoggedEvent['sources']];

// A field's source glyph, for the info icon beside its row label.
function sourceIconFor(source: FieldSource): LucideIcon {
  if (!source) return Info;
  if (source.sourceType === 'edition') return Tag;
  if (source.sourceType === 'venue') return MapPin;
  return sourceGlyph(source.sourceType as SourceType);
}

// A field's source, inside its row's info tooltip: the source's name as a link, and the quote it gave.
const SourceLine: React.FC<{ source?: FieldSource }> = ({ source }) => {
  const isOwner = useIsOwner();
  const editionId = React.useContext(EditionIdContext);
  const setHighlightedSource = React.useContext(SourceHighlightContext);
  const highlightKey = sourceHighlightKey(source);
  if (!source || source.sourceType === 'user') return null;
  const hover = {
    onMouseEnter: () => setHighlightedSource(highlightKey),
    onMouseLeave: () => setHighlightedSource(null),
    onFocus: () => setHighlightedSource(highlightKey),
    onBlur: () => setHighlightedSource(null),
  };
  const Glyph = sourceIconFor(source);
  const link = 'inline-flex items-center gap-1 font-medium text-text hover:text-accent hover:underline';
  if (source.sourceType === 'edition') {
    const words = `From ${FIELD_SOURCE_LABELS.edition}`;
    return (
      <span className="block">
        {isOwner && editionId ? (
          <a
            href={editionUrl(editionId)}
            {...hover}
            onClick={(e) => {
              if (isModifiedClick(e)) return;
              e.preventDefault();
              const url = editionUrl(editionId);
              window.history.pushState({ fromManageList: false }, '', url);
              rememberManageSearch(new URL(url, window.location.origin).search);
              window.dispatchEvent(new PopStateEvent('popstate'));
            }}
            className={link}
          >
            <Glyph className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {words}
          </a>
        ) : (
          <span className="inline-flex items-center gap-1 font-medium text-text">
            <Glyph className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {words}
          </span>
        )}
      </span>
    );
  }
  const words = `${source.sourceType === 'venue' ? 'From' : 'Via'} ${FIELD_SOURCE_LABELS[source.sourceType]}`;
  return (
    <span className="block space-y-1">
      {source.sourceUrl ? (
        <a href={source.sourceUrl} target="_blank" rel="noreferrer" {...hover} className={link}>
          <Glyph className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {words} <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
        </a>
      ) : (
        <span className="inline-flex items-center gap-1 font-medium text-text">
          <Glyph className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {words}
        </span>
      )}
      {source.quote && <span className="block font-display italic text-text-muted">“{source.quote}”</span>}
    </span>
  );
};

// An inferred value beside an empty field (never in the input). Its reason opens on hover or tap.
// A member's Verify counts toward it; the owner's Confirm writes it into the event as theirs.
const InferredNote: React.FC<{ inferred: InferredView; type: string; onAct?: (inferenceId: string) => Promise<void> }> = ({ inferred, type, onAct }) => {
  const isOwner = useIsOwner();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const raw = String(inferred.value);
  const shown = type === 'date' ? (whenLabel({ startDate: raw }) ?? raw) : raw;
  const reason = inferred.reason.replace(/[.\s]+$/, '');
  const votes = inferred.votes ?? 0;
  const label = inferred.standing === 'candidate' ? `Candidate, ${votes} member${votes === 1 ? '' : 's'}` : 'Inferred';
  const act = async () => {
    if (!onAct) return;
    setBusy(true);
    setError(null);
    try {
      await onAct(inferred.inferenceId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm italic text-text-muted">
      <span>{shown}</span>
      <Popover label="Why this is inferred" content={<p className="max-w-xs text-xs leading-relaxed text-text">{`Inferred: ${reason}.`}</p>}>
        <button type="button" aria-label="Why this is inferred" className="rounded-full">
          <Pill tone="inferred">{label}</Pill>
        </button>
      </Popover>
      {onAct && (
        <button
          type="button"
          onClick={act}
          disabled={busy}
          title={isOwner ? 'Writes this value into the event as yours.' : 'Your Verify counts toward this value. Two members make it verified.'}
          className="not-italic inline-flex min-h-9 items-center rounded-control border border-line px-3 text-xs text-text hover:bg-surface-2 disabled:opacity-50"
        >
          {isOwner ? 'Confirm' : 'Verify'}
        </button>
      )}
      {error && <span role="alert" className="not-italic text-xs text-bad">{error}</span>}
    </div>
  );
};

// An inferred value's text, for a read row whose field is empty.
function inferredText(inferred: InferredView, type: string): string {
  const raw = String(inferred.value);
  return type === 'date' ? (whenLabel({ startDate: raw }) ?? raw) : raw;
}
const InferredValue: React.FC<{ parts: Array<{ text: string; inferred: boolean }> }> = ({ parts }) => (
  <>
    {parts.map((p, i) => (
      <React.Fragment key={i}>
        {i > 0 && ', '}
        <span className={p.inferred ? 'italic text-text-muted' : ''}>{p.text}</span>
      </React.Fragment>
    ))}
  </>
);

type InferredItem = { inferred: InferredView; field: string };

// Inferred values inside a row's info tooltip: each one's reason, with Confirm (owner) or Verify (member).
const InferredInfo: React.FC<{ items: InferredItem[]; onAct?: (inferenceId: string) => Promise<void> }> = ({ items, onAct }) => {
  const isOwner = useIsOwner();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (inferenceId: string) => {
    if (!onAct) return;
    setBusy(inferenceId);
    setError(null);
    try {
      await onAct(inferenceId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that.');
    } finally {
      setBusy(null);
    }
  };
  return (
    <span className="block space-y-2">
      {items.map(({ inferred, field }) => {
        const votes = inferred.votes ?? 0;
        const word = inferred.standing === 'candidate' ? `Candidate, ${votes} member${votes === 1 ? '' : 's'}` : 'Inferred';
        return (
          <span key={inferred.inferenceId} className="block space-y-1.5">
            <span className="block">
              <span className="font-medium">{items.length > 1 ? `${field}: ${word.toLowerCase()}` : word}.</span>{' '}
              {inferred.reason.replace(/[.\s]+$/, '')}.
            </span>
            {onAct && (
              <button
                type="button"
                onClick={() => void act(inferred.inferenceId)}
                disabled={busy === inferred.inferenceId}
                title={isOwner ? 'Writes this value into the event as yours.' : 'Your Verify counts toward this value. Two members make it verified.'}
                className="inline-flex min-h-9 items-center rounded-control border border-line px-3 text-xs text-text hover:bg-surface-3 disabled:opacity-50"
              >
                {isOwner ? 'Confirm' : 'Verify'}
                {items.length > 1 ? ` ${field.toLowerCase()}` : ''}
              </button>
            )}
          </span>
        );
      })}
      {error && <span role="alert" className="block text-bad">{error}</span>}
    </span>
  );
};

// A read row's info: where its value came from, inferred values, and notes. The row shows it from one "i" icon.
function infoFor(opts: { source?: FieldSource; inferred?: Array<InferredItem | false | undefined>; onAct?: (inferenceId: string) => Promise<void>; notes?: React.ReactNode[] }): { info?: React.ReactNode; infoLabel?: string } {
  const src = opts.source && opts.source.sourceType !== 'user' ? opts.source : undefined;
  const inferredItems = (opts.inferred ?? []).filter((x): x is InferredItem => Boolean(x));
  const notes = (opts.notes ?? []).filter(Boolean);
  if (!src && !inferredItems.length && !notes.length) return {};
  return {
    info: (
      <>
        {src && <SourceLine source={src} />}
        {inferredItems.length > 0 && <InferredInfo items={inferredItems} onAct={opts.onAct} />}
        {notes.map((n, i) => (
          <span key={i} className="block text-text-muted">
            {n}
          </span>
        ))}
      </>
    ),
    infoLabel: inferredItems.length ? 'Why this is inferred' : src ? 'Where this came from' : undefined,
  };
}

// An inferred billing role on an act with no stated role. Its reason opens on tap.
const InferredRole: React.FC<{ inferred: InferredBilling }> = ({ inferred }) => {
  const reason = inferred.reason.replace(/[.\s]+$/, '');
  return (
    <Popover label="Why this role is inferred" content={<p className="max-w-xs text-xs leading-relaxed text-text">{`Inferred: ${reason}.`}</p>}>
      <button type="button" aria-label="Why this role is inferred" className="rounded-full">
        <Pill tone="inferred">{inferred.role === 'headliner' ? 'Inferred headliner' : 'Inferred support'}</Pill>
      </button>
    </Popover>
  );
};

// A text field that saves when you leave it, and 500 ms after you stop typing
// (with `saveOnLeave`, only when you leave it or pick a suggestion).
const Field: React.FC<{
  label: string;
  value?: string | number;
  type?: string;
  placeholder?: string;
  source?: LoggedEvent['sources'][keyof LoggedEvent['sources']];
  onSave: (value: string) => void | Promise<unknown>;
  onType?: (value: string) => void;
  suggestions?: string[];
  // A confirmed source gives a different value: one tap takes it.
  offer?: { value: string; from: string; onUse: () => void };
  min?: string;
  className?: string;
  // The event field this saves, so a save of it flashes.
  field?: keyof EventPatch;
  // Shown only while the stored value is empty; never put into the input or saved.
  inferred?: InferredView;
  onInferredAct?: (inferenceId: string) => Promise<void>;
  // A field whose every saved value makes a record (Series): typing never saves part of a name.
  saveOnLeave?: boolean;
}> = ({ label, value, type = 'text', placeholder, source, onSave, onType, suggestions, offer, min, className, field, inferred, onInferredAct, saveOnLeave }) => {
  const flashing = React.useContext(FlashContext);
  const isOwner = useIsOwner();
  const editionId = React.useContext(EditionIdContext);
  const setHighlightedSource = React.useContext(SourceHighlightContext);
  const highlightKey = sourceHighlightKey(source);
  const flash = field !== undefined && flashing.includes(field);
  const [draft, setDraft] = useState(value === undefined ? '' : String(value));
  const [settled, setSettled] = useState(0);
  // True between focus and blur. A stored value that arrives while the person is typing does not replace the draft.
  const editing = useRef(false);
  const awaiting = useRef(0);
  const mounted = useRef(true);
  const boxRef = useRef<HTMLDivElement>(null);
  const skipBlur = useRef(false);
  useEffect(() => () => {
    mounted.current = false;
  }, []);
  useEffect(() => {
    if (awaiting.current > 0) return;
    const stored = value === undefined ? '' : String(value);
    setDraft((prev) => draftAfterStoredChange(prev, stored, editing.current));
  }, [value, settled]);
  const pending = useRef<number | null>(null);
  const latest = useRef({ draft, value, onSave });
  latest.current = { draft, value, onSave };
  // Saves the draft now if it differs from the stored value, and cancels any timed save.
  const flush = () => {
    if (pending.current !== null) window.clearTimeout(pending.current);
    pending.current = null;
    const now = latest.current;
    if (now.draft === (now.value === undefined ? '' : String(now.value))) return;
    const res = now.onSave(now.draft);
    if (res && typeof (res as Promise<unknown>).then === 'function') {
      awaiting.current += 1;
      void Promise.resolve(res).then(
        (ok) => {
          awaiting.current -= 1;
          if (mounted.current && awaiting.current === 0 && ok !== false) setSettled((n) => n + 1);
        },
        () => {
          awaiting.current -= 1;
        },
      );
    }
  };
  const scheduleSave = () => {
    if (pending.current !== null) window.clearTimeout(pending.current);
    pending.current = window.setTimeout(flush, SAVE_DELAY_MS);
  };
  // Leaving the field with a save still waiting saves it.
  useEffect(() => () => flush(), []);
  const handleBlur = () => {
    editing.current = false;
    if (skipBlur.current) {
      skipBlur.current = false;
      return;
    }
    flush();
  };
  return (
    <div ref={boxRef} className={`-m-0.5 space-y-1 rounded-card p-0.5 transition-shadow motion-reduce:transition-none ${flash ? 'save-flash ring-1 ring-good/60' : ''} ${className ?? ''}`}>
      <label className="block space-y-1">
        <span className="flex items-center justify-between gap-2 text-[11px] font-semibold text-text-muted">
          <span className="inline-flex items-center gap-1">
            {label}
            {flash && <Check className="h-3 w-3 text-good" aria-label="Saved" />}
          </span>
          {source && source.sourceType === 'edition' && (
            isOwner && editionId ? (
              <a
                href={editionUrl(editionId)}
                onMouseEnter={() => setHighlightedSource(highlightKey)}
                onMouseLeave={() => setHighlightedSource(null)}
                onFocus={() => setHighlightedSource(highlightKey)}
                onBlur={() => setHighlightedSource(null)}
                onClick={(e) => {
                  if (isModifiedClick(e)) return;
                  e.preventDefault();
                  const url = editionUrl(editionId);
                  window.history.pushState({ fromManageList: false }, '', url);
                  rememberManageSearch(new URL(url, window.location.origin).search);
                  window.dispatchEvent(new PopStateEvent('popstate'));
                }}
                className="font-normal text-text-muted hover:text-accent hover:underline"
              >
                from {FIELD_SOURCE_LABELS.edition}
              </a>
            ) : (
              <span className="font-normal text-text-muted">from {FIELD_SOURCE_LABELS.edition}</span>
            )
          )}
          {source && source.sourceType !== 'user' && source.sourceType !== 'edition' && (
            <a
              href={source.sourceUrl}
              target="_blank"
              rel="noreferrer"
              title={source.quote ? `“${source.quote}”` : undefined}
              onMouseEnter={() => setHighlightedSource(highlightKey)}
              onMouseLeave={() => setHighlightedSource(null)}
              onFocus={() => setHighlightedSource(highlightKey)}
              onBlur={() => setHighlightedSource(null)}
              className="inline-flex items-center gap-0.5 font-normal text-text-muted hover:text-accent"
            >
              {source.sourceType === 'venue' ? 'from' : 'via'} {FIELD_SOURCE_LABELS[source.sourceType]} <ExternalLink className="h-2.5 w-2.5" />
            </a>
          )}
        </span>
        {suggestions ? (
          <SuggestInput
            className={input}
            value={draft}
            placeholder={placeholder}
            suggestions={suggestions}
            onPick={(v) => {
              setDraft(v);
              onType?.(v);
              scheduleSave();
            }}
            onChange={(e) => {
              setDraft(e.target.value);
              onType?.(e.target.value);
              if (!saveOnLeave) scheduleSave();
            }}
            onFocus={() => (editing.current = true)}
            onBlur={handleBlur}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              else if (e.key === 'Escape') {
                if (pending.current !== null) {
                  window.clearTimeout(pending.current);
                  pending.current = null;
                }
                editing.current = false;
                const stored = value === undefined ? '' : String(value);
                setDraft(stored);
                // Escape closes the read row at once, and closing flushes on unmount: drop the draft now so nothing is saved.
                latest.current = { ...latest.current, draft: stored };
                skipBlur.current = true;
                (e.target as HTMLInputElement).blur();
              }
            }}
          />
        ) : (
          <input
            className={input}
            type={type}
            value={draft}
            min={min}
            placeholder={placeholder}
            onChange={(e) => {
              setDraft(e.target.value);
              onType?.(e.target.value);
              if (!saveOnLeave) scheduleSave();
            }}
            onFocus={() => (editing.current = true)}
            onBlur={handleBlur}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              else if (e.key === 'Escape') {
                if (pending.current !== null) {
                  window.clearTimeout(pending.current);
                  pending.current = null;
                }
                editing.current = false;
                const stored = value === undefined ? '' : String(value);
                setDraft(stored);
                // Escape closes the read row at once, and closing flushes on unmount: drop the draft now so nothing is saved.
                latest.current = { ...latest.current, draft: stored };
                skipBlur.current = true;
                (e.target as HTMLInputElement).blur();
              }
            }}
          />
        )}
      </label>
      {inferred && (value === undefined || String(value).trim() === '') && <InferredNote inferred={inferred} type={type} onAct={onInferredAct} />}
      {offer && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (pending.current !== null) {
              window.clearTimeout(pending.current);
              pending.current = null;
            }
            editing.current = false;
            const inputEl = boxRef.current?.querySelector('input');
            if (inputEl && document.activeElement === inputEl) {
              skipBlur.current = true;
              inputEl.blur();
            }
            offer.onUse();
          }}
          className="block w-full truncate text-left text-[11px] text-accent hover:underline"
        >
          Use “{offer.value}” from {offer.from}
        </button>
      )}
    </div>
  );
};

// Chips with an input to add more (companions). Typing offers names you've
// entered on other events; a click, or arrow keys then Enter, adds one as you
// spelled it before. Enter alone adds what you typed.
const ChipInput: React.FC<{
  items: string[];
  placeholder: string;
  past: string[];
  label: string;
  onChange: (items: string[]) => void;
}> = ({ items, placeholder, past, label, onChange }) => {
  const [draft, setDraft] = useState('');
  const [active, setActive] = useState(-1);
  const matches = matchNames(draft, past, new Set(items.map(norm)));
  const addNames = (names: string[]) => {
    if (names.length) onChange([...items, ...names]);
    setDraft('');
    setActive(-1);
  };
  const add = () => addNames(draft.split(',').map((s) => s.trim()).filter(Boolean));
  return (
    <div className="rounded-card border border-line bg-surface-2 p-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {items.map((item, i) => (
          <span key={`${item}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-surface-3 py-1 pl-2.5 pr-1.5 text-sm text-text">
            {item}
            <button onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label={`Remove ${item}`} className="text-text-muted hover:text-text">
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <input
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setActive(-1);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && matches.length) {
              e.preventDefault();
              setActive((i) => (i + 1) % matches.length);
            } else if (e.key === 'ArrowUp' && matches.length) {
              e.preventDefault();
              setActive((i) => (i <= 0 ? matches.length - 1 : i - 1));
            } else if (e.key === 'Enter' && matches[active]) {
              e.preventDefault();
              addNames([matches[active]]);
            } else if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add();
            } else if (e.key === 'Escape') setDraft('');
          }}
          onBlur={add}
          placeholder={placeholder}
          aria-label={label}
          className="min-w-[8rem] flex-1 bg-transparent px-1.5 py-1 text-sm text-text placeholder-text-faint focus:outline-none"
        />
      </div>
      {matches.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-1.5 pb-1 pt-1.5" role="listbox" aria-label="Names you've entered before">
          <span className="text-[11px] text-text-muted">Before:</span>
          {matches.map((name, i) => (
            <button
              key={name}
              role="option"
              aria-selected={i === active}
              // mousedown, so the input's blur doesn't add the half-typed text first
              onMouseDown={(e) => {
                e.preventDefault();
                addNames([name]);
              }}
              className={`rounded-full border px-2.5 py-0.5 text-xs ${
                i === active ? 'border-transparent bg-accent-tint text-text' : 'border-transparent bg-neutral-soft text-text-muted hover:text-text'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

// The Date row's days, one line each. Once you went (or said you didn't), each day has a checkbox, ticked unless you
// missed it; even a one-day event has one. Unticking the only day left asks whether you didn't go at all. Ticking
// every day stores none (the default). Tapping a date opens the date editor.
const DayChecks: React.FC<{
  days: string[];
  attended: string[];
  checkable: boolean;
  missed: boolean;
  onChange: (days: string[]) => void;
  onWent: (days: string[]) => void;
  onNoneLeft: () => void;
  onOpenDate: () => void;
}> = ({ days, attended, checkable, missed, onChange, onWent, onNoneLeft, onOpenDate }) => {
  const picked = attended.filter((d) => days.includes(d));
  const went = missed ? [] : picked.length ? picked : days;
  const toggle = (d: string) => {
    if (missed) return onWent(days.length > 1 ? [d] : []);
    if (went.includes(d)) {
      if (went.length === 1) return onNoneLeft();
      return onChange(went.filter((x) => x !== d));
    }
    const next = [...went, d].sort();
    onChange(next.length === days.length ? [] : next);
  };
  return (
    <ul className="space-y-0.5">
      {days.map((d) => {
        const on = went.includes(d);
        const label = whenLabel({ startDate: d }) ?? d;
        return (
          <li key={d} className="flex min-h-9 items-center gap-2">
            {checkable && (
              <input
                type="checkbox"
                checked={on}
                onChange={() => toggle(d)}
                aria-label={on ? `Went on ${label}. Untick if you missed it.` : `Missed ${label}. Tick if you went.`}
                className="h-4 w-4 shrink-0 accent-[var(--la-accent)]"
              />
            )}
            <button
              type="button"
              onClick={onOpenDate}
              className={`min-w-0 text-left text-sm tabular-nums hover:text-accent sm:font-mono ${checkable && !on ? 'text-text-muted line-through' : 'text-text'}`}
            >
              {label}
            </button>
          </li>
        );
      })}
    </ul>
  );
};


// The Date row's "+": opens the date fields or, for a series, the Weekend row, which stays hidden on the many events without one.
const DateAddMenu: React.FC<{ options: Array<{ label: string; onPick: () => void }> }> = ({ options }) => (
  <Popover
    align="end"
    closeOnPick
    label="Edit dates or weekends"
    content={
      <span className="flex flex-col gap-1">
        {options.map((o) => (
          <button key={o.label} type="button" onClick={o.onPick} className="min-h-9 rounded-control px-2 text-left text-sm text-text hover:bg-surface-3">
            {o.label}
          </button>
        ))}
      </span>
    }
  >
    {/* The padding widens the hover area around the small "+", so a sweeping pointer does not close the menu. */}
    <span className="group/add inline-flex sm:p-1.5">
      <span className="inline-flex h-7 w-7 items-center justify-center rounded-control bg-neutral-soft text-text-muted group-hover/add:bg-accent-tint group-hover/add:text-text">
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    </span>
  </Popover>
);

// Which days of a multi-day event you went. No days stored means every day,
// so each day starts ticked and you untick the ones you missed. Ticking every
// day again stores none; the last ticked day can't be unticked.
// In a read row the row's own label names it, so `inRow` drops the inline label and the grid span.
const DaysWent: React.FC<{ days: string[]; attended: string[]; onChange: (days: string[]) => void; inRow?: boolean }> = ({ days, attended, onChange, inRow = false }) => {
  const picked = attended.filter((d) => days.includes(d));
  const went = picked.length ? picked : days;
  const toggle = (d: string) => {
    const next = went.includes(d) ? went.filter((x) => x !== d) : [...went, d].sort();
    onChange(next.length === days.length ? [] : next);
  };
  return (
    <div className={`${inRow ? '' : 'col-span-2 '}flex flex-wrap items-center gap-2 text-xs text-text-muted`}>
      {!inRow && <span className="font-semibold text-text-muted">Went on{went.length === days.length ? ' (all)' : ''}:</span>}
      {days.map((d) => {
        const on = went.includes(d);
        const last = on && went.length === 1;
        return (
          <button
            key={d}
            onClick={() => toggle(d)}
            disabled={last}
            title={last ? 'You went at least one day' : on ? 'Tap if you missed this day' : 'Tap if you went this day'}
            aria-pressed={on}
            className={`rounded-full border px-2.5 py-1 ${on ? 'border-transparent bg-accent-tint text-text' : 'border-transparent bg-neutral-soft text-text-muted line-through'}`}
          >
            {new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })}
          </button>
        );
      })}
    </div>
  );
};

// The seen tick draws itself (design-refresh-2.md, section 4); under reduced motion it is simply there.
const DrawnTick: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => {
  const still = useReducedMotion();
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <motion.path d="M20 6 9 17l-5-5" initial={still ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.28, ease: 'easeOut' }} />
    </svg>
  );
};

type Seen = LoggedEvent['seen'][number];
type SeenPatch = NonNullable<EventPatch['seen']>;

const toPatch = (seen: Seen[]): SeenPatch => toSeenInput(seen);

// Whether you went, for an event added before it happened. Until you say,
// it is left out of Stats, Artists and the Map. Once it is over the app
// asks; "Yes" counts it at once, then offers the acts you planned to see
// and the lineup to tick, and the days you went. Nothing is ticked for you
// that wasn't already on the event.
type Offered = { key: string; name: string; from: 'you' | 'lineup'; role?: Seen['role'] };
const WentCard: React.FC<{
  event: LoggedEvent;
  lineupActs: EditionPerformance[];
  days: string[];
  canReview: boolean;
  onSave: (patch: EventPatch) => void;
  onReview: () => void;
  offered: Offered[] | null;
  setOffered: (offered: Offered[] | null) => void;
}> = ({ event, lineupActs, days, canReview, onSave, onReview, offered, setOffered }) => {
  const state = attendanceOf(event, new Date().toISOString().slice(0, 10));
  const seenSignature = useMemo(() => event.seen.map((s) => s.key).join(','), [event.seen]);
  const memberPortraits = useMemberPortraits(seenSignature);
  const editionPortraits = useEditionPortraits(event.editionId);
  const portraits = useMemo(
    () => mergePortraitMaps(memberPortraits, editionPortraits),
    [memberPortraits, editionPortraits],
  );
  const seenKeys = new Set(event.seen.map((s) => s.key));
  const box = 'space-y-2 rounded-card border p-4 text-sm';

  if (offered) {
    const toggle = (o: Offered) =>
      onSave({
        seen: seenKeys.has(o.key)
          ? toPatch(event.seen.filter((s) => s.key !== o.key))
          : [...toPatch(event.seen), { name: o.name, from: o.from, role: o.role, roleFrom: o.role ? o.from : undefined }],
      });
    return (
      <div className={`${box} border-line bg-good-soft`}>
        <p className="inline-flex items-center gap-1 font-semibold text-text">
          <DrawnTick className="text-good" /> Counted. Who did you see?
        </p>
        {offered.length > 0 && (
          <>
            <p className="text-xs text-text-muted">
              {event.seen.length || offered.some((o) => o.from === 'you') ? 'Untick anyone you missed' : 'Tap who you saw'}
              {lineupActs.length ? ', and tap anyone else from the lineup.' : '.'}
            </p>
            <div className="flex max-h-56 flex-wrap gap-1.5 overflow-y-auto">
              {offered.map((o) => {
                const on = seenKeys.has(o.key);
                return (
                  <button
                    key={o.key}
                    onClick={() => toggle(o)}
                    aria-pressed={on}
                    className={`inline-flex min-h-11 items-center gap-1 rounded-full border px-2.5 py-1 text-xs sm:min-h-9 ${on ? 'border-transparent bg-accent-tint text-text' : 'border-transparent bg-neutral-soft text-text-muted hover:text-text'}`}
                  >
                    {on && <DrawnTick className="h-3 w-3 text-accent" />}
                    {o.name}
                  </button>
                );
              })}
            </div>
          </>
        )}
        {days.length > 1 && <DaysWent days={days} attended={event.daysAttended} onChange={(daysAttended) => onSave({ daysAttended })} />}
        <div className="flex flex-wrap items-center gap-3">
          {canReview && <Button variant="primary" onClick={onReview}>Review the lineup</Button>}
          <Button onClick={() => setOffered(null)}>Done</Button>
          <span className="text-xs text-text-muted">Add anyone else under Who you saw.</span>
        </div>
      </div>
    );
  }

  if (state === 'upcoming') return null; // The poster says it is not counted yet.

  if (state === 'missed') {
    return (
      <div className={`${box} flex flex-wrap items-center justify-between gap-2 border-line text-text-muted`}>
        <span>You didn't go, so it isn't counted.</span>
        <button onClick={() => onSave({ attendance: null })} className="text-xs text-text-muted hover:underline">
          I did go
        </button>
      </div>
    );
  }

  // "Did you go?" is in the hero bar. "Yes, I went" there opens the picker above.
  return null;
};

// Who you saw. Each act is a row that shows only what is stored about it; a tap on the row opens its editor in a Sheet.
// Typing offers acts you've entered on other events; a click, or arrow keys then Enter, adds one as you spelled it
// before. Enter alone adds what you typed. Typing a B2B act's name again adds its solo set.
// Concert lineup: "+ Add" a name (it joins Who I Saw, which feeds the shared lineup), one-tap names from the
// event name, and a small link to the full lookup (docs/specs/who-i-saw-lineup.md). Nothing is added without a tap.
const ConcertAdd: React.FC<{
  past: string[];
  offered: Array<{ key: string; name: string; role?: Seen['role'] }>;
  onAdd: (name: string, role?: Seen['role']) => void;
  onLookup: () => void;
}> = ({ past, offered, onAdd, onLookup }) => {
  const [draft, setDraft] = useState('');
  const add = (name: string) => {
    const n = name.trim();
    if (!n) return;
    onAdd(n);
    setDraft('');
  };
  return (
    <div className="space-y-2">
      {offered.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {offered.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => onAdd(s.name, s.role)}
              className="inline-flex items-center gap-1 rounded-full bg-neutral-soft px-2.5 py-1 text-text hover:bg-accent-tint"
            >
              <Plus className="h-3 w-3 text-accent" /> Add {s.name}?
            </button>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <SuggestInput
            value={draft}
            suggestions={past}
            onPick={add}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.defaultPrevented) {
                e.preventDefault();
                add(draft);
              }
            }}
            placeholder="Who played? Type a name"
            aria-label="Add an act to the lineup"
            className="w-full rounded-control border border-line bg-surface-2 px-3 py-1.5 text-sm text-text placeholder-text-faint focus:border-accent focus:outline-none"
          />
        </div>
        <Button onClick={() => add(draft)} disabled={!draft.trim()}>
          <Plus className="h-4 w-4" /> Add
        </Button>
      </div>
      <p className="text-xs text-text-muted">
        Acts you add go in Who I Saw too.{' '}
        <button type="button" onClick={onLookup} className="text-accent underline-offset-2 hover:underline">
          Look it up
        </button>{' '}
        to find openers from ticket and promoter pages.
      </p>
    </div>
  );
};

const SeenActs: React.FC<{
  seen: Seen[];
  sets: Map<string, string>;
  // Set types on the linked edition's lineup, by artist key (and slotId). Presence means the act is on the lineup,
  // and the lineup's value (including undefined when cleared) is authoritative so Lineup and Who You Saw never drift.
  sharedSets?: Map<string, string | undefined>;
  onSharedSet?: (act: { key: string; slotId?: string }, set: string | null) => Promise<boolean> | void;
  // Verified surprise guests on the linked edition's acts, offered one tap at a time (docs/specs/surprise-guests.md).
  sharedGuests?: Map<string, GuestOffer[]>;
  past: string[];
  pastSets: string[];
  inferredBilling: Record<string, InferredBilling>;
  portraits?: Partial<MemberPortraitsResponse> | null;
  onChange: (seen: SeenPatch) => void;
}> = ({
  seen,
  sets,
  sharedSets = new Map<string, string | undefined>(),
  onSharedSet,
  sharedGuests = new Map<string, GuestOffer[]>(),
  past,
  pastSets: pastSetsList,
  inferredBilling,
  portraits,
  onChange,
}) => {
  const [draft, setDraft] = useState('');
  const [active, setActive] = useState(-1);
  const [editing, setEditing] = useState<string | null>(null);
  // An act in a B2B without a solo set can be typed again, for its solo set.
  const canSolo = (s: Seen) => Boolean(s.b2b?.length) && !s.solo;
  const matches = matchNames(draft, past, new Set(seen.filter((s) => !canSolo(s)).map((s) => s.key)));
  const addNames = (names: string[]) => {
    const soloKeys = new Set(seen.filter(canSolo).map((s) => s.key));
    const solos = names.filter((n) => soloKeys.has(norm(n)));
    const fresh = names.filter((n) => !soloKeys.has(norm(n)));
    let next = seen;
    for (const n of solos) next = setSolo(next, norm(n), true);
    if (names.length) onChange([...toPatch(next), ...fresh.map((name) => ({ name, from: 'you' as const }))]);
    setDraft('');
    setActive(-1);
  };
  const add = () => addNames(draft.split(',').map((s) => s.trim()).filter(Boolean));
  const sharedSetFor = (s: { key: string; slotId?: string }) => {
    const sk = s.slotId ? `${s.key}::${s.slotId}` : '';
    if (sk && sharedSets.has(sk)) return { onLineup: true, set: sharedSets.get(sk) };
    if (sharedSets.has(s.key)) return { onLineup: true, set: sharedSets.get(s.key) };
    return { onLineup: false, set: undefined };
  };
  // One act's name and what is stored about it. The whole row is the button that opens its editor.
  const act = (s: SlotAct<Seen>) => {
    const shared = sharedSetFor(s);
    return (
      <React.Fragment key={s.asSolo ? `${s.key}:solo` : s.key}>
        <span className="text-sm font-medium text-text">{s.name}</span>
        <SetPill set={shared.onLineup ? shared.set : s.set} />
        {s.role === 'headliner' && (
          <span title="Headliner" aria-label="Headliner" className="inline-flex shrink-0 items-center text-warn">
            <Star className="h-3 w-3 fill-current" aria-hidden="true" />
          </span>
        )}
        {!s.role && inferredBilling[s.key] && <InferredRole inferred={inferredBilling[s.key]} />}
        {s.asSolo && <Pill>Solo</Pill>}
        {!s.asSolo && s.guests?.length ? (
          <span className="text-xs text-text-muted" title="Surprise guests: came out during this set. They don't count as seen.">
            with <NameList names={s.guests.map((g) => g.name)} />
          </span>
        ) : null}
      </React.Fragment>
    );
  };
  // Favourite sets: turning this on marks the set as a favourite.
  type SeenWithMeta = Seen & { _instanceId: string; _index: number };
  const seenWithMeta: SeenWithMeta[] = seen.map((s, i) => ({
    ...s,
    _instanceId: s.id ?? `${s.key}:${i}`,
    _index: i,
  }));
  const artists = seenWithMeta.filter((s) => s.role !== 'support');
  const support = seenWithMeta.filter((s) => s.role === 'support');
  // One row per slot: a B2B shows its acts in one row, joined by "B2B". The heart toggles the favourite set and the rest
  // of the row opens the act's editor, so each part of the row does one thing.
  const slot = (acts: Array<SlotAct<SeenWithMeta>>) => {
    const favourite = acts.some((a) => a.favourite);
    const time = acts.map((a) => sets.get(a.key)).find(Boolean);
    const primary = acts[0];
    const instanceId = primary._instanceId + (primary.asSolo ? ':solo' : '');
    const slotAlias = acts.find((a) => a.alias)?.alias;
    const slotConstituents = acts.length >= 2 ? acts.map((a) => ({ key: a.key, name: a.name })) : undefined;
    const slotAvatarName = slotAlias ?? (acts.length >= 2 ? acts.map((a) => a.name).join(' b2b ') : primary.name);
    return (
      <li
        key={slotId(acts)}
        className={`flex items-stretch border-l-[3px] ${favourite ? 'border-l-rose-400 bg-rose-500/[0.06]' : 'border-l-transparent'}`}
      >
        <button
          type="button"
          onClick={() => {
            const targetIndices = new Set(acts.map((a) => a._index));
            const nextOn = !acts.some((a) => a.favourite);
            onChange(toPatch(seen).map((s, i) => (targetIndices.has(i) ? { ...s, favourite: nextOn } : s)));
          }}
          aria-pressed={favourite}
          aria-label={favourite ? 'Favorite set. Tap to unset.' : 'Mark as favorite set'}
          title={favourite ? 'Favorite set' : 'Mark as favorite set'}
          className="flex w-10 shrink-0 items-center justify-center hover:bg-rose-500/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Heart className={`h-4 w-4 ${favourite ? 'fill-rose-400 text-rose-400' : 'text-text-faint'}`} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => setEditing(instanceId)}
          title="Opens this act's billing, set type and B2B partners."
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 py-2 pr-3 text-left row-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent sm:min-h-0"
        >
          <ArtistAvatar
            name={slotAvatarName}
            artistKey={acts.length === 1 ? primary.key : undefined}
            constituents={slotConstituents}
            portraits={portraits}
            size="xs"
          />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              {acts.some((a) => a.alias) && (
                <span className="mr-0.5 font-semibold text-text">
                  {acts.find((a) => a.alias)?.alias}
                </span>
              )}
              {acts.some((a) => a.alias) && <span className="mr-0.5 text-xs text-text-muted">(</span>}
              {acts.map((a, i) => (
                <React.Fragment key={a.key}>
                  {i > 0 && <span className="text-xs text-text-muted">B2B</span>}
                  {act(a)}
                </React.Fragment>
              ))}
              {acts.some((a) => a.alias) && <span className="text-xs text-text-muted">)</span>}
            </span>
            {time && (
              <span className="mt-0.5 block truncate text-xs tabular-nums text-text-muted" title={time}>
                {time}
              </span>
            )}
          </span>
        </button>
      </li>
    );
  };
  const editingAct = seenWithMeta.find((s) => s._instanceId === editing || `${s._instanceId}:solo` === editing);
  return (
    <div className="space-y-2">
      {/* The list scrolls in its own box, edge-to-edge across the card, so long B2B names and set times have room. */}
      <div className="-mx-4 max-h-80 space-y-2 overflow-y-auto">
        {artists.length > 0 ? (
          <ul className="divide-y divide-line border-y border-line" aria-label="Artists">{seenSlots(artists).map(slot)}</ul>
        ) : (
          <p className="px-4 text-xs text-text-muted">None yet. Add who you saw below.</p>
        )}
        {support.length > 0 && (
          <>
            <p className="px-4 pt-1 text-[11px] font-semibold uppercase tracking-wide text-text-muted">Supporting</p>
            <ul className="divide-y divide-line border-y border-line" aria-label="Supporting">{seenSlots(support).map(slot)}</ul>
          </>
        )}
      </div>
      <input
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setActive(-1);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && matches.length) {
            e.preventDefault();
            setActive((i) => (i + 1) % matches.length);
          } else if (e.key === 'ArrowUp' && matches.length) {
            e.preventDefault();
            setActive((i) => (i <= 0 ? matches.length - 1 : i - 1));
          } else if (e.key === 'Enter' && matches[active]) {
            e.preventDefault();
            addNames([matches[active]]);
          } else if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          } else if (e.key === 'Escape') setDraft('');
        }}
        onBlur={add}
        placeholder={seen.length ? 'Add another' : 'Type a name and press Enter'}
        aria-label="Add an act you saw"
        className="w-full rounded-control border border-dashed border-line-strong bg-transparent px-3 py-2 text-sm text-text placeholder-text-faint focus:border-accent focus:outline-none"
      />
      {matches.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-1.5 pb-1" role="listbox" aria-label="Acts you've entered before">
          <span className="text-[11px] text-text-muted">Seen before:</span>
          {matches.map((name, i) => (
            <button
              key={name}
              role="option"
              aria-selected={i === active}
              // mousedown, so the input's blur doesn't add the half-typed text first
              onMouseDown={(e) => {
                e.preventDefault();
                addNames([name]);
              }}
              className={`rounded-full border px-2.5 py-0.5 text-xs ${
                i === active ? 'border-transparent bg-accent-tint text-text' : 'border-transparent bg-neutral-soft text-text-muted hover:text-text'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      <Sheet open={Boolean(editingAct)} title={editingAct?.name ?? ''} onClose={() => setEditing(null)}>
        {editingAct && (
          <ActEditor
            seen={seen}
            act={editingAct}
            actIndex={editingAct._index}
            time={sets.get(editingAct.key)}
            onLineup={sharedSetFor(editingAct).onLineup}
            sharedSet={sharedSetFor(editingAct).set}
            onSharedSet={onSharedSet}
            lineupGuests={guestOffers(sharedGuests, editingAct)}
            pastArtists={past}
            onChange={onChange}
            onRemoved={() => setEditing(null)}
          />
        )}
      </Sheet>
    </div>
  );
};

// One act's settings, in the Sheet: billing, set, B2B partners, the solo set, and the favourite. Each change saves at
// once, through the same helpers the chip used (setSolo, pairB2b, leaveB2b, toSeenInput).
const ActEditor: React.FC<{
  seen: Seen[];
  act: Seen;
  actIndex?: number;
  time?: string;
  onLineup?: boolean;
  sharedSet?: string;
  onSharedSet?: (act: { key: string; slotId?: string }, set: string | null) => Promise<boolean> | void;
  lineupGuests?: GuestOffer[];
  pastArtists?: string[];
  onChange: (seen: SeenPatch) => void;
  onRemoved: () => void;
}> = ({ seen, act, actIndex, time, onLineup = false, sharedSet, onSharedSet, lineupGuests = [], pastArtists = [], onChange, onRemoved }) => {
  const toast = useToast();
  const [picking, setPicking] = useState(false);
  const [guestDraft, setGuestDraft] = useState('');
  const targetIndex = actIndex !== undefined ? actIndex : seen.findIndex((s) => (s.id && act.id ? s.id === act.id : s.key === act.key));
  const key = act.key;
  const actRef = act.id ?? act.key;
  const addGuestNamed = (name: string) => {
    const trimmed = name.trim();
    if (trimmed) onChange(toPatch(addGuest(seen, actRef, trimmed)));
    setGuestDraft('');
  };
  const patchAct = (change: Partial<SeenPatch[number]>) =>
    onChange(toPatch(seen).map((s, i) => (i === targetIndex ? { ...s, ...change } : s)));
  const partners = seen.filter((s, i) => i !== targetIndex && act.b2b?.includes(s.key));
  const free = seen.filter((s, i) => i !== targetIndex && !act.b2b?.includes(s.key));
  const [bursts, setBursts] = useState(0);
  const billingHelp = !act.role
    ? 'No role stated, so it counts as Artist.'
    : act.roleFrom === 'you'
      ? 'Your choice.'
      : act.roleFrom === 'lineup'
        ? 'From the lineup. Changing it here makes it your choice.'
        : 'Set on this act. Changing it here makes it your choice.';
  return (
    <div className="space-y-5">
      {time && <p className="text-sm text-text-muted">Set time: {time}</p>}
      <section className="space-y-2">
        <h4 className={sectionTitle}>Billing</h4>
        <Segmented<'headliner' | 'artist' | 'support'>
          label="Billing"
          value={act.role ?? 'artist'}
          onChange={(v) => patchAct({ role: v === 'artist' ? null : v, roleFrom: 'you' })}
          options={[
            { value: 'headliner', label: 'Headliner' },
            { value: 'artist', label: 'Artist' },
            { value: 'support', label: 'Supporting' },
          ]}
        />
        <p className="text-xs text-text-muted">{billingHelp}</p>
      </section>
      <section className="space-y-2">
        <h4 className={sectionTitle}>Set</h4>
        <SetTypePicker
          value={onLineup ? sharedSet : act.set}
          shared={Boolean(onLineup && onSharedSet)}
          onPick={(set) => {
            if (onLineup && onSharedSet) {
              void onSharedSet(act, set);
            } else {
              patchAct({ set });
            }
          }}
        />
      </section>
      <section className="space-y-2">
        <h4 className={sectionTitle}>Played B2B with</h4>
        <div className="flex flex-wrap items-center gap-1.5">
          {partners.map((p) => (
            <span key={p.key} className="inline-flex items-center gap-1 rounded-full bg-surface-3 py-1 pl-2.5 pr-1 text-sm text-text">
              {p.name}
              <button
                type="button"
                onClick={() => onChange(toPatch(leaveB2b(seen, p.key)))}
                aria-label={`Take ${p.name} out of the B2B`}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-text-muted hover:text-text"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          {!partners.length && <span className="text-xs text-text-muted">No one yet.</span>}
          {free.length > 0 && (
            <Button onClick={() => setPicking((p) => !p)} aria-expanded={picking}>
              Pick an act {picking ? '▴' : '▾'}
            </Button>
          )}
        </div>
        {picking && (
          <div className="flex flex-wrap gap-1.5">
            {free.map((o) => (
              <Button
                key={o.key}
                onClick={() => {
                  onChange(toPatch(pairB2b(seen, key, o.key)));
                  setPicking(false);
                }}
              >
                {o.name}
              </Button>
            ))}
          </div>
        )}
        <p className="text-xs text-text-muted">Both still count as seen, each with full credit.</p>
      </section>
      <section className="space-y-2">
        <h4 className={sectionTitle}>Surprise guests</h4>
        <div className="flex flex-wrap items-center gap-1.5">
          {(act.guests ?? []).map((g) => (
            <span key={g.key} className="inline-flex items-center gap-1 rounded-full bg-surface-3 py-1 pl-2.5 pr-1 text-sm text-text">
              {g.name}
              <button
                type="button"
                onClick={() => onChange(toPatch(removeGuest(seen, actRef, g.key)))}
                aria-label={`Remove ${g.name} as a guest`}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-text-muted hover:text-text"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          {!act.guests?.length && <span className="text-xs text-text-muted">No one yet.</span>}
        </div>
        {lineupGuests.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-text-muted">On the shared lineup:</span>
            {lineupGuests.map((g) => (
              <Button key={g.key} onClick={() => addGuestNamed(g.name)} aria-label={`Add ${g.name}: came out during ${act.name}'s set`}>
                + {g.name}
              </Button>
            ))}
          </div>
        )}
        <SuggestInput
          value={guestDraft}
          suggestions={pastArtists.filter((n) => norm(n) !== key && !(act.guests ?? []).some((g) => g.key === norm(n)))}
          onPick={addGuestNamed}
          onChange={(e) => setGuestDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addGuestNamed(guestDraft);
            }
          }}
          placeholder="Who came out during this set?"
          aria-label={`Add a surprise guest during ${act.name}'s set`}
          className="w-full rounded-control border border-line bg-surface-2 px-3 py-1.5 text-sm text-text placeholder-text-faint focus:border-accent focus:outline-none"
        />
        <p className="text-xs text-text-muted">An unannounced appearance, like a vocalist or a cameo. It links to their artist page and doesn't count as seeing them.</p>
      </section>
      {partners.length > 0 && (
        <section className="space-y-1.5">
          <h4 className={sectionTitle}>Name they play under together</h4>
          <input
            className="w-full rounded-control border border-line bg-surface-2 px-3 py-1.5 text-sm text-text placeholder-text-faint focus:border-accent focus:outline-none"
            placeholder="e.g. Subjohnics, Kx5, ISOKNOCK"
            value={act.alias ?? ''}
            onChange={(e) => {
              const val = e.target.value.trim() || undefined;
              const partnerKeys = new Set([key, ...partners.map((p) => p.key)]);
              onChange(toPatch(seen.map((s) => (partnerKeys.has(s.key) ? { ...s, alias: val } : s))));
            }}
          />
          <p className="text-xs text-text-muted">Optional, e.g. Subjohnics for John Summit B2B Subtronics.</p>
        </section>
      )}
      {partners.length > 0 && (
        <Switch checked={Boolean(act.solo)} onChange={(v) => onChange(toPatch(setSolo(seen, key, v)))} label="Also played a solo set" />
      )}
      <div className="relative">
        <Switch
          checked={Boolean(act.favourite)}
          onChange={(v) => {
            if (v) setBursts((n) => n + 1);
            onChange(toPatch(seen).map((s, i) => (i === targetIndex ? { ...s, favourite: v } : s)));
          }}
          label="Favorite set"
          helper="Mark sets that were highlights of the event."
        />
        <Burst icon={Heart} trigger={bursts} />
      </div>
      <Button
        variant="danger"
        className="w-full"
        onClick={() => {
          const before = seen;
          onChange(toPatch(seen.filter((_, i) => i !== targetIndex)));
          onRemoved();
          toast({ message: `Removed ${act.name}`, action: { label: 'Undo', onClick: () => onChange(toPatch(before)) } });
        }}
      >
        Remove from who you saw
      </Button>
    </div>
  );
};

function candidateLine(c: DetailCandidate): string {
  return [whenLabel(c), c.venue, c.city, c.country].filter(Boolean).join(' · ');
}


// Venues and cities you've entered before, most used first.
function pastValues(events: LoggedEvent[], field: 'venue' | 'city'): string[] {
  const counts = new Map<string, number>();
  for (const e of events) {
    const v = e[field]?.trim();
    if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
}


export const EventDetail: React.FC<EventDetailProps> = ({ event: propEvent, events, onChange, onDeleted, onClose, rows, onOpen, onManage, onOpenHistory }) => {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // GET /api/events serves slim summaries (0091: no sources/captured/input, trimmed resolved details).
  // Hydrate those full fields from the existing eventsApi.get(id) call so EventDetail and EventSources stay complete.
  const [hydrated, setHydrated] = useState<LoggedEvent | null>(null);
  useEffect(() => {
    setHydrated((prev) => (prev?.id === propEvent.id ? prev : null));
  }, [propEvent.id]);
  const event = useMemo(() => {
    if (!hydrated || hydrated.id !== propEvent.id) return propEvent;
    const hNewer = hydrated.updatedAt >= propEvent.updatedAt;
    const sameStatus = hydrated.details.status === propEvent.details.status;
    const hDetailsRicher =
      sameStatus &&
      hNewer &&
      ((!propEvent.details.checkedAt && Boolean(hydrated.details.checkedAt)) ||
        (propEvent.details.notes.length === 0 && hydrated.details.notes.length > 0) ||
        (hydrated.details.candidates.length > propEvent.details.candidates.length) ||
        (!propEvent.details.nearMatches?.length && Boolean(hydrated.details.nearMatches?.length)));
    return {
      ...propEvent,
      input: hydrated.input || propEvent.input,
      sources: hNewer || !Object.keys(propEvent.sources).length ? hydrated.sources : propEvent.sources,
      details: hNewer || hDetailsRicher || (hydrated.details.candidates.length > propEvent.details.candidates.length) ? hydrated.details : propEvent.details,
      ...(hydrated.captured && !propEvent.captured ? { captured: hydrated.captured } : {}),
    };
  }, [propEvent, hydrated]);
  // Your badges for this event, from your own log (docs/specs/format-and-badges.md). Shown only to you.
  const badges = useMemo(() => {
    const list = events.some((e) => e.id === event.id) ? events.map((e) => (e.id === event.id ? event : e)) : [...events, event];
    return badgesFor(list, { today: new Date().toISOString().slice(0, 10) }).get(event.id) ?? [];
  }, [events, event]);
  const isOwner = useIsOwner();
  const canManageEdition = isOwner || Boolean(onManage);
  const [job, setJob] = useState<LookupJob | null>(null);
  const [edition, setEdition] = useState<Edition | null>(null);
  const [inferred, setInferred] = useState<Partial<Record<InferenceField, InferredView>>>({});
  const [inferredBilling, setInferredBilling] = useState<Record<string, InferredBilling>>({});
  // The header photo (docs/specs/artist-photo-showcase.md §4 & event-taxonomy-and-hierarchy.md §2):
  // shown for a non-festival, non-brand concert using the unified headliner precedence:
  // user choice (seen) > explicit edition billing > edition.artistKeys > tour series.artistKeys > read-time inferredBilling.
  const namedAfterKey = useMemo(() => {
    const resolvedKind = event.kind ?? eventScale({ ...event, kind: undefined }, edition ? lineupFacts(edition) : undefined).kind;
    if (
      resolvedKind === 'festival' ||
      event.editionFormat === 'festival' ||
      event.editionFormat === 'camping_festival' ||
      event.seriesBrand ||
      edition?.seriesBrandId ||
      edition?.seriesBrand
    ) {
      return null;
    }
    const userHeadKeys = [...new Set(event.seen.filter((s) => s.role === 'headliner').map((s) => s.key))];
    if (userHeadKeys.length === 1) return userHeadKeys[0];
    if (userHeadKeys.length > 1) return null;
    const explicitHeadKeys = [
      ...new Set(
        (edition?.performances ?? [])
          .filter((p) => p.status !== 'cancelled' && p.billing === 'headliner')
          .map((p) => p.artistKey),
      ),
    ];
    if (explicitHeadKeys.length === 1) return explicitHeadKeys[0];
    if (explicitHeadKeys.length > 1) return null;
    const editionArtistKeys = event.editionArtistKeys ?? edition?.artistKeys ?? [];
    if (editionArtistKeys.length === 1) return editionArtistKeys[0];
    if (editionArtistKeys.length > 1) return null;
    if (event.seriesKind === 'concert' && !event.seriesBrand && event.seriesArtistKeys?.length === 1) {
      return event.seriesArtistKeys[0];
    }
    const inferredHeads = Object.entries(inferredBilling).filter(([, b]) => b.role === 'headliner');
    if (inferredHeads.length === 1) return inferredHeads[0][0];
    return null;
  }, [
    inferredBilling,
    event,
    edition,
  ]);
  const headerMemberPortraits = useMemberPortraits(namedAfterKey ?? undefined);
  const headerEditionPortraits = useEditionPortraits(namedAfterKey ? event.editionId : null);
  const { headerPhoto, headerStubPhoto } = useMemo(() => {
    if (!namedAfterKey) return { headerPhoto: undefined, headerStubPhoto: undefined };
    const name =
      event.seen.find((s) => s.key === namedAfterKey)?.name ??
      edition?.performances.find((p) => p.artistKey === namedAfterKey)?.name ??
      namedAfterKey;
    const resolved = resolveArtistPortraits(
      { key: namedAfterKey, name },
      mergePortraitMaps(headerMemberPortraits, headerEditionPortraits),
      { size: 48 },
    );
    const item = resolved.mode === 'single' ? resolved.items[0] : undefined;
    return {
      headerPhoto: item?.urlLg,
      headerStubPhoto: item?.url ?? item?.urlLg,
    };
  }, [namedAfterKey, event.seen, edition, headerMemberPortraits, headerEditionPortraits]);
  // The Event Match result for this bill, from LineupDna, shown as pills in the lineup table.
  const [suggestions, setSuggestions] = useState<ArtistSuggestion[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [justChecked, setJustChecked] = useState(false);
  useEffect(() => {
    setJustChecked(false);
    setCheckError(null);
  }, [event.id]);
  const [lineupUrl, setLineupUrl] = useState('');
  // Concerts get "+ Add" first; "Look it up" opens the full lineup lookup (docs/specs/who-i-saw-lineup.md).
  const [lookupOpen, setLookupOpen] = useState(false);
  // Whether Gemini is set up and how much of today's budget is left, for
  // "Deep search with AI".
  const [lineupStatus, setLineupStatus] = useState<LineupStatus | null>(null);
  useEffect(() => {
    lineupApi.status().then(setLineupStatus, () => {});
  }, [event.details.checkedAt]);
  const [showLog, setShowLog] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [weekendPromptDismissed, setWeekendPromptDismissed] = useState(false);
  const [weekendOpen, setWeekendOpen] = useState(false);
  const [confirmingMissed, setConfirmingMissed] = useState(false);
  const [highlightedSource, setHighlightedSource] = useState<string | null>(null);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const whenWhereRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setWeekendPromptDismissed(false);
    setWeekendOpen(false);
    setHighlightedSource(null);
    setOpenRow(null);
  }, [event.id]);

  const others = events.filter((e) => e.id !== event.id);
  const [venueChoices, setVenueChoices] = useState<VenueLocation[]>([]);
  const pastVenues = pastValues(others, 'venue');
  // Shared venue names first, then the venues in your own log; both are offered while typing.
  const [sharedVenues, setSharedVenues] = useState<string[]>([]);
  useEffect(() => {
    if (isSampleMode()) return;
    let live = true;
    void sharedVenueNamesOnce().then((names) => {
      if (live) setSharedVenues(names);
    });
    return () => {
      live = false;
    };
  }, []);
  const venueNames = [...new Set([...sharedVenues, ...pastVenues])];
  // Cities you gave before, as "Las Vegas, NV": picking one brings its state
  // and, when none is stored, its country.
  const { places: pastPlaces, cities: pastCities } = useMemo(() => buildPastPlaces(others), [events, event.id]);
  const { setCityQuery, citySuggestions, mapOffer } = usePlaceAutofill({
    city: event.city,
    region: event.region,
    country: event.country,
    pastCities,
    guessDelayMs: 0,
  });
  const saveCity = (v: string) => save(cityPickPatch(text(v), pastPlaces, event.country));
  const pastArtists = useMemo(() => pastArtistNames(others), [events, event.id]);
  const pastCompanions = useMemo(() => pastCompanionNames(others), [events, event.id]);
  const pastSetsList = useMemo(() => pastSets(events), [events]);

  // A member's Verify, or the owner's Confirm, on an inferred value of this event. Reloads to show the result.
  const verifyInferred = async (inferenceId: string) => {
    if (isOwner) await canonicalApi.confirmInference(inferenceId);
    else await eventsApi.verifyInference(event.id, inferenceId);
    await load();
  };

  const load = useCallback(async () => {
    try {
      const data = await eventsApi.get(propEvent.id);
      setJob(data.job);
      setEdition(data.edition);
      setInferred(data.inferred ?? {});
      setInferredBilling(data.inferredBilling ?? {});
      setSuggestions(data.suggestions ?? []);
      if (data.event) {
        setHydrated(data.event);
        if (data.event.details.status !== propEvent.details.status) {
          onChangeRef.current(data.event);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [propEvent.id, propEvent.details.status]);

  useEffect(() => {
    void load();
  }, [load, propEvent.lineupJobId, propEvent.editionId, propEvent.seen.length, propEvent.details.status]);

  // Slower: parts of the name MusicBrainz knows as artists. Only re-query when the event id or name changes,
  // never on seen-act ticks.
  useEffect(() => {
    let cancelled = false;
    eventsApi
      .nameArtists(event.id)
      .then((more) => {
        if (!cancelled && more.length) {
          setSuggestions((list) => [...list, ...more.filter((m) => !list.some((s) => s.key === m.key))]);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [event.id, event.name]);

  useEffect(() => {
    const isJobActive = isActive(job?.status);
    const isDetailsPending = event.details.status === 'pending';
    if (!isJobActive && !isDetailsPending) return;

    let live = true;
    let timer: ReturnType<typeof setTimeout>;

    const poll = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const res = await eventsApi.pollOne(event.id);
        if (!live) return;
        setJob((prev) => (res.job && prev && prev.id === res.job.id ? { ...prev, ...res.job } : res.job));
        const jobFinished = isJobActive && !isActive(res.job?.status);
        const detailsDone = isDetailsPending && res.detailsStatus !== 'pending';
        if (jobFinished || detailsDone) {
          void load();
          return;
        }
      } catch {
        // Keep polling on transient error
      }
      if (live && !(typeof document !== 'undefined' && document.hidden)) {
        timer = setTimeout(poll, 2000);
      }
    };

    const onVisibility = () => {
      if (!live || typeof document === 'undefined' || document.hidden) return;
      clearTimeout(timer);
      void poll();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    if (typeof document === 'undefined' || !document.hidden) timer = setTimeout(poll, 2000);
    return () => {
      live = false;
      clearTimeout(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [event.id, event.details.status, job?.status, load]);

  const run = async (label: string, fn: () => Promise<LoggedEvent | void>): Promise<LoggedEvent | void> => {
    setBusy(label);
    setError(null);
    setCheckError(null);
    try {
      const updated = await fn();
      if (updated) {
        setHydrated(updated);
        onChange(updated);
      }
      return updated;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const isCheckAction =
        label === "research" ||
        label === "research-gemini" ||
        label === "pick" ||
        label === "dismiss-canon" ||
        label === "paste-details";
      if (label === "pick" && /no longer available/i.test(message)) {
        const refreshed = `${message} Refreshed with the latest results — try Apply again.`;
        clearRetainedCandidates(event.id);
        setError(refreshed);
        setCheckError(refreshed);
        void load();
      } else {
        setError(message);
        if (isCheckAction) setCheckError(message);
      }
      return undefined;
    } finally {
      setBusy(null);
    }
  };

  const jumpToSources = () => {
    document.getElementById("event-sources")?.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
  };

  const handleTopCheckDetails = async () => {
    const activeBefore = typeof document !== "undefined" ? document.activeElement : null;
    const updated = await run("research", () => eventsApi.research(event.id));
    setJustChecked(true);
    if (!updated || typeof document === "undefined" || typeof window === "undefined") return;
    const activeAfter = document.activeElement;
    const focusedOtherInput =
      activeAfter &&
      activeAfter !== activeBefore &&
      (activeAfter.tagName === "INPUT" ||
        activeAfter.tagName === "TEXTAREA" ||
        activeAfter.tagName === "SELECT" ||
        (activeAfter as HTMLElement).isContentEditable);
    if (focusedOtherInput) return;
    const sourcesEl = document.getElementById("event-sources");
    if (!sourcesEl) return;
    const belowFold = sourcesEl.getBoundingClientRect().top > window.innerHeight - 40;
    if (!belowFold) return;
    const cands = updated.details.candidates ?? [];
    const singleNeedsReview =
      cands.length === 1 &&
      buildCandidatePickBundle(cands[0], {
        eventFormat: updated.format ?? null,
        existingSeenKeys: (updated.seen ?? []).map((s) => s.key),
      }).needsReview;
    const shouldScroll =
      cands.length > 1 ||
      singleNeedsReview ||
      updated.details.status === "none";
    if (shouldScroll) {
      sourcesEl.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
    }
  };
  // Saves are tracked for the status line. A failed patch is kept so Try again can resend it.
  const [track, setTrack] = useState<SaveTrack<EventPatch>>(() => emptyTrack<EventPatch>());
  const trackRef = useRef(track);
  const pendingSaves = useRef(new Set<Promise<unknown>>());
  const [flashing, setFlashing] = useState<string[]>([]);
  const flashTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
  }, []);
  const [hint] = useState(() => {
    try {
      const visit = hintVisit(window.localStorage.getItem(HINT_KEY));
      window.localStorage.setItem(HINT_KEY, String(visit.next));
      return visit.show;
    } catch {
      return false;
    }
  });
  const update = (fn: (t: SaveTrack<EventPatch>) => SaveTrack<EventPatch>) => {
    trackRef.current = fn(trackRef.current);
    setTrack(trackRef.current);
  };
  const flash = (keys: string[]) => {
    setFlashing(keys);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashing([]), 1000);
  };
  const SEEN_DEBOUNCE_MS = 700;
  const [optimisticSeen, setOptimisticSeen] = useState<LoggedEvent['seen'] | null>(null);
  const pendingSeenRef = useRef<EventPatch['seen'] | null>(null);
  const seenTimerRef = useRef<number | null>(null);
  const shownSeen = optimisticSeen ?? event.seen;
  useEffect(() => {
    setOptimisticSeen(null);
    pendingSeenRef.current = null;
    if (seenTimerRef.current !== null) {
      window.clearTimeout(seenTimerRef.current);
      seenTimerRef.current = null;
    }
  }, [event.id]);

  const patchChainRef = useRef<Promise<void>>(Promise.resolve());
  const sendPatch = (patch: EventPatch): Promise<boolean> => {
    update(beginSave);
    const sent = patchChainRef.current.then(() =>
      eventsApi.update(event.id, patch).then(
        (updated) => {
          setHydrated(updated);
          onChange(updated);
          if (patch.seen !== undefined && pendingSeenRef.current === null) setOptimisticSeen(null);
          update((t) => succeedSave(t, Date.now()));
          flash(Object.keys(patch));
          return true;
        },
        () => {
          if (patch.seen !== undefined && pendingSeenRef.current === null) setOptimisticSeen(null);
          update((t) => failSave(t, patch));
          return false;
        },
      ),
    );
    patchChainRef.current = sent.then(
      () => undefined,
      () => undefined,
    );
    pendingSaves.current.add(sent);
    void sent.finally(() => pendingSaves.current.delete(sent));
    return sent;
  };
  const flushSeen = (): Promise<boolean> => {
    if (seenTimerRef.current !== null) {
      window.clearTimeout(seenTimerRef.current);
      seenTimerRef.current = null;
    }
    const next = pendingSeenRef.current;
    if (next === null) return Promise.resolve(true);
    pendingSeenRef.current = null;
    return sendPatch({ seen: next });
  };
  const flushSeenRef = useRef(flushSeen);
  flushSeenRef.current = flushSeen;
  useEffect(() => () => {
    void flushSeenRef.current();
  }, []);
  const save = (patch: EventPatch): Promise<boolean> => {
    const keys = Object.keys(patch);
    if (keys.length === 1 && patch.seen !== undefined) {
      const existingByName = new Map(shownSeen.map((s) => [s.name.trim().toLowerCase(), s]));
      const nextOptimistic: LoggedEvent['seen'] = patch.seen.map((item) => {
        const prev = existingByName.get(item.name.trim().toLowerCase());
        return {
          ...(prev ?? {}),
          key: prev?.key || item.name.trim().toLowerCase(),
          name: item.name,
          from: item.from ?? prev?.from ?? 'you',
          ...(item.role ? { role: item.role } : {}),
          ...(item.roleFrom ? { roleFrom: item.roleFrom } : {}),
          ...(item.alias ? { alias: item.alias } : {}),
          ...(item.b2b?.length ? { b2b: item.b2b } : {}),
          ...(item.set ? { set: item.set } : {}),
          ...(item.favourite ? { favourite: true } : {}),
          ...(item.slotId ? { slotId: item.slotId } : {}),
          ...(item.guests?.length
            ? {
                guests: item.guests.map((g) => ({
                  key: g.name.trim().toLowerCase(),
                  name: g.name,
                  from: g.from ?? 'you',
                })),
              }
            : {}),
        };
      });
      setOptimisticSeen(nextOptimistic);
      pendingSeenRef.current = patch.seen;
      if (seenTimerRef.current !== null) window.clearTimeout(seenTimerRef.current);
      seenTimerRef.current = window.setTimeout(() => {
        void flushSeenRef.current();
      }, SEEN_DEBOUNCE_MS);
      return Promise.resolve(true);
    }
    void flushSeen();
    return sendPatch(patch);
  };
  // Shared Format and house rules live on the linked edition, not the event (docs/specs/format-and-badges.md).
  const [formatBusy, setFormatBusy] = useState(false);
  const [formatNote, setFormatNote] = useState<string | null>(null);
  const saveFormat = async (body: { format?: string | null; houseRules?: string[] }) => {
    setFormatBusy(true);
    setFormatNote(null);
    try {
      const r = await eventsApi.setFormat(event.id, body);
      if (r.proposed) setFormatNote('Sent to the owner to check, because this event already has one.');
      else if (r.event) {
        onChange(r.event);
        flash(['format']);
      }
    } catch (err) {
      setFormatNote(err instanceof Error ? err.message : 'Could not save the Format.');
    } finally {
      setFormatBusy(false);
    }
  };
  const formatShown = [
    formatLabel(event.editionFormat ?? event.format),
    ...(event.editionHouseRules ?? []).map((k) => HOUSE_RULES.find((r) => r.key === k)?.label).filter(Boolean),
  ].filter(Boolean).join(' · ');
  const setting = settingOf(event.editionFormat, event.venueSetting);
  const formatGuessed = isGuessedFormat(event.editionFormatReason);
  const retrySaves = () => {
    const { track: rest, patches } = takeFailed(trackRef.current);
    update(() => rest);
    patches.forEach((patch) => sendPatch(patch));
  };
  // Closing first blurs the field being typed in, so its save starts and is waited for. A failed save keeps the detail open.
  const requestClose = async () => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    await flushSeen();
    await Promise.all([...pendingSaves.current]);
    if (trackRef.current.failed.length > 0) return;
    onClose();
  };
  // Moving to another event waits for saves in flight, as closing does, and stays here when one failed.
  const goTo = async (id: string) => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    await flushSeen();
    await Promise.all([...pendingSaves.current]);
    if (trackRef.current.failed.length > 0) return;
    onOpen(id);
  };
  const [weatherNote, setWeatherNote] = useState<string | null>(null);
  const lookUpWeather = () =>
    run('weather', async () => {
      const r = await eventsApi.weather(event.id);
      setWeatherNote(r.note ?? null);
      return r.event;
    });
  // The Weather row's magnifying glass shows only once the event's last day has passed and it has a city:
  // a lookup before then finds nothing.
  const weatherDay = event.endDate ?? event.startDate;
  const canLookUpWeather = Boolean(weatherDay && event.city && weatherDay < new Date().toISOString().slice(0, 10));
  const text = (v: string) => (v.trim() ? v.trim() : null);
  // AI reads left today, for Deep search beside Check details and its line in the sources card's tooltip.
  const aiReadsLeft = lineupStatus?.quota ? Math.max(0, lineupStatus.quota.limit - lineupStatus.quota.used) : null;
  const sourcesButton =
    "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-control border border-line-strong px-2.5 text-xs text-text hover:bg-surface-2 hover:text-text disabled:opacity-50 sm:min-h-8";

  const seenSignature = useMemo(() => event.seen.map((s) => s.key).join(','), [event.seen]);
  const memberPortraits = useMemberPortraits(seenSignature);
  const editionPortraits = useEditionPortraits(event.editionId);
  const portraits = useMemo(
    () => mergePortraitMaps(memberPortraits, editionPortraits),
    [memberPortraits, editionPortraits],
  );
  const seenKeys = new Set(event.seen.map((s) => s.key));
  const lineupActs = (edition?.performances ?? []).filter((p) => p.status !== 'cancelled');
  // Stage and set time per act, from timed sources (Clashfinder). Days you
  // went narrow it when you gave them.
  const multiDay = Boolean(event.endDate && event.endDate !== event.startDate);
  // Set types on the shared lineup (docs/specs/special-set-types.md): authoritative for every act on the lineup
  // so Lineup and Who You Saw never drift.
  const sharedSets = new Map<string, string | undefined>();
  for (const p of lineupActs) {
    if (p.slotId && !sharedSets.has(`${p.artistKey}::${p.slotId}`)) sharedSets.set(`${p.artistKey}::${p.slotId}`, p.set);
    if (!sharedSets.has(p.artistKey)) sharedSets.set(p.artistKey, p.set);
  }
  const sharedGuests = editionGuests(edition);
  const writeSharedSet = async (act: { key: string; slotId?: string }, set: string | null): Promise<boolean> => {
    if (!event.editionId || !lineupActs.some((p) => p.artistKey === act.key)) return false;
    try {
      const r = await eventsApi.setActSet(event.id, { artistKey: act.key, ...(act.slotId ? { slotId: act.slotId } : {}), set });
      if (!r.personal && r.edition) {
        setEdition(r.edition);
      }
      // Keep the persisted seen act in sync with the lineup (or personal fallback) so Table/Stats/Badges match.
      const hasMatchingSeen = shownSeen.some((s) => s.key === act.key && (!act.slotId || s.slotId === act.slotId));
      if (hasMatchingSeen) {
        const nextSeen = toPatch(
          shownSeen.map((s) => {
            if (s.key !== act.key || (act.slotId && s.slotId !== act.slotId)) return s;
            const copy = { ...s };
            if (set) copy.set = set;
            else delete copy.set;
            return copy;
          }),
        );
        void save({ seen: nextSeen });
      }
      return true;
    } catch (err) {
      toast({ message: err instanceof Error ? err.message : 'The shared lineup could not be updated.' });
      return false;
    }
  };
  const sets = new Map<string, string>();
  const starts = new Map<string, string>(); // earliest start, to order a timed lineup
  for (const p of [
    ...(job?.candidate?.performers ?? []).map((c) => ({ key: c.key, sources: c.sources })),
    ...lineupActs.map((c) => ({ key: c.artistKey, sources: c.sources })),
  ]) {
    const all = actSets(p);
    const onDays = all.filter((s) => s.day && event.daysAttended.includes(s.day));
    const shown = onDays.length ? onDays : all;
    if (shown.length) sets.set(p.key, shown.map((s) => setLabel(s, multiDay)).join('; '));
    const first = shown.find((s) => s.start)?.start;
    if (first) starts.set(p.key, first);
  }
  const days = datesBetween(event.startDate, event.endDate);
  const details = event.details;

  // Fields where the confirmed suggestion differs from what's saved; "Look
  // again" never replaces a field on its own, so these are offered instead.
  const confirmed = details.status === 'matched' || details.status === 'resolved' ? details.candidates[0] : undefined;
  const offer = (field: EventField) => {
    const v = confirmed?.[field];
    // Sources write "Las Vegas, NV": the same as your city and state.
    const yours = field === 'city' ? cityWithRegion(event.city, event.region) : event[field];
    const same = field === 'country' ? sameCountry(v, yours) : v === yours;
    if (!confirmed || !v || same || (field === 'city' && v === event.city)) return undefined;
    const src = confirmed.sources.find((s) => s.fields.includes(field));
    return {
      value: field === 'endDate' ? whenLabel({ startDate: v }) ?? v : v,
      from: src ? FIELD_SOURCE_LABELS[src.sourceType] : 'a source',
      onUse: () => void run('pick', () => eventsApi.pick(event.id, confirmed.id, [field])),
    };
  };
  // The found values that differ from yours, one card each on Check details; Use saves it through the same pick.
  const checkOffers: Suggestion[] = [
    { field: 'endDate' as const, label: 'Last day' },
    { field: 'venue' as const, label: 'Venue' },
    { field: 'city' as const, label: 'City' },
    { field: 'region' as const, label: 'State' },
    { field: 'country' as const, label: 'Country' },
  ].flatMap(({ field, label }) => {
    const o = offer(field);
    if (!o) return [];
    const yours = field === 'city' ? cityWithRegion(event.city, event.region) : field === 'endDate' ? (event.endDate ?? event.startDate) : event[field];
    return [{ key: field, label, yours: yours ? String(yours) : 'Not set', value: o.value, from: o.from, onUse: o.onUse }];
  });
  const confirmations = dateConfirmations(event);
  const worked = eventScale({ ...event, kind: undefined }, edition ? lineupFacts(edition) : undefined);
  // Your choice wins, else the worked-out type. Concerts show a plainer lineup (docs/specs/who-i-saw-lineup.md).
  const isConcert = eventScale(event, edition ? lineupFacts(edition) : undefined).kind === 'concert';
  const addMode = isConcert && !lookupOpen && !isActive(job?.status);
  const offered = suggestions.filter((s) => !seenKeys.has(s.key));
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const toast = useToast();
  const roleName = (role?: Seen['role']) => (role === 'support' ? 'Supporting' : 'Artist');

  const state = attendanceOf(event, new Date().toISOString().slice(0, 10));
  // The Weekend row shows when the edition has several weekends, one is picked, or you add it from the Date row's "+".
  const showWeekend = Boolean(edition?.weekends && edition.weekends.length > 1) || (Boolean(event.series) && (event.weekend != null || weekendOpen));
  // The Date row's "+" sits where the edit icon would be and offers the date fields and, for a series, the weekend.
  const dateAdds = [
    { label: "Edit dates", onPick: () => setOpenRow("date") },
    ...(event.series
      ? [
          {
            label: "Edit weekends",
            onPick: () => {
              setWeekendOpen(true);
              window.requestAnimationFrame(() => document.getElementById("weekend-row")?.scrollIntoView({ block: "nearest" }));
            },
          },
        ]
      : []),
  ];
  const gapsLeft = thingsLeft(event, (e, g) => hasGap(e, g, undefined, edition ? lineupFacts(edition) : undefined));
  // Scrolls to the section a gap is filled in and highlights it for a moment.
  const [rightTab, setRightTab] = useState<'lineup' | 'seen' | 'genres'>('seen');
  const GAP_ROW: Partial<Record<Gap, string>> = {
    date: 'date',
    venue: 'venue',
    city: 'place',
    place: 'place',
    companions: 'companions',
    price: 'ticketPrice',
    format: 'format',
    review: 'notes',
  };
  const showGap = (gap: Gap) => {
    setGuide(gap);
    const row = GAP_ROW[gap];
    if (row) setOpenRow(row);
    // Open the Who you saw tab first, so its card is on screen to scroll to.
    if (GAP_SECTION[gap] === 'who-you-saw' && rightTab !== 'seen') {
      setRightTab('seen');
      window.requestAnimationFrame(() => revealGap(gap));
      return;
    }
    revealGap(gap);
  };
  const revealGap = (gap: Gap) => {
    const el = document.getElementById(GAP_SECTION[gap]);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    el.classList.add('ring-2', 'ring-accent/70', 'rounded-card');
    window.setTimeout(() => el.classList.remove('ring-2', 'ring-accent/70', 'rounded-card'), 1600);
    el.querySelector<HTMLElement>('input, select, textarea')?.focus({ preventScroll: true });
  };
  // The guided card asks the question for the gap the strip's Next went to, until that gap is filled.
  const [guide, setGuide] = useState<Gap | null>(null);
  // HeroBar (status pills + gap strip) collapses by default; opens via "Fill Gaps" or stays open after "Next with gaps".
  const [fillGapsOpen, setFillGapsOpen] = useState(false);
  const fx = useFx([event]);
  const current = guide && gapsLeft.includes(guide) ? guide : (gapsLeft[0] ?? null);
  const at = current ? gapsLeft.indexOf(current) : -1;
  const [notesOpen] = useState(() => sectionOpen('notes', true));
  // The stub tears on "Yes, I went" and then stays torn. Reduced motion skips straight to the torn stub.
  const [picking, setPicking] = useState<Offered[] | null>(null);
  const [tear, setTear] = useState<TearState>('idle');
  const [facts, setFacts] = useState<TicketFacts | null>(null);
  useEffect(() => {
    setTear('idle');
  }, [event.id]);
  useEffect(() => {
    if (tear !== 'tearing') return;
    const t = window.setTimeout(() => setTear('torn'), 600);
    return () => window.clearTimeout(t);
  }, [tear]);
  // The ticket email facts for this show (owner only). A failed read leaves them out.
  useEffect(() => {
    setFacts(null);
    if (isSampleMode()) return;
    let live = true;
    importsApi.facts(event.id).then(
      (f) => {
        if (live) setFacts(f);
      },
      () => {
        if (live) setFacts(null);
      },
    );
    return () => {
      live = false;
    };
  }, [event.id]);
  // "Yes, I went": counts the show, tears the stub unless reduced motion is on, and offers who you saw.
  const wentHere = () => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!still) burstConfetti();
    setTear(still ? 'torn' : 'tearing');
    void save({ attendance: null });
    const acts: Offered[] = [
      ...event.seen.map((s) => ({ key: s.key, name: s.name, from: s.from, role: s.role })),
      ...lineupActs.filter((p) => !seenKeys.has(p.artistKey)).map((p) => ({ key: p.artistKey, name: p.name, from: 'lineup' as const, role: p.billing })),
    ];
    if (acts.length || days.length > 1 || Boolean(job && job.status === "needs_review" && !edition)) setPicking(acts);
  };
  const fillGapsButton = (
    <button
      type="button"
      aria-expanded={fillGapsOpen}
      onClick={() => setFillGapsOpen((o) => !o)}
      className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-control border px-2.5 text-xs font-semibold transition-colors sm:min-h-9 ${
        fillGapsOpen
          ? 'border-accent-tint-line bg-accent-tint text-text'
          : 'border-line-strong bg-surface-1 text-text hover:border-accent-tint-line'
      }`}
    >
      <Sparkles className="h-3.5 w-3.5 text-second" aria-hidden="true" />
      <span>Fill Gaps</span>
      {gapsLeft.length > 0 && <CountBubble tone={fillGapsOpen ? 'solid' : 'soft'}>{gapsLeft.length}</CountBubble>}
    </button>
  );
  const ratingStars = <Stars value={event.rating ?? null} onChange={(rating) => void save({ rating })} size="md" />;

  // While the lineup review is open, Escape and an outside press do not close the panel behind it.
  return (
    <DetailShell
      title={eventTitle(event)}
      rows={rows}
      openId={event.id}
      closeDisabled={reviewing}
      headerLeft={fillGapsButton}
      status={<SaveStatus track={track} onRetry={retrySaves} hint={hint} />}
      headerRight={ratingStars}
      onNextWithGaps={() => setFillGapsOpen(true)}
      hero={
        <>
          <PosterHeader
            title={eventTitle(event)}
            dateLine={dateText(event)}
            placeLine={[event.venue, cityWithRegion(event.city, event.region)].filter(Boolean).join(' · ')}
            kind={event.kind ?? worked.kind}
            event={event}
            state={state}
            seen={event.seen}
            inferredBilling={inferredBilling}
            facts={facts}
            showNumber={state === 'went' ? showNumberFor(event.id, events, new Date().toISOString().slice(0, 10)) : null}
            tear={tear}
            onWhoSaw={() => showGap('seen')}
            photoUrl={headerPhoto}
            stubPhotoUrl={headerStubPhoto}
            festivalLogo={
              !isSampleMode() &&
              event.logoKey &&
              ((event.kind ?? worked.kind) === 'festival' ||
                event.editionFormat === 'festival' ||
                event.editionFormat === 'camping_festival')
                ? {
                    key: event.logoKey,
                    width: event.logoWidth ?? null,
                    height: event.logoHeight ?? null,
                    treatment: event.logoTreatment ?? 'full_color',
                    alt: `${event.seriesBrand || eventTitle(event)} logo`,
                  }
                : null
            }
          />
          <HeroBar
            state={state}
            confirmedBy={confirmations.length}
            lineupCount={edition ? edition.performances.filter((p) => p.status !== 'cancelled').length : 0}
            onShowSources={() => document.getElementById("event-sources")?.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" })}
            onWent={wentHere}
            onMissed={() => void save({ attendance: 'missed' })}
            gaps={gapsLeft}
            current={current}
            needsWeekend={needsWeekendPrompt(event, edition)}
            onPick={showGap}
            onNext={() => showGap(gapsLeft[(at + 1) % gapsLeft.length])}
            collapsed={!fillGapsOpen}
            mobileBar={
              <div className="flex flex-wrap items-center justify-between gap-2">
                {fillGapsButton}
                {ratingStars}
              </div>
            }
          />
        </>
      }
      onGo={(id) => void goTo(id)}
      onClose={() => void requestClose()}
    >
      <FlashContext.Provider value={flashing}>
        <EditionIdContext.Provider value={event.editionId}>
          <SourceHighlightContext.Provider value={setHighlightedSource}>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="grid min-w-0 gap-5 @[760px]:grid-cols-[1.15fr_1fr] @[760px]:items-start">
          <div className="min-w-0 space-y-5">
        <WentCard
          event={event}
          lineupActs={lineupActs}
          days={days}
          canReview={Boolean(job && job.status === "needs_review" && !edition)}
          onSave={(patch) => void save(patch)}
          onReview={() => setReviewing(true)}
          offered={picking}
          setOffered={setPicking}
        />

        {/* The edition */}
        <section id="when-where" ref={whenWhereRef} className={card}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-0.5">
              <h3 className={cardTitle}>The edition</h3>
              <SectionHelp label="The edition">
                Tap a row to change it. The magnifying glass, or Check details at the bottom, looks for this date and place in other sources.
              </SectionHelp>
            </div>
            {/* Runs the same plain Check details as the button in "Where every detail came from", whose card shows
                what it finds. It never starts Deep search. */}
            <IconButton
              icon={Search}
              label={busy === "research" ? "Checking details…" : "Check details"}
              busy={busy === "research"}
              disabled={busy === "research" || busy === "research-gemini"}
              onClick={() => void handleTopCheckDetails()}
              className="disabled:cursor-default disabled:opacity-60"
            />
          </div>
          <EditionCheckStrip
            busy={busy === "research"}
            pickBusy={busy === "pick"}
            status={details.status}
            candidates={details.candidates}
            error={checkError}
            justChecked={justChecked}
            canDeepSearch={Boolean(lineupStatus?.gemini && aiReadsLeft !== 0)}
            eventFormat={event.format ?? null}
            existingSeenKeys={(event.seen ?? []).map((s) => s.key)}
            onPick={(id, bundle) => void run("pick", () => eventsApi.pick(event.id, id, undefined, undefined, bundle))}
            onJumpToSources={jumpToSources}
          />
          {needsWeekendPrompt(event, edition) && !weekendPromptDismissed && edition?.weekends && (
            <div className="space-y-2 rounded-card border border-accent-tint-line bg-accent-tint p-2.5">
              <p className="text-sm font-medium text-text">Which weekend did you go?</p>
              <div className="flex flex-wrap items-center gap-2">
                {edition.weekends.map((w) => (
                  <button
                    key={w.weekend}
                    type="button"
                    onClick={() => void save({ weekend: w.weekend })}
                    className="min-h-11 rounded-control border border-accent-tint-line bg-accent-tint px-3 text-sm text-text hover:bg-accent-tint sm:min-h-9"
                  >
                    {weekendLabel(w)}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setWeekendPromptDismissed(true);
                    setOpenRow("date");
                  }}
                  className="min-h-11 px-2 text-xs text-text-muted hover:text-text hover:underline sm:min-h-9"
                >
                  Other dates
                </button>
              </div>
            </div>
          )}

          {event.editionId && event.overrides && Object.keys(event.overrides).length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-line bg-surface-2 px-3 py-2">
              <p className="text-xs text-text-muted">
                {Object.keys(event.overrides).length === 1
                  ? '1 field overridden by you.'
                  : `${Object.keys(event.overrides).length} fields overridden by you.`}
              </p>
              <button
                type="button"
                disabled={busy === "reset-canon"}
                onClick={() => void run("reset-canon", () => eventsApi.resetCanon(event.id)).then(() => toast({ message: "Reset to canonical details." }))}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-control border border-line-strong bg-surface-1 px-2.5 text-xs font-medium text-text hover:text-accent disabled:cursor-default disabled:opacity-60"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                {busy === "reset-canon" ? "Resetting…" : "Reset to canon"}
              </button>
            </div>
          )}

          <ReadList>
            <ReadRow
              icon={Type}
              label="Event"
              value={event.name}
              emptyText="Not set"
              flash={flashing.includes("name")}
              open={openRow === "name"}
              onOpenChange={(o) => setOpenRow(o ? "name" : null)}
              editor={() => <Field label="Event" field="name" value={event.name} onSave={(v) => save({ name: v })} />}
              {...infoFor({
                notes: [
                  event.overrides && "name" in event.overrides ? "Overridden by you." : null,
                  event.input && event.input !== event.name ? `You typed: “${event.input}”` : null,
                ],
              })}
            />

            <ReadRow
              icon={Layers}
              label="Series"
              value={event.series}
              emptyText="Not set"
              flash={flashing.includes("series")}
              open={openRow === "series"}
              onOpenChange={(o) => setOpenRow(o ? "series" : null)}
              editor={() => (
                <Field
                  label="Series"
                  field="series"
                  value={event.series}
                  placeholder="Festival or tour it's one year of, e.g. EDC Las Vegas"
                  suggestions={seriesOffers(event, others, sharedSeriesName(edition))}
                  saveOnLeave
                  onSave={(v) => save({ series: text(v), ...(text(v) ? {} : { weekend: null }) })}
                />
              )}
              {...infoFor({
                notes: [
                  event.overrides && "series" in event.overrides ? "Overridden by you." : null,
                  event.series || eventTitle(event) !== event.name ? (
                    <>
                      Shows as “<EventTitle event={event} />”
                      {(() => {
                        const n = seriesList(events).find((g) => g.name === event.series)?.events.length ?? 1;
                        return n > 1 ? `. ${n} editions in your log.` : ".";
                      })()}
                    </>
                  ) : null,
                ],
              })}
            />

            {/* Most festivals have one weekend, so this row shows only when the edition has several weekends, one is
                picked, or you open it from the Date row's "+". */}
            {showWeekend && (
              <ReadRow id="weekend-row" icon={CalendarRange} label="Weekend" alwaysOpen>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Segmented
                    label="Weekend"
                    compact
                    value={event.weekend != null ? String(event.weekend) : ""}
                    onChange={(n) => void save({ weekend: Number(n) })}
                    options={(edition?.weekends && edition.weekends.length > 1
                      ? edition.weekends.map((w) => ({ n: w.weekend, label: weekendLabel(w, "WK") }))
                      : [1, 2].map((n) => ({ n, label: `WK${n}` }))
                    ).map(({ n, label }) => ({ value: String(n), label }))}
                  />
                  {event.weekend != null && (
                    <button type="button" onClick={() => void save({ weekend: null })} className="min-h-11 px-2 text-xs text-text-muted hover:text-text sm:min-h-8">
                      Clear
                    </button>
                  )}
                </div>
              </ReadRow>
            )}

            <ReadRow
              icon={Calendar}
              label="Date"
              mono
              alwaysOpen={days.length > 0}
              value={event.startDate ? undefined : inferred.startDate ? <InferredValue parts={[{ text: inferredText(inferred.startDate, "date"), inferred: true }]} /> : undefined}
              emptyText="Not known yet"
              {...infoFor({
                source: event.sources.startDate ?? event.sources.endDate,
                inferred: [
                  !event.startDate && inferred.startDate && { inferred: inferred.startDate, field: "Date" },
                  !event.endDate && inferred.endDate && { inferred: inferred.endDate, field: "Last day" },
                ],
                onAct: verifyInferred,
                notes: [days.length > 0 && (state === "went" || state === "missed") ? "Untick a day you missed. Unticking the only day marks the event as one you didn't go to." : null],
              })}
              flash={flashing.includes("startDate") || flashing.includes("endDate")}
              open={openRow === "date"}
              onOpenChange={(o) => setOpenRow(o ? "date" : null)}
              action={<DateAddMenu options={dateAdds} />}
              editor={() => (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Field
                    label="Date"
                    field="startDate"
                    type="date"
                    value={event.startDate}
                    source={event.sources.startDate}
                    onInferredAct={verifyInferred}
                    inferred={inferred.startDate}
                    onSave={(v) => save({ startDate: text(v) })}
                  />
                  {event.startDate && (
                    <Field
                      label="Last day, if more than one"
                      field="endDate"
                      type="date"
                      value={event.endDate ?? event.startDate}
                      min={event.startDate}
                      source={event.endDate ? event.sources.endDate : undefined}
                      onInferredAct={verifyInferred}
                      inferred={inferred.endDate}
                      onSave={(v) => save({ endDate: v && v !== event.startDate ? v : null })}
                    />
                  )}
                </div>
              )}
            >
              <DayChecks
                days={days}
                attended={event.daysAttended}
                checkable={state === "went" || state === "missed"}
                missed={state === "missed"}
                onChange={(daysAttended) => save({ daysAttended })}
                onWent={(daysAttended) => save({ attendance: null, daysAttended })}
                onNoneLeft={() => setConfirmingMissed(true)}
                onOpenDate={() => setOpenRow("date")}
              />
            </ReadRow>

            {!event.startDate && (
              <ReadRow
                icon={Calendar}
                label="Year"
                mono
                value={event.year ? String(event.year) : undefined}
                emptyText="Not known yet"
                flash={flashing.includes("year")}
                open={openRow === "year"}
                onOpenChange={(o) => setOpenRow(o ? "year" : null)}
                editor={() => <Field label="Year, if that's all you know" field="year" type="number" value={event.year} placeholder="2024" onSave={(v) => save({ year: v ? Number(v) : null })} />}
              />
            )}

            <ReadRow
              icon={MapPin}
              label="Venue"
              value={event.venue || (inferred.venue ? <InferredValue parts={[{ text: inferredText(inferred.venue, "text"), inferred: true }]} /> : undefined)}
              {...infoFor({ source: event.sources.venue, inferred: [!event.venue && inferred.venue && { inferred: inferred.venue, field: "Venue" }], onAct: verifyInferred })}
              emptyText="Not known yet"
              flash={flashing.includes("venue")}
              open={openRow === "venue"}
              onOpenChange={(o) => setOpenRow(o ? "venue" : null)}
              editor={() => (
                <Field
                  label="Venue"
                  field="venue"
                  value={event.venue}
                  source={event.sources.venue}
                  onInferredAct={verifyInferred}
                  inferred={inferred.venue}
                  suggestions={venueNames}
                  onSave={async (v) => {
                    const venue = text(v);
                    setVenueChoices([]);
                    let patch: Partial<Record<"city" | "region" | "country", string>> = {};
                    const own = venue ? placeForVenue(others, venue) : undefined;
                    if (own) patch = emptyPlaceFields(event, own);
                    else if (venue && (!event.city || !event.region || !event.country) && !isSampleMode()) {
                      try {
                        const found = await canonicalApi.venueLocation(venue);
                        if (found.kind === "one") patch = emptyPlaceFields(event, found.location);
                        else if (found.kind === "several") setVenueChoices(found.choices.filter((c) => Object.keys(emptyPlaceFields(event, c)).length));
                      } catch {
                        // No lookup: the venue is saved alone, as before.
                      }
                    }
                    return save({ venue, ...patch });
                  }}
                />
              )}
              below={
                venueChoices.length > 0 ? (
                  <div className="space-y-1">
                    {venueChoices.map((c) => (
                      <button
                        key={[c.city, c.region, c.country].join("|")}
                        type="button"
                        onClick={() => {
                          setVenueChoices([]);
                          void save(emptyPlaceFields(event, c));
                        }}
                        className="block text-left text-xs text-accent hover:underline"
                      >
                        Use “{[c.city, c.region, c.country].filter(Boolean).join(", ")}” from venue records
                      </button>
                    ))}
                  </div>
                ) : undefined
              }
            />

            <ReadRow
              icon={Globe}
              label="Place"
              value={(() => {
                const parts = (["city", "region", "country"] as const).flatMap((f) =>
                  event[f] ? [{ text: event[f]!, inferred: false }] : inferred[f] ? [{ text: inferredText(inferred[f]!, "text"), inferred: true }] : [],
                );
                return parts.length ? <InferredValue parts={parts} /> : undefined;
              })()}
              {...infoFor({
                source: event.sources.city ?? event.sources.region ?? event.sources.country,
                inferred: ([["city", "City"], ["region", "State"], ["country", "Country"]] as const).map(([f, field]) => !event[f] && inferred[f] && { inferred: inferred[f]!, field }),
                onAct: verifyInferred,
              })}
              emptyText="Not known yet"
              flash={flashing.includes("city") || flashing.includes("region") || flashing.includes("country")}
              open={openRow === "place"}
              onOpenChange={(o) => setOpenRow(o ? "place" : null)}
              editor={() => (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <Field
                    label="City"
                    field="city"
                    value={event.city}
                    placeholder="City"
                    source={event.sources.city}
                    onInferredAct={verifyInferred}
                    inferred={inferred.city}
                    suggestions={citySuggestions}
                    onType={setCityQuery}
                    onSave={(v) => saveCity(v)}
                  />
                  <Field
                    label="State"
                    field="region"
                    value={event.region}
                    placeholder="NV, or the region"
                    source={event.sources.region}
                    onInferredAct={verifyInferred}
                    inferred={inferred.region}
                    offer={
                      mapOffer
                        ? { value: mapOffer.value, from: mapOffer.from, onUse: () => void save(mapOffer.patch) }
                        : undefined
                    }
                    onSave={(v) => save({ region: text(v) })}
                  />
                  <Field
                    label="Country"
                    field="country"
                    value={event.country}
                    source={event.sources.country}
                    onInferredAct={verifyInferred}
                    inferred={inferred.country}
                    onSave={(v) => save({ country: text(v) })}
                  />
                </div>
              )}
              below={
                mapOffer ? (
                  <div className="space-y-1">
                    {mapOffer && (
                      <button
                        type="button"
                        onClick={() => void save(mapOffer.patch)}
                        className="block w-full truncate text-left text-[11px] text-accent hover:underline"
                      >
                        Use “{mapOffer.value}” from {mapOffer.from}
                      </button>
                    )}
                  </div>
                ) : undefined
              }
            />

            <ReadRow
              icon={ListFilter}
              label="Type"
              alwaysOpen
              {...infoFor({
                notes: [
                  !event.kind && worked.kind
                    ? worked.by === "series"
                      ? `${worked.kind === "festival" ? "From the festival series" : "From the tour series"}. Pick one to change it.`
                      : "Worked out from the lineup. Pick one to change it."
                    : null,
                ],
              })}
            >
              {/* One control in two halves: you pick Festival or Concert. Until you pick, the worked-out type is lit. */}
              <Segmented
                label="Type"
                value={(event.kind ?? worked.kind ?? "") as "festival" | "concert"}
                options={(["festival", "concert"] as const).map((k) => ({ value: k, label: KIND_LABELS[k] }))}
                onChange={(k) => void save({ kind: k })}
                compact
                className="flex-nowrap!"
              />
            </ReadRow>

            <ReadRow
              icon={CloudSun}
              label="Weather"
              value={
                event.weather
                  ? event.weather.days
                      .map((d) => `${event.weather!.days.length > 1 ? (whenLabel({ startDate: d.date }) ?? d.date) + ": " : ""}${weatherLine(d) || "No reading"}`)
                      .join(" · ")
                  : undefined
              }
              emptyText="Not known yet"
              {...(event.weather
                ? {
                    info: (
                      <a href={event.weather.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-text hover:text-accent hover:underline">
                        <CloudSun className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> Via Open-Meteo <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                      </a>
                    ),
                    infoLabel: "Where this came from",
                  }
                : {})}
              action={
                canLookUpWeather ? (
                  <IconButton
                    icon={Search}
                    label={busy === "weather" ? "Looking up the weather…" : "Look up the weather"}
                    busy={busy === "weather"}
                    disabled={busy === "weather"}
                    onClick={lookUpWeather}
                    className="disabled:cursor-default disabled:opacity-60"
                  />
                ) : undefined
              }
              below={weatherNote ? <p className="text-xs text-text-muted">{weatherNote}</p> : undefined}
            />
          </ReadList>

          {details.status === "none" && <p className="text-xs text-text-muted">No listing found. It's saved as you typed it.</p>}
          {details.status === "needs_date" && <p className="text-xs text-warn">Add when it was (a year is enough), then look again.</p>}
          {details.status === "off" && <p className="text-xs text-text-muted">No event source is set up, so details are as you typed them.</p>}
        </section>

        {/* Your details */}
        <details
          id="your-notes"
          open={notesOpen}
          onToggle={(e) => rememberSection("notes", e.currentTarget.open)}
          className={`group ${card}`}
        >
          <summary className={`${cardTitle} flex cursor-pointer list-none items-center justify-between gap-2`}>
            <span className="flex-1">Your night</span>
            <ChevronDown className="h-4 w-4 text-text-muted transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>

          <ReadList>
            <ReadRow
              icon={Users}
              label="Went with"
              value={event.peopleLocked ? "🔒 Vault locked" : event.companions.length ? event.companions.join(", ") : undefined}
              emptyText="Add who you went with"
              disabled={Boolean(event.peopleLocked)}
              flash={flashing.includes("companions")}
              open={openRow === "companions"}
              onOpenChange={(o) => setOpenRow(o ? "companions" : null)}
              editor={() => (
                <ChipInput
                  items={event.companions}
                  placeholder="Add a name"
                  past={pastCompanions}
                  label="Add who you went with"
                  onChange={(companions) => save({ companions })}
                />
              )}
            />

            <ReadRow
              icon={Tag}
              label="Format"
              value={
                formatShown || setting ? (
                  <span
                    className={`inline-flex items-center gap-1${formatGuessed ? ' italic text-text-muted' : ''}`}
                    title={formatGuessed ? `Inferred: ${event.editionFormatReason?.reason}` : undefined}
                  >
                    {formatGuessed && <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />}
                    <span>{[formatShown, setting ? SETTING_LABELS[setting] : ''].filter(Boolean).join(' · ')}</span>
                    {formatGuessed && <span className="sr-only"> (Inferred)</span>}
                  </span>
                ) : undefined
              }
              emptyText={event.editionId ? "Add format" : "Link this event to set a Format"}
              flash={flashing.includes("format")}
              open={openRow === "format"}
              onOpenChange={(o) => setOpenRow(o ? "format" : null)}
              editor={() =>
                event.editionId ? (
                  <div className="space-y-1.5">
                    <FormatPicker
                      format={event.editionFormat}
                      houseRules={event.editionHouseRules ?? []}
                      busy={formatBusy}
                      onFormat={(format) => void saveFormat({ format })}
                      onHouseRules={(houseRules) => void saveFormat({ houseRules })}
                    />
                    {event.editionFormatReason && (
                      <p className="text-xs text-text-muted">{formatGuessed ? 'Inferred: ' : 'Why: '}{event.editionFormatReason.reason}{formatGuessed && event.editionFormatReason.inputs?.length ? ` (from ${event.editionFormatReason.inputs.join('; ')})` : ''}{event.editionFormatReason.quote ? ` ("${event.editionFormatReason.quote}")` : ""}</p>
                    )}
                    {formatsOf(event.format).length > 0 && (
                      <p className="text-xs text-text-muted">Your old note: {formatsOf(event.format).join(", ")}</p>
                    )}
                    {formatNote && <p className="text-xs text-text-muted" role="status">{formatNote}</p>}
                  </div>
                ) : (
                  <p className="text-sm text-text-muted">Format is shared on the event's edition. Link this event to an edition first.</p>
                )
              }
            />

            <ReadRow
              icon={Ticket}
              label="Ticket price"
              mono
              value={
                event.ticketPrice == null
                  ? undefined
                  : event.ticketCurrency
                    ? [priceLabel(event.ticketPrice, event.ticketCurrency), usdHint(event.ticketPrice, event.ticketCurrency, fx)].filter(Boolean).join(' ')
                    : String(event.ticketPrice)
              }
              emptyText="Add ticket price"
              {...infoFor({ source: event.sources.ticketPrice })}
              flash={flashing.includes("ticketPrice")}
              open={openRow === "ticketPrice"}
              onOpenChange={(o) => setOpenRow(o ? "ticketPrice" : null)}
              editor={() => (
                <Field
                  label={event.ticketCurrency ? `Ticket price (${event.ticketCurrency})` : "Ticket price"}
                  field="ticketPrice"
                  type="number"
                  value={event.ticketPrice}
                  source={event.sources.ticketPrice}
                  onSave={(v) => save({ ticketPrice: v ? Number(v) : null })}
                  className="w-36"
                />
              )}
            />

            <NotesReadRow
              stored={event.notes}
              flash={flashing.includes("notes")}
              open={openRow === "notes"}
              onOpenChange={(o) => setOpenRow(o ? "notes" : null)}
              onSave={(v) => save({ notes: v })}
            />
          </ReadList>

          {(() => {
            const tourBadge = badges.find((b) => b.id === 'tour_multi_stop' && b.count && b.total);
            if (!tourBadge && badges.length === 0) return null;
            const seriesFilterUrl = tourBadge?.series
              ? `${window.location.pathname}?view=table&series=${encodeURIComponent(tourBadge.series)}`
              : null;
            return (
              <div className="space-y-2 pt-1">
                {tourBadge && (
                  <p className="text-xs text-text-muted">
                    {seriesFilterUrl ? (
                      <a
                        href={seriesFilterUrl}
                        className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                      >
                        {`Stop ${tourBadge.count} of ${tourBadge.total}${tourBadge.series ? ` on ${tourBadge.series}` : ''}`}
                      </a>
                    ) : (
                      <span>{`Stop ${tourBadge.count} of ${tourBadge.total}`}</span>
                    )}
                  </p>
                )}
                {badges.length > 0 && <BadgeRow badges={badges} />}
              </div>
            );
          })()}

          {(() => {
            const links = onManage ? manageLinks(event) : [];
            if (canManageEdition && event.editionId) {
              return (
                <div className="border-t border-line pt-3">
                  <a
                    href={editionUrl(event.editionId)}
                    onClick={(e) => {
                      if (isModifiedClick(e)) return;
                      e.preventDefault();
                      const url = editionUrl(event.editionId!);
                      window.history.pushState({ fromManageList: false }, "", url);
                      rememberManageSearch(new URL(url, window.location.origin).search);
                      window.dispatchEvent(new PopStateEvent("popstate"));
                    }}
                    className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-accent hover:underline"
                  >
                    <FolderCog className="h-3.5 w-3.5" aria-hidden="true" />
                    Edit on every event in Manage
                  </a>
                </div>
              );
            }
            if (onManage && links.length > 0) {
              return (
                <div className="border-t border-line pt-3">
                  <button
                    type="button"
                    onClick={() => onManage(links[0].target)}
                    className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-accent hover:underline"
                  >
                    <FolderCog className="h-3.5 w-3.5" aria-hidden="true" />
                    Edit on every event in Manage
                  </button>
                </div>
              );
            }
            return null;
          })()}
        </details>

          </div>
          <div className="min-w-0">
          {/* Lineup, Who you saw and Genres share the column as folder tabs joined to their card. */}
          <Tabs
            label="Lineup, who you saw and genres"
            value={rightTab}
            onChange={setRightTab}
            panel="surface-1"
            items={[
              { value: 'lineup', label: 'Lineup', icon: ListMusic, ...(edition ? { count: lineupActs.length } : {}) },
              { value: 'seen', label: 'You saw', icon: Users, count: event.seen.length },
              { value: 'genres', label: 'Genres', icon: Tag },
            ]}
          />
        {/* Who you saw */}
        <section id="who-you-saw" hidden={rightTab !== 'seen'} className={tabbedCard}>
          <div className="flex items-center justify-between gap-2">
            <h3 className={cardTitle}>
              Who you saw{shownSeen.length > 0 && <span className="font-normal text-text-muted"> · {shownSeen.length}</span>}
            </h3>
            <SectionHelp label="Who you saw">
              Each act is a row. Tap the row to set its billing, set type and B2B partners. Tap the heart to mark a favorite set. Acts you add here count as seen.
            </SectionHelp>
          </div>
          <SeenActs seen={shownSeen} sets={sets} sharedSets={sharedSets} sharedGuests={sharedGuests} onSharedSet={edition ? (a, v) => void writeSharedSet(a, v) : undefined} past={pastArtists} pastSets={pastSetsList} inferredBilling={inferredBilling} portraits={portraits} onChange={(seen) => save({ seen })} />
          <SeenGenres event={event} />
          {offered.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-text-muted">From the event name:</span>
              {offered.map((s) => (
                <button
                  key={s.key}
                  onClick={() =>
                    save({ seen: [...toPatch(shownSeen), { name: s.name, from: 'you', role: s.role, roleFrom: s.role ? 'you' : undefined }] })
                  }
                  title={
                    s.sourceType === 'user'
                      ? 'You saw them at another event'
                      : s.sourceType === 'musicbrainz'
                        ? 'An artist of this name on MusicBrainz'
                        : `Listed by ${SOURCE_LABELS[s.sourceType]}`
                  }
                  className="inline-flex items-center gap-1 rounded-full bg-neutral-soft px-2.5 py-1 text-text hover:bg-accent-tint"
                >
                  <Plus className="h-3 w-3 text-accent" /> {s.name} as {roleName(s.role)}?
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Stage 2: the lineup */}
        <section id="lineup" hidden={rightTab !== 'lineup'} className={tabbedCard}>
          <div className="flex items-center justify-between gap-2">
            <h3 className={`${cardTitle} flex items-baseline gap-1.5`}>
              Full lineup
              {edition && <span className="font-normal text-text-muted">· {lineupActs.length}</span>}
            </h3>
            {edition && (job || lineupActs.length > 0) && !isActive(job?.status) && (
              <Button variant="secondary" onClick={() => setReviewing(true)}>
                View lineup details
              </Button>
            )}
          </div>
          {addMode && (
            <ConcertAdd
              past={pastArtists}
              offered={offered}
              onAdd={(name, role) =>
                shownSeen.some((s) => s.name.trim().toLowerCase() === name.trim().toLowerCase())
                  ? undefined
                  : save({ seen: [...toPatch(shownSeen), { name, from: 'you', role, roleFrom: role ? 'you' : undefined }] })
              }
              onLookup={() => setLookupOpen(true)}
            />
          )}
          {!addMode && !job && !edition && (
            <div className="space-y-2">
              <p className="text-xs text-text-muted">
                Find the lineup looks for who played in Clashfinder, the promoter's page and ticketing listings. It cites every act and never guesses. The link is optional.
              </p>
              <input className={input} value={lineupUrl} onChange={(e) => setLineupUrl(e.target.value)} placeholder="Lineup page, if you know one (optional)" />
            </div>
          )}
          {/* A replacement lookup on a confirmed edition shows its progress too, so it never looks like nothing happened. */}
          {job && (!edition || isActive(job.status) || pendingReplacement(job, edition)) && (
            <LineupProgress
              job={job}
              busy={busy === 'retry'}
              onRetry={() =>
                void run('retry', async () => {
                  await lineupApi.retry(job.id);
                  setTimeout(() => void load(), 500);
                })
              }
              onReview={() => setReviewing(true)}
            />
          )}
          {lineupActs.length > 0 && (
            <LineupTable
              key={event.id}
              lineupActs={lineupActs}
              seen={shownSeen}
              sets={sets}
              starts={starts}
              daysAttended={event.daysAttended}
              inferredBilling={inferredBilling}
              portraits={portraits}
              onSeenChange={(seen) => save({ seen })}
              concert={isConcert}
            />
          )}

          {/* Once a lineup is confirmed, lookup / version / paste / archive controls live inside Edit mode of the Lineup Details modal. */}
          {!edition && !addMode && (!job || job.status === 'no_data' || job.status === 'failed') && !isActive(job?.status) && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-end gap-2">
                <Button
                  className="ml-auto"
                  onClick={() => run('lineup', async () => (await eventsApi.findLineup(event.id, lineupUrl || undefined)).event)}
                  disabled={busy === 'lineup' || !(event.year || event.startDate)}
                >
                  {busy === 'lineup' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                  {job ? 'Look up the lineup again' : 'Find the lineup'}
                </Button>
              </div>
              {!(event.year || event.startDate) && <p className="text-xs text-warn">Add when it was first, then find the lineup.</p>}
            </div>
          )}

          {!edition && !addMode && (event.year || event.startDate) && (
            <div className="mt-2">
              <VersionPicker
                load={async () => eventsApi.lineupVersions(event.id)}
                confirmedActs={undefined}
                busy={busy === 'lineup'}
                onPick={(v, replace) => void run('lineup', async () => (await eventsApi.findLineup(event.id, v.url, replace)).event)}
              />
            </div>
          )}

          {!edition && !addMode && isOwner && event.startDate && !isActive(job?.status) && (
            <div className="mt-2">
              <PasteSetTimes
                startDate={event.startDate}
                endDate={event.endDate}
                busy={busy === 'lineup'}
                onSubmit={(url, text) => void run('lineup', async () => (await eventsApi.pasteSetTimes(event.id, url, text)).event)}
              />
            </div>
          )}

          {event.editionId && event.details.autoLinked?.editionId === event.editionId && (
            <p className="text-[11px] text-text-muted">
              Linked automatically: same date, name and venue as this shared edition. What you typed still shows.{' '}
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void run('unlink', () => eventsApi.unlink(event.id))}
                className="text-accent hover:underline disabled:opacity-50"
              >
                {busy === 'unlink' ? 'Unlinking…' : 'Unlink'}
              </button>
            </p>
          )}
          {event.editionId && edition?.seriesKind === 'tour' && (
            <ChangeNightDate eventId={event.id} night={`${edition.name}${edition.startDate ? ` · ${edition.startDate}` : ''}`} onChanged={onChange} />
          )}
          {!edition && event.editionId && canManageEdition && (
            <p className="text-[11px] text-text-muted">
              <a
                href={editionUrl(event.editionId)}
                onClick={(e) => {
                  if (isModifiedClick(e)) return;
                  e.preventDefault();
                  const url = editionUrl(event.editionId!);
                  window.history.pushState({ fromManageList: false }, '', url);
                  rememberManageSearch(new URL(url, window.location.origin).search);
                  window.dispatchEvent(new PopStateEvent('popstate'));
                }}
                className="text-accent hover:underline"
              >
                View in Global Archive
              </a>
            </p>
          )}
        </section>

        {/* Genres: the bill's genre mix and how it fits your history (Lineup DNA and Event Match). */}
        <section id="genres" hidden={rightTab !== 'genres'} className={tabbedCard}>
          <h3 className={cardTitle}>Genres</h3>
          {rightTab === 'genres' &&
            (lineupActs.length > 0 ? (
              <LineupDna eventId={event.id} refreshKey={`${edition?.id ?? ''}:${lineupActs.length}`} events={events} />
            ) : (
              <p className="text-sm text-text-muted">The genre mix shows once this event has a lineup.</p>
            ))}
          {onOpenHistory && (
            <p className="text-xs text-text-muted">
              <button type="button" onClick={() => onOpenHistory(event.id)} className="text-accent hover:underline">
                See changes to this event
              </button>
            </p>
          )}
        </section>

          </div>
        </div>

        {/* Where every detail came from, with Check details and Deep search, always last: below Who you saw on every width. */}
        <EventSources
          event={event}
          confirmations={confirmations}
          lineupActs={lineupActs}
          editionId={event.editionId}
          highlightedKey={highlightedSource}
          help={
            <>
              <p>Every detail that came from somewhere other than you is listed here, with what it gave and a quote from it. What you typed is kept as you typed it.</p>
              <p>Check details searches Ticketmaster, setlist.fm, Clashfinder (when set up) and the web for this date and place. It offers what it finds; nothing you typed changes.</p>
              {lineupStatus?.gemini && (
                <p>
                  Deep search, after a check, has AI read the pages the check found for details it missed.
                  {aiReadsLeft !== null && lineupStatus.quota ? ` It uses up to 3 of the ${aiReadsLeft} AI reads left today (of ${lineupStatus.quota.limit}).` : ""}
                </p>
              )}
            </>
          }
          action={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void run("research", () => eventsApi.research(event.id))}
                disabled={busy === "research" || busy === "research-gemini"}
                className={sourcesButton}
              >
                {busy === "research" ? <Equalizer size="sm" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                Check details
              </button>
              {lineupStatus?.gemini && details.checkedAt && (
                <button
                  type="button"
                  onClick={() => void run("research-gemini", () => eventsApi.research(event.id, true))}
                  disabled={busy === "research" || busy === "research-gemini" || aiReadsLeft === 0}
                  className={sourcesButton}
                >
                  {busy === "research-gemini" ? <Equalizer size="sm" /> : <Search className="h-3.5 w-3.5" aria-hidden="true" />}
                  Deep search with AI
                </button>
              )}
            </div>
          }
        >
          <CheckDetails
            inline
            busy={busy === "research"}
            geminiBusy={busy === "research-gemini"}
            checkedAt={details.checkedAt}
            status={details.status}
            candidates={details.candidates}
            notes={details.notes}
            lineupStatus={lineupStatus}
            suggestions={checkOffers}
            onCheck={() => void run("research", () => eventsApi.research(event.id))}
            onGemini={() => void run("research-gemini", () => eventsApi.research(event.id, true))}
            onPick={(id, bundle) => void run("pick", () => eventsApi.pick(event.id, id, undefined, undefined, bundle))}
            onNone={() => void run("pick", () => eventsApi.pick(event.id))}
            onDismissCanon={() => void run("dismiss-canon", () => eventsApi.dismissCanon(event.id))}
            dismissBusy={busy === "dismiss-canon"}
            pickBusy={busy === "pick"}
            error={checkError}
            nearMatches={details.nearMatches}
            yours={{ startDate: event.startDate, venue: event.venue, city: event.city }}
            eventId={event.id}
            eventFormat={event.format ?? null}
            existingSeenKeys={(event.seen ?? []).map((s) => s.key)}
            eventName={event.name}
            eventYear={event.year}
            eventCity={event.city}
            onSearchAs={(q, useGemini) =>
              void run(useGemini ? "research-gemini" : "research", () =>
                eventsApi.research(event.id, Boolean(useGemini), q),
              )
            }
            onPasteText={async (text) => {
              await run("paste-details", () => eventsApi.pasteDetails(event.id, text));
            }}
            pasteBusy={busy === "paste-details"}
            onKeepMine={() => void run("pick", () => eventsApi.keepMine(event.id))}
          />
        </EventSources>

        <div className="flex items-center justify-between border-t border-line pt-4">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setConfirmingDelete(true)}
              className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-bad"
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete event
            </button>
          </div>
        </div>
          </SourceHighlightContext.Provider>
        </EditionIdContext.Provider>
      </FlashContext.Provider>

      {confirmingMissed && (
        <Confirm
          title="Did you not go to this event?"
          message={`"${eventTitle(event)}" will be marked as one you didn't go to. It leaves your counts and history, and you can still find it in the Table.`}
          confirmLabel="I didn't go"
          onCancel={() => setConfirmingMissed(false)}
          onConfirm={() => {
            setConfirmingMissed(false);
            void save({ attendance: "missed", daysAttended: [] });
          }}
        />
      )}
      {confirmingDelete && (
        <Confirm
          title="Delete event"
          message={`"${eventTitle(event)}" moves to Recently deleted in the Log, where you can restore it for 90 days.`}
          confirmLabel="Delete event"
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setConfirmingDelete(false);
            void run('delete', async () => {
              await eventsApi.remove(event.id);
              toast({ message: `Deleted ${eventTitle(event)}` });
              onDeleted();
            });
          }}
        />
      )}
      {reviewing && (job || edition) && (
        <LineupReview
          job={job ?? reviewSubjectFromEdition(edition!)}
          event={event}
          edition={edition}
          portraits={portraits}
          sets={sets}
          canEdit={Boolean(job)}
          onSeenChange={(seen) => void save({ seen })}
          lineupTools={
            edition ? (
              <div className="space-y-2 rounded-control border border-line bg-surface-1 p-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                  <span className="font-medium text-text-muted">Lineup sources &amp; tools</span>
                  {!isActive(job?.status) && (
                    <button
                      type="button"
                      disabled={busy === 'lineup' || !(event.year || event.startDate)}
                      onClick={() => {
                        setReviewing(false);
                        void run('lineup', async () => (await eventsApi.findLineup(event.id, lineupUrl || undefined)).event);
                      }}
                      className="inline-flex min-h-9 items-center gap-1.5 text-text hover:text-accent disabled:opacity-50"
                    >
                      {busy === 'lineup' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                      Look up the lineup again
                    </button>
                  )}
                  {canManageEdition && event.editionId && (
                    <a
                      href={editionUrl(event.editionId)}
                      onClick={(e) => {
                        if (isModifiedClick(e)) return;
                        e.preventDefault();
                        setReviewing(false);
                        const url = editionUrl(event.editionId!);
                        window.history.pushState({ fromManageList: false }, '', url);
                        rememberManageSearch(new URL(url, window.location.origin).search);
                        window.dispatchEvent(new PopStateEvent('popstate'));
                      }}
                      className="inline-flex min-h-9 items-center gap-1 text-accent hover:underline"
                    >
                      View in Global Archive <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
                {(event.year || event.startDate) && (
                  <VersionPicker
                    load={async () => eventsApi.lineupVersions(event.id)}
                    confirmedActs={lineupActs.length}
                    busy={busy === 'lineup'}
                    onPick={(v, replace) => {
                      setReviewing(false);
                      void run('lineup', async () => (await eventsApi.findLineup(event.id, v.url, replace)).event);
                    }}
                  />
                )}
                {isOwner && event.startDate && !isActive(job?.status) && (
                  <PasteSetTimes
                    startDate={event.startDate}
                    endDate={event.endDate}
                    busy={busy === 'lineup'}
                    onSubmit={(url, text) => {
                      setReviewing(false);
                      void run('lineup', async () => (await eventsApi.pasteSetTimes(event.id, url, text)).event);
                    }}
                  />
                )}
              </div>
            ) : undefined
          }
          onClose={() => setReviewing(false)}
          onSaved={(updated) => {
            setReviewing(false);
            if (updated) onChange(updated);
            void load();
          }}
        />
      )}
    </DetailShell>
  );
};

// A linked tour night: change the date you were there. Saves on your own event; the owner is told if the date is not on the tour.
function ChangeNightDate({ eventId, night, onChanged }: { eventId: string; night: string; onChanged: (e: LoggedEvent) => void }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [others, setOthers] = useState<{ editionId: string; name: string; startDate: string; venue: string | null }[] | null>(null);
  const change = async (body: { date?: string; editionId?: string }) => {
    setBusy(true);
    setErr(null);
    try {
      onChanged(await eventsApi.changeDate(eventId, body));
      setOpen(false);
      setDate('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return setErr('Use a date like 2026-10-04.');
    await change({ date });
  };
  const openChooser = async () => {
    setOpen(true);
    if (others === null) {
      try {
        setOthers(await eventsApi.tourNights(eventId));
      } catch {
        setOthers([]);
      }
    }
  };
  return (
    <span className="block text-[11px] text-text-muted">
      {!open ? (
        <>
          Linked: {night} ·{' '}
          <button type="button" onClick={() => void openChooser()} className="text-accent hover:underline">
            Change date
          </button>
        </>
      ) : (
        <>
          {others && others.length > 0 && (
            <span className="mb-1 block">
              Different date:{' '}
              {others.map((n) => (
                <button
                  key={n.editionId}
                  type="button"
                  disabled={busy}
                  onClick={() => void change({ editionId: n.editionId })}
                  className="mr-2 text-accent hover:underline disabled:opacity-50"
                >
                  {n.startDate}
                </button>
              ))}
            </span>
          )}
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="The date you were there" className="mr-2 rounded border border-line px-1 py-0.5" />
          <button type="button" disabled={busy} onClick={() => void save()} className="text-accent hover:underline disabled:opacity-50">
            {busy ? 'Saving…' : 'Save date'}
          </button>{' '}
          <button type="button" onClick={() => setOpen(false)} className="hover:underline">
            Cancel
          </button>
        </>
      )}
      {err && <span className="ml-2 text-danger">{err}</span>}
    </span>
  );
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CircleHelp,
  ExternalLink,
  Info,
  MapPin,
  Plus,
  StickyNote,
  Tag,
  X,
  type LucideIcon,
} from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useVault } from '../VaultContext';
import { useIsOwner } from '../MeContext';
import { noteView } from '../../services/vaultSession';
import { draftAfterStoredChange } from '../../services/fieldDraft';
import {
  FIELD_SOURCE_LABELS,
  type EventPatch,
  type LoggedEvent,
} from '../../services/lineupApi';
import { editionUrl, isModifiedClick, rememberManageSearch } from '../../services/manageNav';
import { matchNames, whenLabel } from '../../services/format';
import { norm } from '../../services/listImport';
import { toSeenInput } from '../../server/events/seen';
import { attendanceOf } from '../../server/events/attendance';
import type { EditionPerformance, SourceType } from '../../server/lineup/types';
import type { InferredField } from '../../server/canon/inferences';
import type { InferredBilling } from '../../server/canon/inferredBilling';
import type { ManageTarget } from '../ManageView';
import { sourceHighlightKey } from '../EventSources';
import { SuggestInput } from '../SuggestInput';
import { Popover } from '../ui/Popover';
import { Pill } from '../ui/Pill';
import { Button } from '../ui/Button';
import { ReadRow } from '../ui/ReadRow';
import { sourceGlyph } from '../ui/SourceIcon';
import { mergePortraitMaps, useEditionPortraits, useMemberPortraits } from '../../services/portraits';

// The inferred value with its member votes and standing, as GET /events/:id returns it.
export type InferredView = InferredField & { votes?: number; standing?: 'inferred' | 'candidate' };
export type FieldSource = LoggedEvent['sources'][keyof LoggedEvent['sources']];
export type InferredItem = { inferred: InferredView; field: string };
export type Seen = LoggedEvent['seen'][number];
export type SeenPatch = NonNullable<EventPatch['seen']>;
export type Offered = { key: string; name: string; from: 'you' | 'lineup'; role?: Seen['role'] };

export const input =
  'w-full rounded-control border border-line bg-surface-2 px-3 py-2 text-sm text-text placeholder-text-faint focus:border-accent focus:outline-none';
export const sectionTitle = 'text-xs font-bold uppercase tracking-wide text-text-muted';
// A card's own title: the poster heading of the landing look (docs/specs/landing-look.md).
export const cardTitle = 'poster-head text-2xl text-text';
export const card = 'scroll-mt-16 space-y-3 rounded-card border border-line bg-surface-1 p-4';
// A card under folder tabs: square on top, with the tab row's stronger line.
export const tabbedCard = 'scroll-mt-16 space-y-3 rounded-b-card border border-t-0 border-line-strong bg-surface-1 p-4';

// Typing saves 500 ms after the last key, so a sheet closed at once (iOS Safari) still gets its last value through the blur flush.
export const SAVE_DELAY_MS = 500;
// The fields a save has just written; each one flashes for a moment.
export const FlashContext = React.createContext<string[]>([]);
export const EditionIdContext = React.createContext<string | undefined>(undefined);
export const SourceHighlightContext = React.createContext<(key: string | null) => void>(() => undefined);

export const toPatch = (seen: Seen[]): SeenPatch => toSeenInput(seen);

// The names on this event that have a record, for "Edit everywhere".
export function manageLinks(event: LoggedEvent): Array<{ label: string; target: ManageTarget }> {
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

// Venues and cities you've entered before, most used first.
export function pastValues(events: LoggedEvent[], field: 'venue' | 'city'): string[] {
  const counts = new Map<string, number>();
  for (const e of events) {
    const v = e[field]?.trim();
    if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
}

// A "?" beside a section title, with two or three sentences on how the section works.
export const SectionHelp: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <Popover label={`About ${label}`} content={<p className="max-w-xs text-xs leading-relaxed text-text">{children}</p>}>
    <button type="button" aria-label={`About ${label}`} className="flex h-9 w-9 items-center justify-center rounded-control text-text-muted hover:text-text sm:h-7 sm:w-7">
      <CircleHelp className="h-4 w-4" aria-hidden="true" />
    </button>
  </Popover>
);

// Notes: plain text on a single-owner install; encrypted in the browser when
// the member's vault is on, and read-only while it is locked.
export const NotesField: React.FC<{ stored?: string | null; onSave: (v: string | null) => void; onDone?: () => void }> = ({ stored, onSave, onDone }) => {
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

export const NotesReadRow: React.FC<{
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

// A field's source glyph, for the info icon beside its row label.
export function sourceIconFor(source: FieldSource): LucideIcon {
  if (!source) return Info;
  if (source.sourceType === 'edition') return Tag;
  if (source.sourceType === 'venue') return MapPin;
  return sourceGlyph(source.sourceType as SourceType);
}

// A field's source, inside its row's info tooltip: the source's name as a link, and the quote it gave.
export const SourceLine: React.FC<{ source?: FieldSource }> = ({ source }) => {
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
export const InferredNote: React.FC<{ inferred: InferredView; type: string; onAct?: (inferenceId: string) => Promise<void> }> = ({ inferred, type, onAct }) => {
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
export function inferredText(inferred: InferredView, type: string): string {
  const raw = String(inferred.value);
  return type === 'date' ? (whenLabel({ startDate: raw }) ?? raw) : raw;
}

export const InferredValue: React.FC<{ parts: Array<{ text: string; inferred: boolean }> }> = ({ parts }) => (
  <>
    {parts.map((p, i) => (
      <React.Fragment key={i}>
        {i > 0 && ', '}
        <span className={p.inferred ? 'italic text-text-muted' : ''}>{p.text}</span>
      </React.Fragment>
    ))}
  </>
);

// Inferred values inside a row's info tooltip: each one's reason, with Confirm (owner) or Verify (member).
export const InferredInfo: React.FC<{ items: InferredItem[]; onAct?: (inferenceId: string) => Promise<void> }> = ({ items, onAct }) => {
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
export function infoFor(opts: { source?: FieldSource; inferred?: Array<InferredItem | false | undefined>; onAct?: (inferenceId: string) => Promise<void>; notes?: React.ReactNode[] }): { info?: React.ReactNode; infoLabel?: string } {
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
export const InferredRole: React.FC<{ inferred: InferredBilling }> = ({ inferred }) => {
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
export const Field: React.FC<{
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
export const ChipInput: React.FC<{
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
export const DayChecks: React.FC<{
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
export const DateAddMenu: React.FC<{ options: Array<{ label: string; onPick: () => void }> }> = ({ options }) => (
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
export const DaysWent: React.FC<{ days: string[]; attended: string[]; onChange: (days: string[]) => void; inRow?: boolean }> = ({ days, attended, onChange, inRow = false }) => {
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
export const DrawnTick: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => {
  const still = useReducedMotion();
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <motion.path d="M20 6 9 17l-5-5" initial={still ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.28, ease: 'easeOut' }} />
    </svg>
  );
};

// Whether you went, for an event added before it happened. Until you say,
// it is left out of Stats, Artists and the Map. Once it is over the app
// asks; "Yes" counts it at once, then offers the acts you planned to see
// and the lineup to tick, and the days you went. Nothing is ticked for you
// that wasn't already on the event.
export const WentCard: React.FC<{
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
  useMemo(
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

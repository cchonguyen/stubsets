import React, { useState } from 'react';
import { X } from 'lucide-react';
import { Pill } from './ui/Pill';
import { SET_TYPES, setDetail, setTypeOf, storedWordingFor, type SetGroup } from '../shared/setTypes';

// Special set types (docs/specs/special-set-types.md). A blank set is a normal set and shows nothing.

// The set on an act row: the type as a pill, plus the genre or show name. A note that names no type shows as plain text.
export function SetPill({ set, quote }: { set?: string | null; quote?: string }) {
  if (!set) return null;
  const def = setTypeOf(set, quote);
  if (!def) return <span className="text-xs text-text-muted">{set}</span>;
  const detail = setDetail(set, def);
  return (
    <Pill tone="info">
      {def.key === 'genre' || def.key === 'show' ? detail ?? def.label : def.label}
      {detail && def.key !== 'genre' && def.key !== 'show' && <span className="text-text-muted">· {detail}</span>}
    </Pill>
  );
}

const GROUPS: Array<{ group: SetGroup; title: string }> = [
  { group: 'when', title: 'When' },
  { group: 'what', title: "What was played" },
  { group: 'played', title: 'How it was played' },
];

const chip = (on: boolean) =>
  `rounded-full border px-2.5 py-1 text-xs transition-colors ${
    on ? 'border-transparent bg-accent-tint font-medium text-text' : 'border-transparent bg-neutral-soft text-text-muted hover:text-text'
  }`;
const field =
  'w-full rounded-control border border-line bg-surface-2 px-3 py-1.5 text-sm text-text placeholder-text-faint focus:border-accent focus:outline-none';

// The set picker in the act editor: DJ Set and Live first, the other types behind "More set types", Clear.
// A genre set and a named show need their words; every other pick stores the type's own wording.
export function SetTypePicker({
  value,
  shared,
  onPick,
}: {
  value?: string | null;
  shared?: boolean; // the pick is written to the shared lineup too
  onPick: (set: string | null) => void;
}) {
  const current = setTypeOf(value);
  const [open, setOpen] = useState(Boolean(current && current.key !== 'dj' && current.key !== 'live'));
  const [words, setWords] = useState<{ genre: string; show: string }>({
    genre: current?.key === 'genre' ? (value ?? '').replace(/\s+set$/i, '') : '',
    show: current?.key === 'show' ? (value ?? '').replace(/^(?:presents|pres\.?)\s+/i, '') : '',
  });
  const pick = (key: string) => {
    if (current?.key === key) return onPick(null);
    const wording = storedWordingFor(key);
    if (wording) onPick(wording);
  };
  const saveGenre = () => {
    const g = words.genre.trim().replace(/\s+set$/i, '');
    if (g && setTypeOf(`${g} Set`)?.key === 'genre') onPick(`${g} Set`);
  };
  const saveShow = () => {
    const s = words.show.trim();
    if (s) onPick(`presents ${s}`);
  };
  const genreOk = !words.genre.trim() || setTypeOf(`${words.genre.trim().replace(/\s+set$/i, '')} Set`)?.key === 'genre';
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {(['dj', 'live'] as const).map((k) => (
          <button key={k} type="button" onClick={() => pick(k)} aria-pressed={current?.key === k} className={chip(current?.key === k)}>
            {k === 'dj' ? 'DJ Set' : 'Live'}
          </button>
        ))}
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className={chip(false)}>
          More set types {open ? '▴' : '▾'}
        </button>
        {Boolean(value) && (
          <button
            type="button"
            onClick={() => onPick(null)}
            title="Clears the set type: a normal set."
            aria-label="Clear set"
            className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-xs text-text-muted hover:border-line-strong hover:text-text"
          >
            <X className="h-3 w-3" /> Clear
          </button>
        )}
      </div>
      {value && !current && <p className="text-xs text-text-muted">“{value}” is not one of the set types. Pick one, or Clear it.</p>}
      {open && (
        <div className="space-y-2">
          {GROUPS.map(({ group, title }) => (
            <div key={group} className="space-y-1">
              <p className="text-xs text-text-muted">{title}</p>
              <div className="flex flex-wrap gap-1.5">
                {SET_TYPES.filter((t) => t.group === group && t.key !== 'dj' && t.key !== 'live' && t.key !== 'genre').map((t) => (
                  <button key={t.key} type="button" onClick={() => pick(t.key)} aria-pressed={current?.key === t.key} className={chip(current?.key === t.key)}>
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <label className="block space-y-1">
            <span className="text-xs text-text-muted">Genre set</span>
            <input
              className={field}
              value={words.genre}
              placeholder="e.g. Riddim, Techno, Hardstyle"
              onChange={(e) => setWords((w) => ({ ...w, genre: e.target.value }))}
              onBlur={saveGenre}
              onKeyDown={(e) => e.key === 'Enter' && saveGenre()}
            />
            {!genreOk && <span className="text-xs text-text-muted">That genre is not on the list yet.</span>}
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-text-muted">Named show (the name after “presents”)</span>
            <input
              className={field}
              value={words.show}
              placeholder="e.g. HOLO, CHROMA"
              onChange={(e) => setWords((w) => ({ ...w, show: e.target.value }))}
              onBlur={saveShow}
              onKeyDown={(e) => e.key === 'Enter' && saveShow()}
            />
          </label>
        </div>
      )}
      <p className="text-xs text-text-muted">
        Leave it blank for a normal set.{shared ? ' Your pick shows on the shared lineup for everyone who saw this act.' : ''}
      </p>
    </div>
  );
}

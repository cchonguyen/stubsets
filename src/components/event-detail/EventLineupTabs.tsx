import React, { useState } from 'react';
import { Heart, ListMusic, Loader2, Plus, Search, Star, Tag, Users, X } from 'lucide-react';
import {
  ArtistSuggestion,
  Edition,
  EventPatch,
  eventsApi,
  isActive,
  lineupApi,
  LoggedEvent,
  LookupJob,
  SOURCE_LABELS,
} from '../../services/lineupApi';
import { editionUrl, isModifiedClick, rememberManageSearch } from '../../services/manageNav';
import { matchNames } from '../../services/format';
import { norm } from '../../services/listImport';
import { addGuest, leaveB2b, pairB2b, removeGuest, seenSlots, setSolo, SlotAct, slotId } from '../../server/events/seen';
import { SetPill, SetTypePicker } from '../SetTypePicker';
import { SuggestInput } from '../SuggestInput';
import { NameList } from '../ui/NameList';
import { editionGuests, guestOffers, type GuestOffer } from '../../services/editionGuests';
import { SeenGenres } from '../SeenGenres';
import { LineupTable } from '../LineupTable';
import { LineupDna } from '../LineupDna';
import { LineupProgress } from '../LineupProgress';
import { pendingReplacement } from '../../services/reviewRows';
import { VersionPicker } from '../ui/VersionPicker';
import { PasteSetTimes } from '../PasteSetTimes';
import { Tabs } from '../ui/Tabs';
import { Pill } from '../ui/Pill';
import { Button } from '../ui/Button';
import { Sheet } from '../ui/Sheet';
import { Switch } from '../ui/Switch';
import { Segmented } from '../ui/Segmented';
import { Burst } from '../ui/Burst';
import { useToast } from '../ui/Toast';
import { ArtistAvatar } from '../ui/ArtistAvatar';
import type { MemberPortraitsResponse } from '../../services/portraits';
import type { EditionPerformance } from '../../server/lineup/types';
import type { InferredBilling } from '../../server/canon/inferredBilling';
import { cardTitle, InferredRole, input, SectionHelp, sectionTitle, tabbedCard, toPatch, type Seen, type SeenPatch } from './shared';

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

const SeenActs: React.FC<{
  seen: Seen[];
  sets: Map<string, string>;
  sharedSets?: Map<string, string | undefined>;
  onSharedSet?: (act: { key: string; slotId?: string }, set: string | null) => Promise<boolean> | void;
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
  inferredBilling,
  portraits,
  onChange,
}) => {
  const [draft, setDraft] = useState('');
  const [active, setActive] = useState(-1);
  const [editing, setEditing] = useState<string | null>(null);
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
  type SeenWithMeta = Seen & { _instanceId: string; _index: number };
  const seenWithMeta: SeenWithMeta[] = seen.map((s, i) => ({
    ...s,
    _instanceId: s.id ?? `${s.key}:${i}`,
    _index: i,
  }));
  const artists = seenWithMeta.filter((s) => s.role !== 'support');
  const support = seenWithMeta.filter((s) => s.role === 'support');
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

export interface EventLineupTabsProps {
  event: LoggedEvent;
  events: LoggedEvent[];
  edition: Edition | null;
  job: LookupJob | null;
  rightTab: 'lineup' | 'seen' | 'genres';
  setRightTab: (tab: 'lineup' | 'seen' | 'genres') => void;
  shownSeen: LoggedEvent['seen'];
  lineupActs: EditionPerformance[];
  sets: Map<string, string>;
  starts: Map<string, string>;
  sharedSets: Map<string, string | undefined>;
  onSharedSet?: (act: { key: string; slotId?: string }, set: string | null) => Promise<boolean> | void;
  pastArtists: string[];
  pastSetsList: string[];
  inferredBilling: Record<string, InferredBilling>;
  portraits: Partial<MemberPortraitsResponse> | null;
  offered: ArtistSuggestion[];
  isConcert: boolean;
  addMode: boolean;
  lineupUrl: string;
  setLineupUrl: (url: string) => void;
  onLookupOpen: () => void;
  busy: string | null;
  isOwner: boolean;
  canManageEdition: boolean;
  onSave: (patch: EventPatch) => Promise<boolean>;
  onRun: (label: string, fn: () => Promise<LoggedEvent | void>) => Promise<LoggedEvent | void>;
  onLoad: () => Promise<void>;
  onChange: (event: LoggedEvent) => void;
  onReview: () => void;
  onOpenHistory?: (eventId: string) => void;
}

export const EventLineupTabs: React.FC<EventLineupTabsProps> = ({
  event,
  events,
  edition,
  job,
  rightTab,
  setRightTab,
  shownSeen,
  lineupActs,
  sets,
  starts,
  sharedSets,
  onSharedSet,
  pastArtists,
  pastSetsList,
  inferredBilling,
  portraits,
  offered,
  isConcert,
  addMode,
  lineupUrl,
  setLineupUrl,
  onLookupOpen,
  busy,
  isOwner,
  canManageEdition,
  onSave,
  onRun,
  onLoad,
  onChange,
  onReview,
  onOpenHistory,
}) => {
  const sharedGuests = editionGuests(edition);
  const roleName = (role?: Seen['role']) => (role === 'support' ? 'Supporting' : 'Artist');

  return (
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
        <SeenActs
          seen={shownSeen}
          sets={sets}
          sharedSets={sharedSets}
          sharedGuests={sharedGuests}
          onSharedSet={onSharedSet}
          past={pastArtists}
          pastSets={pastSetsList}
          inferredBilling={inferredBilling}
          portraits={portraits}
          onChange={(seen) => onSave({ seen })}
        />
        <SeenGenres event={event} />
        {offered.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-text-muted">From the event name:</span>
            {offered.map((s) => (
              <button
                key={s.key}
                onClick={() =>
                  onSave({ seen: [...toPatch(shownSeen), { name: s.name, from: 'you', role: s.role, roleFrom: s.role ? 'you' : undefined }] })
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
            <Button variant="secondary" onClick={onReview}>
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
                : onSave({ seen: [...toPatch(shownSeen), { name, from: 'you', role, roleFrom: role ? 'you' : undefined }] })
            }
            onLookup={onLookupOpen}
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
              void onRun('retry', async () => {
                await lineupApi.retry(job.id);
                setTimeout(() => void onLoad(), 500);
              })
            }
            onReview={onReview}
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
            onSeenChange={(seen) => onSave({ seen })}
            concert={isConcert}
          />
        )}

        {/* Once a lineup is confirmed, lookup / version / paste / archive controls live inside Edit mode of the Lineup Details modal. */}
        {!edition && !addMode && (!job || job.status === 'no_data' || job.status === 'failed') && !isActive(job?.status) && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-end gap-2">
              <Button
                className="ml-auto"
                onClick={() => onRun('lineup', async () => (await eventsApi.findLineup(event.id, lineupUrl || undefined)).event)}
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
              onPick={(v, replace) => void onRun('lineup', async () => (await eventsApi.findLineup(event.id, v.url, replace)).event)}
            />
          </div>
        )}

        {!edition && !addMode && isOwner && event.startDate && !isActive(job?.status) && (
          <div className="mt-2">
            <PasteSetTimes
              startDate={event.startDate}
              endDate={event.endDate}
              busy={busy === 'lineup'}
              onSubmit={(url, text) => void onRun('lineup', async () => (await eventsApi.pasteSetTimes(event.id, url, text)).event)}
            />
          </div>
        )}

        {event.editionId && event.details.autoLinked?.editionId === event.editionId && (
          <p className="text-[11px] text-text-muted">
            Linked automatically: same date, name and venue as this shared edition. What you typed still shows.{' '}
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void onRun('unlink', () => eventsApi.unlink(event.id))}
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
  );
};

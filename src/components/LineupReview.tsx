import React, { useState, useEffect, useMemo } from 'react';
import { AlertTriangle, Check, ChevronDown, ExternalLink, Pencil, Plus, Star, X } from 'lucide-react';
import { Equalizer } from './ui/Equalizer';
import type { RejectReason } from '../server/lineup/learning';
import { lineupApi, collaborationsApi, type CollaborationItem, type EventPatch, LoggedEvent, LookupJob, SOURCE_LABELS } from '../services/lineupApi';
import { EventTitle } from './EventTitle';
import { filterOptions, groupReviewSlots, pendingReplacement, splitAddedActs, startGuests, startRows, type ReviewSubject } from '../services/reviewRows';
import { hasUnambiguousB2bMark, readActName } from '../server/lineup/actName';
import { normalizeName } from '../server/lineup/text';
import { suggestEditionHeadlinersClient } from '../services/headlinerSuggest';
import { normalizeSet, toSeenInput } from '../server/events/seen';
import type { Edition } from '../server/lineup/types';
import type { CanonicalConfirmInput, CanonicalDiff } from '../server/lineup/canonicalIngest';
import type { MemberPortraitsResponse } from '../services/portraits';
import { ArtistAvatar } from './ui/ArtistAvatar';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Pill } from './ui/Pill';
import { Popover } from './ui/Popover';
import { SetPill, SetTypePicker } from './SetTypePicker';
import { SuggestInput } from './SuggestInput';
import { shortStageLabel } from './LineupTable';

interface LineupReviewProps {
  job: ReviewSubject; // a lookup's job, or a saved edition (reviewSubjectFromEdition)
  event?: LoggedEvent; // undefined in canonical mode (no saved event)
  // personal: your log (the default with an event). canonical: the shared catalog (owner only).
  mode?: 'personal' | 'canonical';
  onClose: () => void;
  onSaved: (event?: LoggedEvent) => void;
  edition?: Edition | null; // set when reopening a confirmed lineup
  artistNames?: string[]; // canonical mode: names to suggest for surprise guests
  portraits?: Partial<MemberPortraitsResponse> | null;
  sets?: Map<string, string>; // formatted stage + time per artist key, for View mode
  canEdit?: boolean; // defaults to true; false when viewing a saved edition without a personal lookup job
  onSeenChange?: (seen: NonNullable<EventPatch['seen']>) => void; // live toggle for Saw it in View mode
  lineupTools?: React.ReactNode; // relocated lookup/version/paste/archive controls, shown only in Edit mode
}

interface Row {
  key?: string;
  slotId?: string;
  alias?: string;
  b2b?: string[];
  name: string;
  oneAct?: boolean; // you kept this name as one act: never split on blur or save
  // Surprise guests (canonical mode). guestsEdited: sent on save only when you changed them.
  guests?: Array<{ name: string; candidate?: boolean }>;
  guestsEdited?: boolean;
  originalName?: string;
  accepted: boolean;
  rejectReason: RejectReason;
  seen: boolean;
  billing: '' | 'headliner' | 'support'; // '' : no lead stated (Artist)
  days: string[];
  stages: string[];
  confidence: number;
  flagged: boolean;
  missingFrom: string[];
  status: 'billed' | 'performed';
  set: string; // yours, or as the lineup billed it
  b2bDisplay?: string; // who it was billed B2B with
  sources: NonNullable<LookupJob['candidate']>['performers'][number]['sources'];
}

const input =
  'w-full rounded-control border border-line bg-surface-1 px-2.5 py-1.5 text-sm text-text focus:border-accent focus:outline-none';

// Stage 2 review: keep, fix or reject each act and tick who you saw. The
// event's date and place come from the event itself, not from here.
export const LineupReview: React.FC<LineupReviewProps> = ({
  job,
  event,
  mode,
  edition,
  artistNames,
  portraits,
  sets,
  canEdit = true,
  onSeenChange,
  lineupTools,
  onClose,
  onSaved,
}) => {
  const canonical = (mode ?? (event ? 'personal' : 'canonical')) === 'canonical';
  const seenSource = event?.seen ?? [];
  const candidate = job.candidate;
  // Canonical reviews show a diff before saving, so a new version starts ticked there too.
  const replacing = pendingReplacement(job, edition);
  // Confirmed personal lineups open in spacious View Details mode by default; fresh lookups,
  // replacements, and canonical reviews open directly in Edit mode.
  const supportsViewMode = !canonical && Boolean(edition) && !replacing;
  const [editing, setEditing] = useState(!supportsViewMode);
  // A role you set on a seen act wins over the sources'.
  const yourSet = new Map(seenSource.filter((s) => s.set).map((s) => [s.key, s.set!]));
  const yourRole = new Map(seenSource.filter((s) => s.roleFrom === 'you').map((s) => [s.key, s.role ?? '']));
  const isRowSeen = (r: { seenKey: string; b2b?: string[] }): boolean => {
    if (r.b2b?.length) {
      return seenSource.some((s) => {
        if (s.key === r.seenKey && s.b2b?.length && s.b2b.some((k) => r.b2b!.includes(k))) return true;
        const parts = readActName(s.name).parts.map(normalizeName);
        return parts.length > 1 && parts.includes(r.seenKey) && r.b2b!.some((k) => parts.includes(k));
      });
    }
    return seenSource.some((s) => s.key === r.seenKey && (!s.b2b?.length || s.solo));
  };

  const [rows, setRows] = useState<Row[]>(
    startRows(candidate?.performers ?? [], edition, { replacing }).map((r) => {
      const rawSet = yourSet.get(r.seenKey) ?? r.set ?? r.candidate?.set ?? '';
      return {
        key: r.key,
        slotId: r.slotId,
        alias: r.alias,
        b2b: r.b2b,
        name: r.name,
        oneAct: r.oneAct,
        ...(() => {
          const { guests, fresh } = startGuests(r);
          return guests.length ? { guests, ...(fresh ? { guestsEdited: true } : {}) } : {};
        })(),
        originalName: r.candidate?.name,
        accepted: r.accepted,
        rejectReason: r.cancelled ? 'cancelled' : 'not_an_act',
        seen: isRowSeen(r),
        billing: (yourRole.get(r.seenKey) ?? r.billing ?? '') as Row['billing'],
        days: r.days,
        stages: r.stages,
        confidence: r.candidate?.confidence ?? 1,
        flagged: r.candidate?.flagged ?? false,
        missingFrom: (r.candidate?.missingFrom ?? []).map((t) => SOURCE_LABELS[t]),
        status: r.candidate?.status === 'performed' ? 'performed' : 'billed',
        sources: r.candidate?.sources ?? [],
        set: normalizeSet(rawSet) ?? rawSet ?? '',
        b2bDisplay: r.candidate?.b2b?.map((k) => candidate?.performers.find((p) => p.key === k)?.name ?? k).join(', '),
      };
    }),
  );
  const options = filterOptions(rows);
  const [day, setDay] = useState('');
  const [stage, setStage] = useState('');
  const [filter, setFilter] = useState('');
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [newAct, setNewAct] = useState('');
  const [guestDraft, setGuestDraft] = useState<Record<number, string>>({});
  const guestSuggestions = useMemo(
    () => [...new Set([...(artistNames ?? []), ...rows.map((r) => r.name)])].filter(Boolean),
    [artistNames, rows],
  );
  const setGuests = (index: number, guests: NonNullable<Row['guests']>) =>
    setRows((rs) => rs.map((r, i) => (i === index ? { ...r, guests, guestsEdited: true } : r)));
  const addGuestTo = (index: number, raw: string) => {
    const name = raw.trim().replace(/\s+/g, ' ');
    const row = rows[index];
    if (!row || !name) return;
    const key = normalizeName(name);
    const list = row.guests ?? [];
    if (key && key !== normalizeName(row.name) && !list.some((g) => normalizeName(g.name) === key)) setGuests(index, [...list, { name }]);
    setGuestDraft((d) => ({ ...d, [index]: '' }));
  };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Canonical save shows the merge diff first. The preview is kept with the request it was made for.
  const [preview, setPreview] = useState<{ key: string; diff: CanonicalDiff } | null>(null);
  const jobEditionId = 'editionId' in job && typeof job.editionId === 'string' ? job.editionId : undefined;
  // When reviewing a canonical lookup (not manual Edit lineup), offer replacing the existing edition lineup.
  // Defaults on when the lookup was started as a reload for a specific existing edition.
  const [replaceLineup, setReplaceLineup] = useState<boolean>(() => Boolean(canonical && !edition && jobEditionId));

  const slots = groupReviewSlots(rows);
  const visible = slots.filter(
    (slot) =>
      (!onlyFlagged || slot.flagged) &&
      (!day || slot.days.includes(day)) &&
      (!stage || slot.stages.includes(stage)) &&
      (slot.name.toLowerCase().includes(filter.toLowerCase()) ||
        slot.items.some((it) => it.item.name.toLowerCase().includes(filter.toLowerCase()))),
  );

  const update = (index: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const setAll = (patch: Partial<Row>) =>
    setRows((rs) =>
      rs.map((r, i) =>
        visible.some((slot) => slot.items.some((it) => it.index === i)) ? { ...r, ...patch } : r,
      ),
    );

  const [collabs, setCollabs] = useState<CollaborationItem[]>([]);
  useEffect(() => {
    collaborationsApi.list().then(setCollabs).catch(() => undefined);
  }, []);

  const collabSuggestions = useMemo(() => collabs.map((c) => c.alias), [collabs]);

  const removePartnerFromSlot = (slotId: string, itemIndexToRemove: number) => {
    setRows((rs) => {
      const remainingItems = rs.filter((r, idx) => r.slotId === slotId && idx !== itemIndexToRemove);
      const removedKey = rs[itemIndexToRemove]?.key || normalizeName(rs[itemIndexToRemove]?.name || '');

      return rs
        .filter((_, idx) => idx !== itemIndexToRemove)
        .map((r) => {
          if (r.slotId === slotId) {
            if (remainingItems.length === 1) {
              // Revert to solo act
              const { slotId: _s, alias: _a, b2b: _b, ...rest } = r;
              return rest;
            }
            return {
              ...r,
              b2b: r.b2b?.filter((k) => k !== removedKey),
            };
          }
          return r;
        });
    });
  };

  // Typing a name into a row with no B2B partners keeps it as one act unless the
  // text carries an unambiguous B2B mark ("b2b", "vs"); \" X \" alone stays one act.
  const typeName = (index: number, value: string) => {
    const row = rows[index];
    const keepWhole = !row?.b2b?.length && !hasUnambiguousB2bMark(value);
    update(index, { name: value, oneAct: keepWhole ? true : undefined });
  };

  const splitRowIfB2b = (index: number) => {
    const row = rows[index];
    if (!row) return;

    // Check if name matches a known collaboration
    const matchingCollab = collabs.find((c) => normalizeName(c.alias) === normalizeName(row.name));
    if (matchingCollab) {
      const slotId = row.slotId || crypto.randomUUID();
      const allKeys = matchingCollab.partners.map(normalizeName).filter(Boolean);
      const replacementRows: Row[] = matchingCollab.partners.map((part) => {
        const key = normalizeName(part);
        return {
          ...row,
          key,
          slotId,
          alias: matchingCollab.alias,
          b2b: allKeys.filter((k) => k !== key),
          name: part,
          originalName: undefined,
        };
      });
      setRows((rs) => [...rs.slice(0, index), ...replacementRows, ...rs.slice(index + 1)]);
      return;
    }

    const read = readActName(row.name);
    if (read.parts.length === 1 && read.set) {
      update(index, {
        name: read.parts[0],
        set: read.set || row.set,
      });
      return;
    }
    if (read.parts.length <= 1) return;
    if (row.oneAct) return; // kept whole by you: the set suffix above still applies
    const allKeys = read.parts.map(normalizeName).filter(Boolean);
    if (allKeys.length <= 1) return;
    const slotId = row.slotId || crypto.randomUUID();
    const replacementRows: Row[] = read.parts.map((part) => {
      const key = normalizeName(part);
      return {
        ...row,
        key,
        name: part,
        slotId,
        b2b: allKeys.filter((k) => k !== key),
        originalName: undefined,
        set: read.set || row.set,
      };
    });
    setRows((rs) => [...rs.slice(0, index), ...replacementRows, ...rs.slice(index + 1)]);
  };

  const addAct = () => {
    const names = splitAddedActs(newAct);
    if (names.length === 0) return;

    const addedRows: Row[] = [];
    for (const name of names) {
      const matchingCollab = collabs.find((c) => normalizeName(c.alias) === normalizeName(name));
      if (matchingCollab) {
        const slotId = crypto.randomUUID();
        const allKeys = matchingCollab.partners.map(normalizeName).filter(Boolean);
        for (const part of matchingCollab.partners) {
          const key = normalizeName(part);
          addedRows.push({
            key,
            slotId,
            alias: matchingCollab.alias,
            b2b: allKeys.filter((k) => k !== key),
            name: part,
            accepted: true,
            rejectReason: 'not_an_act',
            seen: true,
            billing: '',
            set: '',
            days: [],
            stages: [],
            confidence: 1,
            flagged: false,
            missingFrom: [],
            status: 'billed',
            sources: [],
          });
        }
        continue;
      }

      const read = readActName(name);
      if (read.parts.length > 1) {
        const slotId = crypto.randomUUID();
        const allKeys = read.parts.map(normalizeName).filter(Boolean);
        for (const part of read.parts) {
          const key = normalizeName(part);
          addedRows.push({
            key,
            slotId,
            b2b: allKeys.filter((k) => k !== key),
            name: part,
            accepted: true,
            rejectReason: 'not_an_act',
            seen: true,
            billing: '',
            set: read.set || '',
            days: [],
            stages: [],
            confidence: 1,
            flagged: false,
            missingFrom: [],
            status: 'billed',
            sources: [],
          });
        }
      } else {
        addedRows.push({
          name: read.parts[0] || name,
          accepted: true,
          rejectReason: 'not_an_act',
          seen: true,
          billing: '',
          set: read.set || '',
          days: [],
          stages: [],
          confidence: 1,
          flagged: false,
          missingFrom: [],
          status: 'billed',
          sources: [],
        });
      }
    }

    setRows((rs) => [...rs, ...addedRows]);
    setNewAct('');
  };

  // The acts as the review leaves them, with brackets expanded for B2B names.
  const expandRows = () =>
    rows.flatMap((r) => {
      if (r.b2b?.length || r.oneAct) return [r];
      const read = readActName(r.name);
      if (read.parts.length <= 1) return [r];
      const allKeys = read.parts.map(normalizeName).filter(Boolean);
      if (allKeys.length <= 1) return [r];
      const slotId = r.slotId || crypto.randomUUID();
      return read.parts.map((part) => {
        const key = normalizeName(part);
        return {
          ...r,
          key,
          name: part,
          slotId,
          b2b: allKeys.filter((k) => k !== key),
        };
      });
    });

  // The canonical request. Preview and save send the same one, so the diff shown is the diff saved.
  const targetEditionId = edition?.id ?? jobEditionId;
  const canonicalRequest = (): CanonicalConfirmInput => ({
    ...(targetEditionId ? { editionId: targetEditionId } : {}),
    jobId: job.id,
    ...(canonical && !edition && replaceLineup ? { replace: true } : {}),
    name: job.input.eventName,
    year: job.input.year,
    startDate: job.input.startDate,
    endDate: job.input.endDate,
    venue: job.input.venue,
    city: job.input.city,
    country: job.input.country,
    performers: expandRows().map((r) => ({
      ...(r.key ? { key: r.key } : {}),
      ...(r.slotId ? { slotId: r.slotId } : {}),
      ...(r.alias ? { alias: r.alias } : {}),
      ...(r.b2b?.length ? { b2b: r.b2b } : {}),
      name: r.name,
      ...(r.oneAct ? { oneAct: true } : {}),
      accepted: r.accepted,
      billing: (r.billing || undefined) as 'headliner' | 'support' | undefined,
      days: r.days,
      stages: r.stages,
      set: r.set || undefined,
      ...(r.guestsEdited ? { guests: (r.guests ?? []).map((g) => g.name) } : {}),
    })),
  });

  const previewCanonical = async () => {
    setError(null);
    setSaving(true);
    try {
      const request = canonicalRequest();
      const result = await lineupApi.canonicalConfirm({ ...request, apply: false });
      setPreview({ key: JSON.stringify(request), diff: result.diff as CanonicalDiff });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const headlinerSuggestion = useMemo(() => {
    if (canonical) return null;
    return suggestEditionHeadlinersClient(
      {
        name: edition?.name ?? event?.name ?? job.input.eventName,
        seriesKind: edition?.seriesKind ?? event?.seriesKind,
        format: edition?.format ?? event?.editionFormat,
        seriesBrand: edition?.seriesBrand ?? event?.seriesBrand,
        seriesBrandId: edition?.seriesBrandId,
        seriesArtistKeys: edition?.seriesArtistKeys ?? event?.seriesArtistKeys,
        artistKeys: edition?.artistKeys ?? event?.editionArtistKeys,
        startDate: edition?.startDate ?? event?.startDate,
        endDate: edition?.endDate ?? event?.endDate,
      },
      rows
        .filter((r) => r.accepted)
        .map((r) => ({
          artistKey: r.key,
          name: r.name,
          billing: r.billing || null,
          status: r.status,
        })),
    );
  }, [canonical, edition, event, job.input.eventName, rows]);

  const [linkHeadliners, setLinkHeadliners] = useState(true);

  const save = async () => {
    if (canonical) {
      const request = canonicalRequest();
      // First press shows the diff; the second press (with the same acts) saves.
      if (!preview || preview.key !== JSON.stringify(request)) return previewCanonical();
      setError(null);
      setSaving(true);
      try {
        await lineupApi.canonicalConfirm({ ...request, apply: true });
        onSaved(undefined);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const { event: updated } = await lineupApi.confirm(job.id, {
        performers: expandRows().map((r) => ({
          key: r.key,
          slotId: r.slotId,
          alias: r.alias,
          b2b: r.b2b,
          name: r.name,
          ...(r.oneAct ? { oneAct: true } : {}),
          accepted: r.accepted,
          rejectReason: r.accepted ? undefined : r.rejectReason,
          seen: r.accepted && r.seen,
          billing: r.billing || null,
          set: r.set || null,
          days: r.days,
          stages: r.stages,
        })),
        ...(linkHeadliners && headlinerSuggestion ? { artistKeys: headlinerSuggestion.artistKeys } : {}),
      });
      onSaved(updated ?? event);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const previewed = canonical && preview !== null && preview.key === JSON.stringify(canonicalRequest());

  const seenCount = rows.filter((r) => r.accepted && r.seen).length;

  // Live toggle for Saw it in View mode: persists straight to the event when onSeenChange is provided
  // and keeps local rows in sync if the user later enters Edit mode.
  const toggleViewSlot = (slot: (typeof slots)[number], currentlySeen: boolean) => {
    const nextOn = !currentlySeen;
    slot.items.forEach((it) => update(it.index, { seen: nextOn }));
    if (!onSeenChange) return;
    const isSolo = slot.items.length === 1 && (!slot.items[0].item.b2b || slot.items[0].item.b2b.length === 0);
    const slotKeys = new Set(slot.items.map((it) => it.item.key || normalizeName(it.item.name)));
    if (currentlySeen) {
      if (isSolo) {
        const artistKey = slot.items[0].item.key || normalizeName(slot.items[0].item.name);
        const nextSeen: NonNullable<EventPatch['seen']> = [];
        for (const s of seenSource) {
          if (s.key === artistKey && (!s.b2b?.length || !s.b2b)) continue;
          if (s.key === artistKey && s.solo) {
            const { solo: _s, soloSet: _ss, ...rest } = s;
            nextSeen.push(rest as NonNullable<EventPatch['seen']>[number]);
            continue;
          }
          nextSeen.push(s as NonNullable<EventPatch['seen']>[number]);
        }
        onSeenChange(toSeenInput(nextSeen as LoggedEvent['seen']));
      } else {
        const nextSeen = seenSource.filter(
          (s) => !(slotKeys.has(s.key) && s.b2b?.some((partner) => slotKeys.has(partner))),
        );
        onSeenChange(toSeenInput(nextSeen));
      }
    } else {
      if (isSolo) {
        const item = slot.items[0].item;
        onSeenChange([
          ...toSeenInput(seenSource),
          {
            name: item.name,
            from: 'lineup' as const,
            role: item.billing || undefined,
            roleFrom: item.billing ? ('lineup' as const) : undefined,
          },
        ]);
      } else {
        const newActs = slot.items.map((it) => {
          const item = it.item;
          const k = item.key || normalizeName(item.name);
          const partners = slot.items
            .map((other) => other.item.key || normalizeName(other.item.name))
            .filter((ok) => ok !== k);
          return {
            name: item.name,
            from: 'lineup' as const,
            role: item.billing || undefined,
            roleFrom: item.billing ? ('lineup' as const) : undefined,
            slotId: item.slotId,
            alias: item.alias,
            b2b: partners,
          };
        });
        onSeenChange([...toSeenInput(seenSource), ...newActs]);
      }
    }
  };

  return (
    // Rendered inside the event panel's backdrop, whose click closes the panel:
    // keep clicks in here (ticking a box) from reaching it.
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-sm"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="w-full max-w-5xl space-y-5 rounded-card border border-line bg-page p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-normal text-text">
              {canonical ? 'Lineup for ' : editing ? 'Edit lineup · ' : 'Lineup · '}
              {event ? <EventTitle event={event} /> : `${job.input.eventName} ${job.input.year}`}
            </h2>
            <p className="text-xs text-text-muted">
              {!editing
                ? 'Tick who you saw directly here, or click Edit lineup to change acts, set types, or sources.'
                : replacing
                ? 'The version you chose. Saving replaces your confirmed lineup; your spellings, roles and who you saw are kept. Acts only the old lineup had start unticked.'
                : edition
                ? 'Your saved lineup. Change anything and save again.'
                : candidate?.cached
                ? 'This edition was confirmed before, so it came straight from your database.'
                : 'Every act below was found on at least one source page. Untick anything wrong, fix spellings, and tick who you saw. Your fixes are remembered for next time.'}
              {editing && candidate?.droppedCount ? ` ${candidate.droppedCount} entries were filtered out by your earlier corrections.` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {supportsViewMode && canEdit && (
              <Button variant="secondary" onClick={() => setEditing((e) => !e)}>
                {editing ? (
                  'Back to view'
                ) : (
                  <>
                    <Pencil className="h-3.5 w-3.5" /> Edit lineup
                  </>
                )}
              </Button>
            )}
            <IconButton icon={X} label="Close" onClick={onClose} />
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input aria-label="Filter acts" className={`${input} max-w-xs`} placeholder="Filter acts" value={filter} onChange={(e) => setFilter(e.target.value)} />
            {editing && (
              <label className="inline-flex items-center gap-1 text-text-muted">
                <input type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} /> Low evidence only
              </label>
            )}
            {options.days.length > 0 && (
              <select className={`${input} w-auto`} value={day} onChange={(e) => setDay(e.target.value)} aria-label="Filter by day">
                <option value="">Every day</option>
                {options.days.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            )}
            {options.stages.length > 0 && (
              <select className={`${input} w-auto`} value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Filter by stage">
                <option value="">Every stage</option>
                {options.stages.map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </select>
            )}
            {editing && (
              <>
                <span className="mx-1 text-text-faint">|</span>
                <button className="inline-flex min-h-11 items-center sm:min-h-9 text-text-muted hover:underline" onClick={() => setAll({ accepted: true })}>Accept shown</button>
                {!canonical && (
                  <>
                    <button className="inline-flex min-h-11 items-center sm:min-h-9 text-text-muted hover:underline" onClick={() => setAll({ seen: true })}>Saw all shown</button>
                    <button className="inline-flex min-h-11 items-center sm:min-h-9 text-text-muted hover:underline" onClick={() => setAll({ seen: false })}>Saw none shown</button>
                  </>
                )}
              </>
            )}
            <span className="ml-auto text-text-muted">
              {rows.filter((r) => r.accepted).length} {editing ? 'accepted' : 'acts'}{!canonical && ` · ${seenCount} seen`}
            </span>
          </div>

          <div className="max-h-[50vh] overflow-y-auto rounded-card border border-line">
            {!editing ? (
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-10 border-b border-line bg-surface-1 text-left text-[11px] uppercase text-text-muted">
                  <tr>
                    <th className="w-12 p-2.5">Saw</th>
                    <th className="p-2.5">Act</th>
                    <th className="p-2.5">Set</th>
                    <th className="p-2.5">Day / stage / time</th>
                    <th className="p-2.5">Sources</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {visible.filter((slot) => slot.items.some((it) => it.item.accepted)).map((slot) => {
                    const isSolo = slot.items.length === 1 && (!slot.items[0].item.b2b || slot.items[0].item.b2b.length === 0);
                    const allSeen = slot.items.every((it) => it.item.accepted && it.item.seen);
                    const isHeadliner = slot.items.some((it) => it.item.billing === 'headliner');
                    const isSupport = !isHeadliner && slot.items.some((it) => it.item.billing === 'support');
                    const actDisplayName = isSolo
                      ? slot.name
                      : slot.items.map((it) => it.item.name).join(' b2b ');
                    const currentSet = slot.items[0].item.set?.trim() || undefined;
                    const allSources = slot.items.flatMap((it) => it.item.sources);
                    const uniqueSources = allSources.filter(
                      (s, idx, arr) => arr.findIndex((o) => o.sourceType === s.sourceType && o.sourceUrl === s.sourceUrl) === idx,
                    );
                    const formattedTime = slot.items
                      .map((it) => sets?.get(it.item.key || normalizeName(it.item.name)))
                      .find(Boolean);
                    const fallbackSchedule = [
                      slot.days.join(', '),
                      slot.stages.map(shortStageLabel).join(', '),
                    ].filter(Boolean).join(' · ');

                    return (
                      <tr
                        key={slot.id}
                        className={`border-l-[3px] ${allSeen ? 'border-l-accent-fill bg-accent-tint/20' : 'row-hover border-l-transparent'}`}
                      >
                        <td className="p-2 align-middle">
                          <button
                            type="button"
                            aria-pressed={allSeen}
                            aria-label={allSeen ? `Seen: ${actDisplayName}` : `Not seen: ${actDisplayName}`}
                            onClick={() => toggleViewSlot(slot, allSeen)}
                            className="flex h-8 w-8 items-center justify-center rounded-control focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                          >
                            <span
                              aria-hidden="true"
                              className={`flex h-5 w-5 items-center justify-center rounded-control border ${
                                allSeen ? 'border-accent bg-accent-fill text-on-accent' : 'border-line-strong bg-surface-2'
                              }`}
                            >
                              {allSeen && <Check className="h-3.5 w-3.5" strokeWidth={2.5} />}
                            </span>
                          </button>
                        </td>
                        <td className="p-2.5 align-middle">
                          <div className="flex items-center gap-2.5">
                            <ArtistAvatar
                              name={actDisplayName}
                              artistKey={isSolo ? (slot.items[0].item.key || normalizeName(slot.items[0].item.name)) : undefined}
                              constituents={!isSolo ? slot.items.map((it) => ({ key: it.item.key || normalizeName(it.item.name), name: it.item.name })) : undefined}
                              portraits={portraits}
                              size="xs"
                            />
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className={allSeen ? 'font-semibold text-text' : 'font-medium text-text'}>
                                {actDisplayName}
                              </span>
                              {isHeadliner && (
                                <span title="Headliner" aria-label="Headliner" className="inline-flex shrink-0 items-center text-warn">
                                  <Star className="h-3 w-3 fill-current" aria-hidden="true" />
                                </span>
                              )}
                              {isSupport && (
                                <span title="Supporting" aria-label="Supporting" className="inline-flex shrink-0 items-center text-text-muted">
                                  <ChevronDown className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />
                                </span>
                              )}
                              {slot.alias && <Pill tone="accent">{slot.alias}</Pill>}
                              {slot.isB2b && <Pill tone="info">{slot.items.length > 2 ? `B${slot.items.length}B` : 'B2B'}</Pill>}
                            </div>
                          </div>
                        </td>
                        <td className="p-2.5 align-middle">
                          {currentSet ? <SetPill set={currentSet} /> : <span className="text-xs text-text-faint">—</span>}
                        </td>
                        <td className="p-2.5 align-middle text-xs tabular-nums text-text-muted">
                          {formattedTime || fallbackSchedule || <span className="text-text-faint">—</span>}
                        </td>
                        <td className="p-2.5 align-middle">
                          <div className="flex flex-wrap gap-1">
                            {uniqueSources.length === 0 && <span className="text-[11px] text-text-muted">Added by you</span>}
                            {uniqueSources.map((s, i) =>
                              s.sourceUrl ? (
                                <a
                                  key={i}
                                  href={s.sourceUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={`"${s.quotedSpan}" via ${s.extractor}`}
                                  className="inline-flex items-center gap-0.5 rounded-full border border-line-strong px-1.5 py-0.5 text-[10px] text-text-muted hover:border-accent"
                                >
                                  {SOURCE_LABELS[s.sourceType]} <ExternalLink className="h-2.5 w-2.5" />
                                </a>
                              ) : (
                                <span key={i} className="rounded-full border border-line-strong px-1.5 py-0.5 text-[10px] text-text-muted">
                                  {SOURCE_LABELS[s.sourceType]}
                                </span>
                              ),
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface-1 text-left text-[11px] uppercase text-text-muted">
                <tr>
                  <th className="p-2">Keep</th>
                  <th className="p-2">Act</th>
                  <th className="p-2">Sources</th>
                  <th className="p-2">Role</th>
                  <th className="p-2">Set</th>
                  <th className="p-2">Day / stage</th>
                  {!canonical && <th className="p-2">Saw it</th>}
                </tr>
              </thead>
              <tbody>
                {visible.map((slot) => {
                  const allAccepted = slot.items.every((it) => it.item.accepted);
                  const allSeen = slot.items.every((it) => it.item.accepted && it.item.seen);
                  const anyAccepted = slot.items.some((it) => it.item.accepted);
                  const allSources = slot.items.flatMap((it) => it.item.sources);
                  const uniqueSources = allSources.filter(
                    (s, idx, arr) => arr.findIndex((o) => o.sourceType === s.sourceType && o.sourceUrl === s.sourceUrl) === idx,
                  );
                  const allMissingFrom = [...new Set(slot.items.flatMap((it) => it.item.missingFrom))];
                  const renamedItems = slot.items.filter((it) => {
                    const orig = it.item.originalName;
                    if (!orig || it.item.name === orig) return false;
                    const origKey = normalizeName(orig);
                    return !slot.items.some((other) => other.index !== it.index && normalizeName(other.item.name) === origKey);
                  });

                  return (
                    <tr key={slot.id} className={`border-t border-line ${allAccepted ? '' : 'opacity-50'}`}>
                      <td className="p-2 align-top">
                        <input
                          type="checkbox"
                          checked={allAccepted}
                          onChange={(e) => {
                            const accepted = e.target.checked;
                            slot.items.forEach((it) => update(it.index, { accepted }));
                          }}
                        />
                      </td>
                      <td className="p-2 align-top">
                        {slot.items.length === 1 ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              className={input}
                              value={slot.items[0].item.name}
                              onChange={(e) => typeName(slot.items[0].index, e.target.value)}
                              onBlur={() => splitRowIfB2b(slot.items[0].index)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  splitRowIfB2b(slot.items[0].index);
                                }
                              }}
                            />
                            <Button
                              variant="secondary"
                              className="shrink-0 text-xs py-1 px-2 h-auto text-text-muted hover:text-text"
                              title="Pairs this act with another artist as a B2B set."
                              onClick={() => {
                                const idx = slot.items[0].index;
                                update(idx, { name: `${slot.items[0].item.name} b2b ` });
                              }}
                            >
                              + B2B
                            </Button>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-text">{slot.name}</span>
                              {slot.alias && <Pill tone="accent">{slot.alias}</Pill>}
                              <Button
                                variant="secondary"
                                className="text-xs py-0.5 px-2 h-auto text-text-muted hover:text-text"
                                title="Adds another partner to this set, for a B3B or B4B."
                                onClick={() => {
                                  const slotId = slot.items[0].item.slotId || crypto.randomUUID();
                                  const newPartner: Row = {
                                    slotId,
                                    name: '',
                                    accepted: true,
                                    rejectReason: 'not_an_act',
                                    seen: slot.items.some((it) => it.item.seen),
                                    billing: '',
                                    set: '',
                                    days: slot.days,
                                    stages: slot.stages,
                                    confidence: 1,
                                    flagged: false,
                                    missingFrom: [],
                                    status: 'billed',
                                    sources: [],
                                  };
                                  setRows((rs) => [...rs, newPartner]);
                                }}
                              >
                                + Partner
                              </Button>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {slot.items.map((it) => (
                                <div
                                  key={it.index}
                                  className="inline-flex items-center gap-1 rounded-control border border-line bg-surface-1 px-1.5 py-0.5"
                                >
                                  <input
                                    className="bg-transparent text-xs text-text placeholder:text-text-faint focus:outline-none max-w-[120px]"
                                    value={it.item.name}
                                    onChange={(e) => typeName(it.index, e.target.value)}
                                    onBlur={() => splitRowIfB2b(it.index)}
                                    placeholder="Artist name"
                                    title={`Edit name for ${it.item.name}`}
                                    aria-label={`Name for ${it.item.name}`}
                                  />
                                  <IconButton
                                    icon={X}
                                    label={`Remove ${it.item.name || 'partner'} from set`}
                                    size="chip"
                                    onClick={() => removePartnerFromSlot(slot.id, it.index)}
                                  />
                                </div>
                              ))}
                              <SuggestInput
                                value={slot.items[0].item.alias ?? ''}
                                suggestions={collabSuggestions}
                                onPick={(pickedAlias) => {
                                  const matching = collabs.find((c) => normalizeName(c.alias) === normalizeName(pickedAlias));
                                  const val = matching?.alias ?? pickedAlias;
                                  slot.items.forEach((it) => update(it.index, { alias: val }));
                                }}
                                onChange={(e) => {
                                  const alias = e.target.value.trim() || undefined;
                                  slot.items.forEach((it) => update(it.index, { alias }));
                                }}
                                placeholder="Shared name, e.g. Subjohnics"
                                className={`${input} max-w-[150px] py-0.5 text-xs text-text-muted placeholder:text-text-muted`}
                                title="Sets the name they play under together."
                                aria-label="Name they play under together"
                              />
                            </div>
                          </div>
                        )}
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                          {slot.flagged && (
                            <Pill tone="warn">
                              <AlertTriangle className="h-3 w-3" /> low evidence
                            </Pill>
                          )}
                          {slot.status === 'performed' && <Pill tone="good">confirmed performed</Pill>}
                          {slot.isB2b && <Pill tone="info">{slot.items.length > 2 ? `B${slot.items.length}B set` : 'B2B set'}</Pill>}
                          {uniqueSources.some((src) => src.sourceType !== 'user') && (
                            <span
                              className="text-text-muted"
                              title="Worked out from the sources that list this act and how often each was right in your past reviews."
                            >
                              {Math.round(slot.confidence * 100)}% confidence
                            </span>
                          )}
                          {allMissingFrom.length > 0 && (
                            <span className="text-warn">not on {allMissingFrom.join(' or ')} lineup</span>
                          )}
                          {renamedItems.map((it) => (
                            <span key={it.index} className="text-accent">
                              will remember "{it.item.originalName}" as "{it.item.name}"
                            </span>
                          ))}
                          {!allAccepted && slot.items.some((it) => it.item.key) && (
                            <select
                              className="rounded border border-line bg-surface-1 px-1 text-[11px] text-text-muted"
                              value={slot.items[0].item.rejectReason}
                              onChange={(e) => {
                                const rejectReason = e.target.value as RejectReason;
                                slot.items.forEach((it) => update(it.index, { rejectReason }));
                              }}
                            >
                              <option value="not_an_act">Not an act (stage, sponsor, label)</option>
                              <option value="wrong_event">Wrong event or year</option>
                              <option value="cancelled">Billed but cancelled</option>
                            </select>
                          )}
                        </div>
                        {canonical && (() => {
                          const at = slot.items[0].index;
                          const guests = slot.items[0].item.guests ?? [];
                          return (
                            <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]" aria-label={`Surprise guests during ${slot.name}`}>
                              <span className="text-text-muted">Surprise guests:</span>
                              {guests.map((g, gi) => (
                                <span key={g.name} className="inline-flex items-center gap-1 rounded-full border border-line-strong px-1.5 py-0.5 text-text">
                                  {g.name}
                                  {g.candidate && (
                                    <button
                                      type="button"
                                      className="rounded-full text-warn underline-offset-2 hover:underline"
                                      title="A member added this guest. Verify keeps it as checked by you."
                                      onClick={() => setGuests(at, guests.map((x, xi) => (xi === gi ? { name: x.name } : x)))}
                                    >
                                      Candidate · verify
                                    </button>
                                  )}
                                  <IconButton
                                    icon={X}
                                    label={`Remove ${g.name} as a guest`}
                                    size="chip"
                                    onClick={() => setGuests(at, guests.filter((_, xi) => xi !== gi))}
                                  />
                                </span>
                              ))}
                              <SuggestInput
                                value={guestDraft[at] ?? ''}
                                suggestions={guestSuggestions}
                                onPick={(picked) => addGuestTo(at, picked)}
                                onChange={(e) => setGuestDraft((d) => ({ ...d, [at]: e.target.value }))}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    addGuestTo(at, (e.target as HTMLInputElement).value);
                                  }
                                }}
                                placeholder="+ Guest"
                                className={`${input} max-w-[150px] py-0.5 text-xs placeholder:text-text-faint`}
                                title="An artist who came out unannounced during this set. Never counted as an act."
                                aria-label={`Add a surprise guest to ${slot.name}`}
                              />
                            </div>
                          );
                        })()}
                      </td>
                      <td className="p-2 align-top">
                        <div className="flex flex-wrap gap-1">
                          {uniqueSources.length === 0 && <span className="text-[11px] text-text-muted">Added by you</span>}
                          {uniqueSources.map((s, i) =>
                            s.sourceUrl ? (
                              <a
                                key={i}
                                href={s.sourceUrl}
                                target="_blank"
                                rel="noreferrer"
                                title={`"${s.quotedSpan}" via ${s.extractor}`}
                                className="inline-flex items-center gap-0.5 rounded-full border border-line-strong px-1.5 py-0.5 text-[10px] text-text-muted hover:border-accent"
                              >
                                {SOURCE_LABELS[s.sourceType]} <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            ) : (
                              <span key={i} className="rounded-full border border-line-strong px-1.5 py-0.5 text-[10px] text-text-muted">
                                {SOURCE_LABELS[s.sourceType]}
                              </span>
                            ),
                          )}
                        </div>
                      </td>
                      <td className="p-2 align-top">
                        <select
                          className="rounded border border-line bg-surface-1 px-1 py-1 text-xs text-text"
                          value={slot.items[0].item.billing}
                          onChange={(e) => {
                            const billing = e.target.value as Row['billing'];
                            slot.items.forEach((it) => update(it.index, { billing }));
                          }}
                          title="Headliner or Supporting needs a source that bills the act that way; otherwise it stays Artist."
                          aria-label={`Role for ${slot.name}`}
                        >
                          <option value="">Artist</option>
                          <option value="headliner">Headliner</option>
                          <option value="support">Supporting</option>
                        </select>
                      </td>
                      <td className="p-2 align-top min-w-[130px] max-w-[180px]">
                        {(() => {
                          const currentSet = slot.items[0].item.set?.trim() || undefined;
                          return (
                            <Popover
                              label={`Set type for ${slot.name}`}
                              content={
                                <div className="w-72">
                                  <SetTypePicker
                                    value={currentSet}
                                    shared
                                    onPick={(picked) => {
                                      const next = picked ?? '';
                                      slot.items.forEach((it) => update(it.index, { set: next }));
                                    }}
                                  />
                                </div>
                              }
                            >
                              <button
                                type="button"
                                aria-label={currentSet ? `Edit set type for ${slot.name}` : `Set type for ${slot.name}`}
                                className={
                                  currentSet
                                    ? 'rounded-full text-left'
                                    : 'rounded-control border border-line bg-surface-1 px-2 py-1 text-xs text-text-faint hover:border-line-strong hover:text-text'
                                }
                              >
                                {currentSet ? <SetPill set={currentSet} /> : 'Set type'}
                              </button>
                            </Popover>
                          );
                        })()}
                      </td>
                      <td className="p-2 align-top text-[11px] text-text-muted">
                        {slot.days.join(', ')}
                        {slot.stages.length > 0 && <div>{slot.stages.join(', ')}</div>}
                      </td>
                      {!canonical && (
                        <td className="p-2 align-top">
                          <input
                            type="checkbox"
                            disabled={!anyAccepted}
                            checked={allSeen}
                            onChange={(e) => {
                              const seen = e.target.checked;
                              slot.items.forEach((it) => update(it.index, { seen }));
                            }}
                          />
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            )}
            {rows.length === 0 && <p className="p-4 text-sm text-text-muted">No source listed a lineup. Add the acts you saw below.</p>}
          </div>

          {editing && (
            <div className="flex gap-2">
              <input aria-label="Add acts the sources missed (comma-separated)"
                className={`${input} max-w-sm`}
                placeholder="Add acts the sources missed (comma-separated)"
                value={newAct}
                onChange={(e) => setNewAct(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addAct())}
              />
              <button onClick={addAct} className="min-h-11 sm:min-h-9 inline-flex items-center gap-1 rounded-control border border-line-strong px-3 text-xs text-text hover:bg-surface-2">
                <Plus className="h-3 w-3" /> Add
              </button>
            </div>
          )}

          {editing && lineupTools}
        </div>

        {editing && canonical && !edition && (
          <label className="flex items-center gap-2 text-sm text-text-muted">
            <input
              type="checkbox"
              checked={replaceLineup}
              onChange={(e) => setReplaceLineup(e.target.checked)}
            />
            <span>Replace existing lineup (remove acts not in this lookup)</span>
          </label>
        )}
        {editing && canonical && preview && <CanonicalDiffPanel diff={preview.diff} stale={!previewed} />}
        {editing && !canonical && headlinerSuggestion && (
          <label className="flex cursor-pointer items-center gap-2 text-xs text-text-muted">
            <input
              type="checkbox"
              checked={linkHeadliners}
              onChange={(e) => setLinkHeadliners(e.target.checked)}
              className="h-4 w-4 accent-accent"
            />
            <span>
              Link headlining artist on edition:{' '}
              <strong className="font-medium text-text">{headlinerSuggestion.artistNames.join(' & ')}</strong>{' '}
              <span className="text-text-faint">({headlinerSuggestion.reason})</span>
            </span>
          </label>
        )}
        <div className="flex items-center justify-end gap-3">
          {error && <p className="mr-auto text-sm text-bad">{error}</p>}
          <button onClick={onClose} className="inline-flex min-h-11 items-center sm:min-h-9 rounded-control px-3 py-2 text-sm text-text-muted hover:text-text">
            {editing ? 'Cancel' : 'Close'}
          </button>
          {editing && (
            <button
              onClick={save}
              disabled={saving}
              className="min-h-11 sm:min-h-9 inline-flex items-center gap-2 rounded-control bg-good px-4 py-2 text-sm font-semibold text-on-accent hover:bg-good disabled:opacity-50"
            >
              {saving && <Equalizer />}
              {canonical
                ? previewed
                  ? 'Confirm and save edition'
                  : `Review changes (${rows.filter((r) => r.accepted).length} billed acts)`
                : `Save lineup (${seenCount} seen)`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

const FACT_LABEL: Record<string, string> = {
  name: 'Name',
  startDate: 'Start date',
  endDate: 'End date',
  venue: 'Venue',
  city: 'City',
  country: 'Country',
};

// What saving will change in the archive, shown before the save (the server's preview).
const CanonicalDiffPanel: React.FC<{ diff: CanonicalDiff; stale: boolean }> = ({ diff, stale }) => (
  <section aria-label="Changes to save" className="space-y-2 rounded-control border border-line bg-surface-1 p-3 text-sm">
    <h3 className="font-semibold text-text">Changes to save</h3>
    {stale && <p className="text-warn">The acts changed since this preview. Review changes again before saving.</p>}
    <ul className="space-y-1 text-text-muted">
      <li>Added ({diff.added.length}): {diff.added.length ? diff.added.join(', ') : 'none'}</li>
      <li>Changed ({diff.changed.length}): {diff.changed.length ? `${diff.changed.join(', ')}, set, days, stages or role replaced` : 'none'}</li>
      {diff.removed !== undefined && (
        <li>Removed ({diff.removed.length}): {diff.removed.length ? diff.removed.join(', ') : 'none'}</li>
      )}
      <li>Unchanged ({diff.unchanged.length}): {diff.unchanged.length ? diff.unchanged.join(', ') : 'none'}</li>
      {diff.filledFacts.length > 0 && (
        <li>Blank details filled: {diff.filledFacts.map((f) => FACT_LABEL[f] ?? f).join(', ')}</li>
      )}
      {diff.factConflicts.map((c) => (
        <li key={c.field}>
          {FACT_LABEL[c.field] ?? c.field}: kept "{c.stored}", not replaced with "{c.sent}"
        </li>
      ))}
    </ul>
    <p className="text-xs text-text-muted">
      {diff.removed !== undefined
        ? 'Acts listed under Removed will be removed from the edition (you can undo in edition history).'
        : 'Acts you untick are not removed from the archive; they stay as stored.'}
    </p>
  </section>
);

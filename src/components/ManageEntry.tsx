import React, { useMemo, useState, useEffect } from 'react';
import { ArrowLeft, GitMerge, Plus, Sparkles, Table2, X } from 'lucide-react';
import { canonicalApi, entitiesApi, collaborationsApi, genresApi, sharedVenueNamesOnce, type CollaborationItem, type GenresList, LoggedEvent } from '../services/lineupApi';
import { FORMAT_GROUPS, FORMATS, SETTING_LABELS, type Setting } from '../shared/formats';
import type { CanonicalVenue } from '../server/lineup/types';
import { genresByArtist } from '../services/genres';
import type { Entity, HistoryEntry, LinkRole } from '../server/entities/types';
import { whenLabel } from '../services/format';
import { norm } from '../services/listImport';
import { normalizeName } from '../server/lineup/text';
import { Equalizer } from './ui/Equalizer';
import { Button } from './ui/Button';
import { SuggestInput } from './SuggestInput';
import { Ledger } from './ui/Ledger';
import { Pill } from './ui/Pill';
import { EventTitle } from './EventTitle';
import { personParts } from '../services/people';
import { attrFields } from '../server/entities/attrs';
import { isSampleMode } from '../services/sampleMode';
import { categoryGaps, LABELLED, linkedSuggestions } from '../services/dataHealth';
import { artistGaps, personGenreGroups, personInsights, seriesStreak, spanLabel } from '../services/insights';
import { wentTo } from '../server/events/attendance';
import { entityLabel, KINDS, ManageData } from './ManageView';
import { RecordLink } from './manage/RecordLink';
import { PlacePicker, usePlaceCreate } from './manage/PlacePicker';
import { ArtistGenresEditor } from './ArtistGenresEditor';
import { buildManageUrl, editionUrl, entityUrl, isModifiedClick } from '../services/manageNav';
import { useIsOwner } from './MeContext';

const SharedVenueFormat: React.FC<{ venueName: string }> = ({ venueName }) => {
  const [venues, setVenues] = useState<CanonicalVenue[] | null>(null);
  const [regionDrafts, setRegionDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    canonicalApi
      .venueFormatFor(venueName)
      .then((r) => {
        if (live) {
          setVenues(r.venues);
          setRegionDrafts(Object.fromEntries(r.venues.map((v) => [v.id, v.region ?? ''])));
        }
      })
      .catch(() => {
        if (live) setVenues([]);
      });
    return () => {
      live = false;
    };
  }, [venueName]);

  if (!venues || venues.length === 0) return null;

  const save = async (venueId: string, patch: { defaultFormat?: string | null; setting?: Setting | null; region?: string | null }) => {
    setBusy(true);
    setError(null);
    try {
      const r = await canonicalApi.setVenueFormat(venueId, patch);
      setVenues((prev) => prev?.map((v) => (v.id === venueId ? r.venue : v)) ?? null);
      if ('region' in patch) {
        setRegionDrafts((prev) => ({ ...prev, [venueId]: r.venue.region ?? '' }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save venue format.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <h3 className={sectionTitle}>Setting &amp; default Format</h3>
      {error && <p role="alert" className="text-xs text-bad">{error}</p>}
      {venues.map((v) => (
        <div key={v.id} className="space-y-2 rounded-card border border-line bg-surface-2 p-2.5">
          {venues.length > 1 && (
            <p className="text-xs font-medium text-text">
              {[v.name, v.city, v.region].filter(Boolean).join(', ')}
            </p>
          )}
          <div className="space-y-1">
            <span className="text-xs text-text-muted">Setting</span>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Venue setting">
              {(['indoor', 'outdoor', 'rooftop', 'water'] as const).map((s) => {
                const on = v.setting === s;
                return (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={busy}
                    onClick={() => void save(v.id, { setting: on ? null : s })}
                    className={`rounded-full px-2.5 py-1 text-xs transition-colors disabled:opacity-50 ${
                      on ? 'bg-accent-fill text-on-accent' : 'bg-surface-3 text-text hover:bg-neutral-soft'
                    }`}
                  >
                    {SETTING_LABELS[s]}
                  </button>
                );
              })}
            </div>
          </div>
          <label className="block space-y-1">
            <span className="text-xs text-text-muted">Default Format</span>
            <select
              aria-label="Default Format"
              disabled={busy}
              value={v.defaultFormat ?? ''}
              onChange={(e) => void save(v.id, { defaultFormat: e.target.value || null })}
              className={control}
            >
              <option value="">None</option>
              {FORMAT_GROUPS.map((g) => (
                <optgroup key={g.key} label={g.label}>
                  {FORMATS.filter((f) => f.group === g.key).map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <div className="space-y-1">
            <span className="text-xs text-text-muted">State / Region</span>
            <div className="flex items-center gap-2">
              <input
                type="text"
                aria-label="State / Region"
                placeholder="CO, CA, NY…"
                disabled={busy}
                value={regionDrafts[v.id] ?? ''}
                onChange={(e) => setRegionDrafts((prev) => ({ ...prev, [v.id]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const next = (regionDrafts[v.id] ?? '').trim() || null;
                    if (next !== (v.region ?? null)) void save(v.id, { region: next });
                  }
                }}
                className={control}
              />
              <Button
                disabled={busy || ((regionDrafts[v.id] ?? '').trim() || null) === (v.region ?? null)}
                onClick={() => void save(v.id, { region: (regionDrafts[v.id] ?? '').trim() || null })}
              >
                Save
              </Button>
            </div>
          </div>
        </div>
      ))}
      <p className="text-xs text-text-muted">
        Shows tied to this venue inherit its default Format and Setting unless the edition sets its own.
      </p>
    </div>
  );
};

// Owner-only list of canonical editions tied to this Manage record (venue, place, artist, or series).
const SharedEditions: React.FC<{ entity: Entity }> = ({ entity }) => {
  const [editions, setEditions] = useState<Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; cancelled?: boolean }> | null>(null);
  const kind = entity.kind;
  const city = kind === 'place' ? String(entity.attrs.city ?? entity.name) : undefined;
  const region = kind === 'place' && typeof entity.attrs.region === 'string' ? entity.attrs.region : undefined;
  const country = kind === 'place' && typeof entity.attrs.country === 'string' ? entity.attrs.country : undefined;

  useEffect(() => {
    if (kind !== 'venue' && kind !== 'place' && kind !== 'artist' && kind !== 'series') return;
    let live = true;
    canonicalApi
      .entityEditions({ kind, name: entity.name, city, region, country })
      .then((r) => {
        if (live) setEditions(r.editions ?? []);
      })
      .catch(() => {
        if (live) setEditions([]);
      });
    return () => {
      live = false;
    };
  }, [kind, entity.name, city, region, country]);

  if (editions === null) return null;

  return (
    <div className="space-y-1.5">
      <h3 className={sectionTitle}>
        Shared editions (<span className="font-mono tabular-nums">{editions.length}</span>)
      </h3>
      {editions.length > 0 ? (
        <Ledger>
          {editions.map((ed) => (
            <Ledger.Row key={ed.id} edge="none" className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
              <a href={editionUrl(ed.id)} className="min-w-0 truncate text-text hover:text-accent">
                {ed.name}
                {ed.venue && kind !== 'venue' && <span className="text-text-muted"> · {ed.venue}</span>}
              </a>
              <span className="flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums text-text-muted">
                {ed.cancelled && <Pill tone="neutral">Cancelled</Pill>}
                {whenLabel({ startDate: ed.startDate, year: ed.year }) ?? ed.year}
              </span>
            </Ledger.Row>
          ))}
        </Ledger>
      ) : (
        <p className="text-xs text-text-muted">No shared editions match this record yet.</p>
      )}
    </div>
  );
};

// One record in the Manage tab: its events, Rename everywhere, Merge into
// another, AKAs, and its links (a venue's place, a series' hosts).

type CatalogVenueOption = {
  id: string;
  name: string;
  nameNormalized: string;
  city?: string;
  region?: string;
  country?: string;
  editionCount: number;
};

interface ManageEntryProps {
  entity: Entity;
  data: ManageData;
  events: LoggedEvent[]; // the events pointing at it
  allEvents: LoggedEvent[]; // every event, for insights across them
  duplicates: Entity[]; // look-alike records, offered to merge
  onBack: () => void;
  onOpen: (id: string) => void; // another record
  onOpenEvent: (id: string) => void;
  onOpenTable: (query: string) => void;
  onChanged: (entry: HistoryEntry, eventsToo?: boolean) => Promise<void>;
  onCatalogChanged?: () => Promise<void>;
  catalogVenues?: Entity[];
  canonicalVenues?: CatalogVenueOption[];
}

const control =
  'min-h-11 sm:min-h-9 w-full rounded-control border border-line-strong bg-surface-1 px-2.5 py-1.5 text-sm text-text placeholder:text-text-faint focus:border-accent focus:outline-none';
const sectionTitle = 'text-xs font-bold uppercase tracking-wide text-text-muted';

type Conflict = { message: string; with?: { id: string; name: string } };

// Live records of a kind to pick from by typing: the closest few.
const Picker: React.FC<{
  options: Entity[];
  placeholder: string;
  label: string;
  onPick: (e: Entity) => void;
}> = ({ options, placeholder, label, onPick }) => {
  const [q, setQ] = useState('');
  const key = norm(q);
  const shown = key ? options.filter((o) => norm(entityLabel(o)).includes(key)).slice(0, 8) : [];
  return (
    <div className="space-y-1">
      <input className={control} value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} aria-label={label} />
      {shown.length > 0 && (
        <ul className="rounded-card border border-line bg-surface-1">
          {shown.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                onClick={() => {
                  setQ('');
                  onPick(o);
                }}
                className="flex min-h-11 w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-sm text-text hover:bg-surface-2 sm:min-h-9"
              >
                <span className="min-w-0 truncate">{entityLabel(o)}</span>
                {Boolean(o.attrs.catalogOnly) && <Pill tone="neutral">Catalog</Pill>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export const ManageEntry: React.FC<ManageEntryProps> = ({
  entity,
  data,
  events,
  allEvents,
  duplicates,
  onBack,
  onOpen,
  onOpenEvent,
  onOpenTable,
  onChanged,
  onCatalogChanged,
  catalogVenues,
  canonicalVenues,
}) => {
  const isOwner = useIsOwner();
  const [name, setName] = useState(entity.kind === 'place' ? String(entity.attrs.city ?? entity.name) : entity.name);
  // Shared venue names, offered while a venue is renamed (loaded once per page view; none in sample mode).
  const [venueNames, setVenueNames] = useState<string[]>([]);
  useEffect(() => {
    if (entity.kind !== 'venue' || isSampleMode()) return;
    let live = true;
    void sharedVenueNamesOnce().then((names) => {
      if (live) setVenueNames(names);
    });
    return () => {
      live = false;
    };
  }, [entity.kind]);
  const [aka, setAka] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Conflict | null>(null);
  const [merging, setMerging] = useState<Entity | null>(null);
  const meta = KINDS.find((k) => k.kind === entity.kind)!;
  const byId = useMemo(() => new Map(data.entities.map((e) => [e.id, e])), [data]);
  const live = (kind: Entity['kind']) => data.entities.filter((e) => e.kind === kind && !e.mergedIntoId);
  const akas = data.aliases.filter((a) => a.entityId === entity.id).map((a) => a.aliasNormalized).sort();
  const sorted = [...events].sort((a, b) => (b.startDate ?? String(b.year ?? '')).localeCompare(a.startDate ?? String(a.year ?? '')));

  const [collabs, setCollabs] = useState<CollaborationItem[]>([]);
  useEffect(() => {
    if (entity.kind === 'artist') {
      collaborationsApi.list().then(setCollabs).catch(() => undefined);
    }
  }, [entity.kind, entity.id]);

  const artistCollabs = useMemo(() => {
    if (entity.kind !== 'artist') return [];
    const normName = entity.nameNormalized;
    return collabs.filter((c) => c.partners.some((p) => normalizeName(p) === normName));
  }, [collabs, entity.kind, entity.nameNormalized]);

  const run = async (what: string, fn: () => Promise<HistoryEntry>, after?: (entry: HistoryEntry) => void) => {
    setBusy(what);
    setProblem(null);
    try {
      const entry = await fn();
      await onChanged(entry);
      after?.(entry);
    } catch (err) {
      const conflict = (err as { conflict?: { id: string; name: string } }).conflict;
      setProblem({ message: err instanceof Error ? err.message : String(err), with: conflict });
    } finally {
      setBusy(null);
    }
  };

  const current = entity.kind === 'place' ? String(entity.attrs.city ?? entity.name) : entity.name;
  const renamed = name.trim() && name.trim() !== current;
  const syncCanonicalVenue = async (fromName: string, intoName: string, keepId?: string) => {
    if (!isOwner || isSampleMode()) return;
    try {
      const res = await canonicalApi.venueMergeSync({ fromName, intoName, ...(keepId ? { keepId } : {}) });
      if (res.left > 0) {
        setCatalogNote(
          `Moved ${res.moved.length} shared edition${res.moved.length === 1 ? '' : 's'} (${res.left} left — merge again in Duplicate venues to finish).`,
        );
      } else if (res.moved.length > 0) {
        setCatalogNote(
          `Also moved ${res.moved.length} shared edition${res.moved.length === 1 ? '' : 's'} in the catalog. Undoable in Shared changes.`,
        );
      }
      if (res.keepId) {
        setSharedEditionsVersion((v) => v + 1);
        await onCatalogChanged?.();
      }
    } catch {
      // Personal merge succeeded; leave canonical sync non-fatal so personal history stays intact.
    }
  };
  const merge = (into: Entity) => {
    if (entity.kind === 'venue' && Boolean(into.attrs.catalogOnly)) {
      const keepId = typeof into.attrs.canonicalVenueId === 'string' ? into.attrs.canonicalVenueId : undefined;
      return run('merge', () => entitiesApi.rename(entity.id, into.name), () => {
        setMerging(null);
        setName(into.name);
        void syncCanonicalVenue(entity.name, into.name, keepId);
      });
    }
    return run('merge', () => entitiesApi.merge(entity.id, into.id), () => {
      setMerging(null);
      if (entity.kind === 'venue') void syncCanonicalVenue(entity.name, into.name);
      onOpen(into.id);
    });
  };
  const { createPlace, busy: creatingPlace } = usePlaceCreate();
  const link = (to: Entity, role: LinkRole, add: boolean) =>
    run(`link:${to.id}`, () => (add ? entitiesApi.link(entity.id, to.id, role) : entitiesApi.unlink(entity.id, to.id, role)));
  const createAndLinkPlace = (raw: string) =>
    run('link:new-place', async () => {
      const { id } = await createPlace(raw, { reuseExistingOnConflict: true });
      return entitiesApi.link(entity.id, id, 'in');
    });

  const place = entity.kind === 'venue' ? data.links.find((l) => l.fromId === entity.id && l.role === 'in') : undefined;
  const hosts = data.links.filter((l) => l.fromId === entity.id && l.role === 'hosted_by').map((l) => byId.get(l.toId)!).filter(Boolean);
  const hosted = data.links.filter((l) => l.toId === entity.id && l.role === 'hosted_by').map((l) => byId.get(l.fromId)!).filter(Boolean);
  const labelled = data.links.filter((l) => l.toId === entity.id && l.role === 'has_label').map((l) => byId.get(l.fromId)!).filter(Boolean);
  const venuesHere = data.links.filter((l) => l.toId === entity.id && l.role === 'in').map((l) => byId.get(l.fromId)!).filter(Boolean);
  // The header counts only events you went to, like the Table it links to.
  const [mergingCatalogPlace, setMergingCatalogPlace] = useState<{ city: string; region?: string; country?: string; label: string } | null>(null);
  const [mergingCatalogVenue, setMergingCatalogVenue] = useState<CatalogVenueOption | null>(null);
  const [catalogVenueQuery, setCatalogVenueQuery] = useState('');
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogNote, setCatalogNote] = useState<string | null>(null);
  const [sharedEditionsVersion, setSharedEditionsVersion] = useState(0);
  const wentCount = wentTo(events, new Date().toISOString().slice(0, 10)).length;
  const isCatalogOnly = Boolean(entity.attrs.catalogOnly);

  const fromPlace = {
    city: String(entity.attrs.city ?? entity.name),
    ...(typeof entity.attrs.region === 'string' && entity.attrs.region ? { region: entity.attrs.region } : {}),
    ...(typeof entity.attrs.country === 'string' && entity.attrs.country ? { country: entity.attrs.country } : {}),
  };
  const runCatalogMerge = async () => {
    if (!mergingCatalogPlace) return;
    setCatalogBusy(true);
    setCatalogNote(null);
    try {
      const res = await canonicalApi.placeMergeApply(fromPlace, {
        city: mergingCatalogPlace.city,
        ...(mergingCatalogPlace.region ? { region: mergingCatalogPlace.region } : {}),
        ...(mergingCatalogPlace.country ? { country: mergingCatalogPlace.country } : {}),
      });
      setMergingCatalogPlace(null);
      setCatalogNote(
        res.remaining > 0
          ? `Updated ${res.updated} edition${res.updated === 1 ? '' : 's'} (${res.remaining} left — run again to finish).`
          : `Moved ${res.updated} edition${res.updated === 1 ? '' : 's'} into “${mergingCatalogPlace.label}”. Undoable in Shared changes.`,
      );
      setSharedEditionsVersion((v) => v + 1);
      await onCatalogChanged?.();
    } catch (err) {
      setCatalogNote(err instanceof Error ? err.message : 'Could not merge place.');
    } finally {
      setCatalogBusy(false);
    }
  };

  const sharedPlaceMergeSection = (
    <div className="space-y-1.5">
      <h3 className={sectionTitle}>Merge shared editions into another place</h3>
      {catalogNote && <p className="rounded-card border border-line bg-surface-2 px-3 py-2 text-xs text-text">{catalogNote}</p>}
      {mergingCatalogPlace ? (
        <div className="space-y-2 rounded-card border border-line bg-accent-tint p-2.5 text-sm text-text">
          <p>
            Move all shared editions in “{entityLabel(entity)}” into “{mergingCatalogPlace.label}”? Logged and undoable in Shared changes.
          </p>
          <div className="flex gap-2">
            <Button variant="primary" disabled={catalogBusy} onClick={() => void runCatalogMerge()} className="min-h-11 sm:min-h-9">
              {catalogBusy ? <Equalizer size="sm" /> : <GitMerge className="h-3.5 w-3.5" />} Merge editions
            </Button>
            <Button variant="secondary" disabled={catalogBusy} onClick={() => setMergingCatalogPlace(null)} className="min-h-11 sm:min-h-9">
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <PlacePicker
          places={live('place').filter((p) => p.id !== entity.id)}
          placeholder="Pick or type the target place…"
          label="Merge shared editions into place"
          disabled={catalogBusy}
          onPick={(p) =>
            setMergingCatalogPlace({
              city: String(p.attrs.city ?? p.name),
              region: typeof p.attrs.region === 'string' ? p.attrs.region : undefined,
              country: typeof p.attrs.country === 'string' ? p.attrs.country : undefined,
              label: entityLabel(p),
            })
          }
          onCreate={(raw) => {
            const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
            if (!parts[0]) return;
            setMergingCatalogPlace({
              city: parts[0],
              ...(parts.length === 2 ? { region: parts[1] } : {}),
              ...(parts.length >= 3 ? { region: parts[1], country: parts.slice(2).join(', ') } : {}),
              label: raw,
            });
          }}
        />
      )}
    </div>
  );

  const canonicalVenueId = typeof entity.attrs.canonicalVenueId === 'string' ? entity.attrs.canonicalVenueId : undefined;
  const catalogVenueLabel = (v: CatalogVenueOption) => {
    const placePart = [v.city, v.region, v.country].filter(Boolean).join(', ');
    return placePart ? `${v.name} · ${placePart}` : v.name;
  };
  const runCatalogVenueMerge = async () => {
    if (!mergingCatalogVenue || !canonicalVenueId) return;
    setCatalogBusy(true);
    setCatalogNote(null);
    try {
      const res = await canonicalApi.venueMergeApply({ keepId: mergingCatalogVenue.id, dropIds: [canonicalVenueId] });
      setMergingCatalogVenue(null);
      setCatalogVenueQuery('');
      setCatalogNote(
        res.left > 0
          ? `Moved ${res.moved.length} shared edition${res.moved.length === 1 ? '' : 's'} (${res.left} left — merge again to finish).`
          : `Moved ${res.moved.length} shared edition${res.moved.length === 1 ? '' : 's'} into “${mergingCatalogVenue.name}”. Undoable in Shared changes.`,
      );
      setSharedEditionsVersion((v) => v + 1);
      await onCatalogChanged?.();
    } catch (err) {
      setCatalogNote(err instanceof Error ? err.message : 'Could not merge venue.');
    } finally {
      setCatalogBusy(false);
    }
  };

  const catalogVenueMatches = useMemo(() => {
    const q = norm(catalogVenueQuery);
    if (!q || !canonicalVenues?.length) return [];
    return canonicalVenues
      .filter((v) => v.id !== canonicalVenueId && norm(catalogVenueLabel(v)).includes(q))
      .slice(0, 8);
  }, [catalogVenueQuery, canonicalVenues, canonicalVenueId]);

  const sharedVenueMergeSection = canonicalVenueId ? (
    <div className="space-y-1.5">
      <h3 className={sectionTitle}>Merge shared editions into another venue</h3>
      {catalogNote && <p className="rounded-card border border-line bg-surface-2 px-3 py-2 text-xs text-text">{catalogNote}</p>}
      {mergingCatalogVenue ? (
        <div className="space-y-2 rounded-card border border-line bg-accent-tint p-2.5 text-sm text-text">
          <p>
            Move all shared editions at “{entity.name}” into “{catalogVenueLabel(mergingCatalogVenue)}”? Logged and undoable in Shared changes.
          </p>
          <div className="flex gap-2">
            <Button variant="primary" disabled={catalogBusy} onClick={() => void runCatalogVenueMerge()} className="min-h-11 sm:min-h-9">
              {catalogBusy ? <Equalizer size="sm" /> : <GitMerge className="h-3.5 w-3.5" />} Merge editions
            </Button>
            <Button variant="secondary" disabled={catalogBusy} onClick={() => setMergingCatalogVenue(null)} className="min-h-11 sm:min-h-9">
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-1">
          <input
            className={control}
            value={catalogVenueQuery}
            onChange={(e) => setCatalogVenueQuery(e.target.value)}
            placeholder="Pick the target venue…"
            aria-label="Merge shared editions into venue"
            disabled={catalogBusy}
          />
          {catalogVenueMatches.length > 0 && (
            <ul className="rounded-card border border-line bg-surface-1">
              {catalogVenueMatches.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setCatalogVenueQuery('');
                      setMergingCatalogVenue(v);
                    }}
                    className="min-h-11 w-full px-2.5 py-1.5 text-left text-sm text-text hover:bg-surface-2 sm:min-h-9"
                  >
                    {catalogVenueLabel(v)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  ) : null;

  if (isCatalogOnly) {
    return (
      <section className="space-y-5">
        <a
          href={buildManageUrl({ scope: 'mine', kind: entity.kind })}
          onClick={(e) => {
            if (isModifiedClick(e)) return;
            e.preventDefault();
            onBack();
          }}
          className="inline-flex min-h-11 items-center gap-1 text-xs text-text-muted hover:text-text sm:min-h-9"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> All {meta.label.toLowerCase()}
        </a>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate font-display text-2xl font-normal text-text">{entityLabel(entity)}</h2>
            <Pill tone="neutral">Catalog</Pill>
          </div>
          <p className="font-mono text-xs tabular-nums text-text-muted">
            {meta.one} · From Global Editions (no personal events logged here yet)
          </p>
        </div>
        {entity.kind === 'place' && (
          <div className="space-y-3">
            <Button
              variant="secondary"
              disabled={creatingPlace || catalogBusy}
              onClick={async () => {
                const { id, entry } = await createPlace(entityLabel(entity), { reuseExistingOnConflict: true });
                if (entry) await onChanged(entry, false);
                onOpen(id);
              }}
              className="min-h-11 sm:min-h-9"
            >
              {creatingPlace ? <Equalizer size="sm" /> : <Plus className="h-3.5 w-3.5" />} Add to my Places
            </Button>
            {sharedPlaceMergeSection}
          </div>
        )}
        {entity.kind === 'venue' && isOwner && !isSampleMode() && <SharedVenueFormat venueName={entity.name} />}
        {entity.kind === 'venue' && isOwner && !isSampleMode() && sharedVenueMergeSection}
        {isOwner && !isSampleMode() && (entity.kind === 'venue' || entity.kind === 'place') && (
          <SharedEditions key={sharedEditionsVersion} entity={entity} />
        )}
      </section>
    );
  }
  const tableQuery =
    entity.kind === 'artist'
      ? `artist=${encodeURIComponent(entity.nameNormalized)}`
      : entity.kind === 'venue'
        ? `venue=${encodeURIComponent(entity.name)}`
        : entity.kind === 'series'
          ? `series=${encodeURIComponent(entity.name)}`
          : entity.kind === 'person'
            ? `with=${encodeURIComponent(entity.name)}`
            : null;

  return (
    <section className="space-y-5">
      <a
        href={buildManageUrl({ scope: 'mine', kind: entity.kind })}
        onClick={(e) => {
          if (isModifiedClick(e)) return;
          e.preventDefault();
          onBack();
        }}
        className="inline-flex min-h-11 items-center gap-1 text-xs text-text-muted hover:text-text sm:min-h-9"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> All {meta.label.toLowerCase()}
      </a>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate font-display text-2xl font-normal text-text">{entityLabel(entity)}</h2>
          <p className="font-mono text-xs tabular-nums text-text-muted">
            {meta.one}
            {entity.kind !== 'organization' && ` · ${wentCount} event${wentCount === 1 ? '' : 's'}`}
          </p>
        </div>
        {tableQuery && events.length > 0 && (
          <button onClick={() => onOpenTable(tableQuery)} className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-control px-1.5 text-xs text-text-muted hover:text-accent sm:min-h-9">
            <Table2 className="h-3.5 w-3.5" /> In the Table
          </button>
        )}
      </div>

      {problem && (
        <div className="space-y-2 rounded-card border border-line bg-bad-soft p-2.5 text-sm text-text">
          <p>{problem.message}</p>
          {problem.with && (
            <Button variant="secondary" onClick={() => setMerging(byId.get(problem.with!.id) ?? null)} className="min-h-11 shrink-0 sm:min-h-9">
              <GitMerge className="h-3.5 w-3.5" /> Merge into “{problem.with.name}”
            </Button>
          )}
        </div>
      )}

      {entity.kind === 'person' && <PersonDetails entity={entity} events={events.length} busy={busy} run={run} />}

      <div className={`space-y-1.5 ${entity.kind === 'person' ? 'hidden' : ''}`}>
        <h3 className={sectionTitle}>{entity.kind === 'place' ? 'City' : 'Name'}</h3>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (renamed) void run('rename', () => entitiesApi.rename(entity.id, name.trim()));
          }}
        >
          {entity.kind === 'venue' ? (
            <div className="min-w-0 flex-1">
              <SuggestInput
                className={control}
                value={name}
                suggestions={venueNames}
                aria-label="Name"
                onChange={(e) => setName(e.target.value)}
                onPick={(v) => setName(v)}
              />
            </div>
          ) : (
            <input className={control} value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" />
          )}
          <Button type="submit" variant="primary" disabled={!renamed || Boolean(busy)} className="min-h-11 shrink-0 sm:min-h-9">
            {busy === 'rename' && <Equalizer size="sm" />} Rename everywhere
          </Button>
        </form>
        {renamed && entity.kind !== 'organization' && (
          <p className="text-xs text-text-muted">
            Changes it on {events.length} event{events.length === 1 ? '' : 's'}
            {entity.kind !== 'place' && <>; “{current}” is kept as an AKA</>}.
          </p>
        )}
      </div>

      {entity.kind !== 'place' && (
        <div className="space-y-1.5">
          <h3 className={sectionTitle}>Also known as</h3>
          {akas.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {akas.map((a) => (
                <li key={a} className="inline-flex items-center gap-1 rounded-full border border-transparent bg-neutral-soft px-2 py-0.5 text-xs text-text-muted">
                  {a}
                  <button
                    onClick={() => void run(`aka:${a}`, () => entitiesApi.removeAlias(entity.id, a))}
                    disabled={Boolean(busy)}
                    className="text-text-muted hover:text-bad"
                    aria-label={`Remove AKA ${a}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (aka.trim()) void run('aka', () => entitiesApi.addAlias(entity.id, aka.trim()), () => setAka(''));
            }}
          >
            <input className={control} value={aka} onChange={(e) => setAka(e.target.value)} placeholder="Another name or spelling" aria-label="Add an AKA" />
            <Button type="submit" variant="secondary" disabled={!aka.trim() || Boolean(busy)} className="min-h-11 shrink-0 sm:min-h-9">
              <Plus className="h-3.5 w-3.5" /> Add
            </Button>
          </form>
          <p className="text-xs text-text-muted">Typed on an event, an AKA is found as this {meta.one}.</p>
        </div>
      )}

      {entity.kind === 'artist' && (
        <ArtistGenresEditor
          actKey={
            events.flatMap((e) => e.seen).find((s) => s.artistId === entity.id || s.key === entity.nameNormalized)?.key ??
            entity.nameNormalized
          }
        />
      )}

      {entity.kind === 'artist' && artistCollabs.length > 0 && (
        <div className="space-y-2">
          <h3 className={sectionTitle}>Collaborative Projects</h3>
          <div className="space-y-1.5">
            {artistCollabs.map((c) => {
              const otherPartners = c.partners.filter((p) => normalizeName(p) !== entity.nameNormalized);
              return (
                <div
                  key={c.aliasNormalized}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-line bg-surface-1 p-2.5"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-text">{c.alias}</span>
                      <Pill tone="accent">Collaboration</Pill>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
                      <span>with</span>
                      {otherPartners.map((partner) => {
                        const partnerEntity = data.entities.find(
                          (e) => e.kind === 'artist' && !e.mergedIntoId && e.nameNormalized === normalizeName(partner),
                        );
                        return partnerEntity ? (
                          <RecordLink href={entityUrl(partnerEntity.kind, partnerEntity.id)}
                            key={partner}
                            onOpen={() => onOpen(partnerEntity.id)}
                            className="inline-flex text-accent hover:underline"
                          >
                            <Pill tone="neutral">{partner}</Pill>
                          </RecordLink>
                        ) : (
                          <Pill key={partner} tone="neutral">{partner}</Pill>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {entity.kind === 'venue' && (
        <div className="space-y-1.5">
          <h3 className={sectionTitle}>Place</h3>
          {place && byId.get(place.toId) ? (
            <p className="flex items-center gap-2 text-sm text-text">
              <RecordLink href={entityUrl(byId.get(place.toId)!.kind, place.toId)} onOpen={() => onOpen(place.toId)} className="hover:text-accent">
                {entityLabel(byId.get(place.toId)!)}
              </RecordLink>
              <button
                onClick={() => void link(byId.get(place.toId)!, 'in', false)}
                disabled={Boolean(busy)}
                className="text-text-muted hover:text-bad"
                aria-label="Remove the place"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </p>
          ) : (
            <p className="text-xs text-text-muted">Not set.</p>
          )}
          <PlacePicker
            places={live('place')}
            placeholder={place ? 'Move to another place…' : 'Find or add a city…'}
            label="Pick a place"
            disabled={Boolean(busy) || creatingPlace}
            onPick={(p) => void link(p, 'in', true)}
            onCreate={(raw) => void createAndLinkPlace(raw)}
          />
        </div>
      )}

      {entity.kind === 'venue' && isOwner && !isSampleMode() && <SharedVenueFormat venueName={entity.name} />}

      {(entity.kind === 'artist' || entity.kind === 'person' || entity.kind === 'series') && (
        <Insights entity={entity} data={data} events={events} allEvents={allEvents} busy={busy} onOpen={onOpen} onOpenEvent={onOpenEvent} link={link} />
      )}

      {LABELLED.includes(entity.kind) && (
        <Labels entity={entity} data={data} events={events} busy={busy} onOpen={onOpen} link={(l, add) => link(l, 'has_label', add)} />
      )}

      {entity.kind === 'label' && (
        <div className="space-y-1.5">
          <h3 className={sectionTitle}>On</h3>
          {labelled.length ? (
            <ul className="flex flex-wrap gap-1.5">
              {labelled.map((r) => (
                <li key={r.id}>
                  <RecordLink href={entityUrl(r.kind, r.id)} onOpen={() => onOpen(r.id)} className="rounded-full border border-transparent bg-neutral-soft px-2 py-0.5 text-xs text-text-muted hover:bg-accent-tint">
                    {r.name} <span className="text-text-muted">{r.kind}</span>
                  </RecordLink>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-text-muted">Not on any venue or series yet. Add it from a venue's or series' page.</p>
          )}
        </div>
      )}

      {attrFields(entity.kind).length > 0 && entity.kind !== 'person' && <Details key={entity.updatedAt} entity={entity} busy={busy} run={run} />}

      {entity.kind === 'place' && venuesHere.length > 0 && (
        <div className="space-y-1.5">
          <h3 className={sectionTitle}>Venues here</h3>
          <ul className="flex flex-wrap gap-1.5">
            {venuesHere.map((v) => (
              <li key={v.id}>
                <RecordLink href={entityUrl(v.kind, v.id)} onOpen={() => onOpen(v.id)} className="rounded-full border border-transparent bg-neutral-soft px-2 py-0.5 text-xs text-text-muted hover:bg-accent-tint">
                  {v.name}
                </RecordLink>
              </li>
            ))}
          </ul>
        </div>
      )}

      {entity.kind === 'series' && (
        <div className="space-y-1.5">
          <h3 className={sectionTitle}>Hosted by</h3>
          {hosts.length ? (
            <ul className="flex flex-wrap gap-1.5">
              {hosts.map((o) => (
                <li key={o.id} className="inline-flex items-center gap-1 rounded-full border border-transparent bg-neutral-soft px-2 py-0.5 text-xs text-text-muted">
                  <RecordLink href={entityUrl(o.kind, o.id)} onOpen={() => onOpen(o.id)} className="hover:text-accent">
                    {o.name}
                  </RecordLink>
                  <button
                    onClick={() => void link(o, 'hosted_by', false)}
                    disabled={Boolean(busy)}
                    className="text-text-muted hover:text-bad"
                    aria-label={`Remove host ${o.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-text-muted">Not set. Add organizations in the Organizations list first.</p>
          )}
          <Picker
            options={live('organization').filter((o) => !hosts.includes(o))}
            placeholder="Find an organization…"
            label="Add a host"
            onPick={(o) => void link(o, 'hosted_by', true)}
          />
        </div>
      )}

      {entity.kind === 'organization' && (
        <div className="space-y-1.5">
          <h3 className={sectionTitle}>Hosts</h3>
          {hosted.length ? (
            <ul className="flex flex-wrap gap-1.5">
              {hosted.map((s) => (
                <li key={s.id}>
                  <RecordLink href={entityUrl(s.kind, s.id)} onOpen={() => onOpen(s.id)} className="rounded-full border border-transparent bg-neutral-soft px-2 py-0.5 text-xs text-text-muted hover:bg-accent-tint">
                    {s.name}
                  </RecordLink>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-text-muted">No series yet. Open a series and add this organization under Hosted by.</p>
          )}
        </div>
      )}

      <div className="space-y-1.5">
        <h3 className={sectionTitle}>Merge</h3>
        {catalogNote && entity.kind === 'venue' && (
          <p className="rounded-card border border-line bg-surface-2 px-3 py-2 text-xs text-text">{catalogNote}</p>
        )}
        {duplicates.length > 0 && (
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-warn">
            Looks like:
            {duplicates.map((d) => (
              <button key={d.id} onClick={() => setMerging(d)} className="rounded-full bg-warn-soft px-2 py-0.5 text-text hover:bg-row-hover">
                {entityLabel(d)}
              </button>
            ))}
          </p>
        )}
        {merging ? (
          <div className="space-y-2 rounded-card border border-line bg-accent-tint p-2.5 text-sm text-text">
            <p>
              Merge “{entityLabel(entity)}” into “{entityLabel(merging)}”? Its {events.length} event{events.length === 1 ? '' : 's'} will show “
              {entityLabel(merging)}”{entity.kind !== 'place' && <>, and “{entity.name}” becomes an AKA</>}. You can undo it.
            </p>
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => void merge(merging)} disabled={Boolean(busy)} className="min-h-11 shrink-0 sm:min-h-9">
                {busy === 'merge' ? <Equalizer size="sm" /> : <GitMerge className="h-3.5 w-3.5" />} Merge
              </Button>
              <Button variant="secondary" onClick={() => setMerging(null)} className="min-h-11 shrink-0 sm:min-h-9">
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Picker
            options={
              entity.kind === 'venue' && isOwner && !isSampleMode()
                ? [...live('venue').filter((e) => e.id !== entity.id), ...(catalogVenues ?? []).filter((e) => e.id !== entity.id)]
                : live(entity.kind).filter((e) => e.id !== entity.id)
            }
            placeholder={`The ${meta.one} this is the same as…`}
            label="Merge into"
            onPick={setMerging}
          />
        )}
      </div>

      {entity.kind !== 'organization' && (
        <div className="space-y-1.5">
          <h3 className={sectionTitle}>Events</h3>
          {sorted.length ? (
            <Ledger>
              {sorted.map((e) => (
                <Ledger.Row key={e.id} edge="none" onOpen={() => onOpenEvent(e.id)} className="min-h-11 px-3 py-2 text-sm sm:min-h-9">
                  <span className="w-28 shrink-0 font-mono text-xs tabular-nums text-text-muted">{whenLabel(e) ?? 'Date unknown'}</span>
                  <span className="min-w-0 truncate text-text">
                    <EventTitle event={e} />
                    {e.venue && entity.kind !== 'venue' && <span className="text-text-muted"> · {e.venue}</span>}
                  </span>
                </Ledger.Row>
              ))}
            </Ledger>
          ) : (
            <p className="text-xs text-text-muted">No events point at it now.</p>
          )}
        </div>
      )}

      {isOwner && !isSampleMode() && entity.kind === 'place' && sharedPlaceMergeSection}

      {isOwner && !isSampleMode() && (entity.kind === 'venue' || entity.kind === 'place' || entity.kind === 'artist' || entity.kind === 'series') && (
        <SharedEditions key={sharedEditionsVersion} entity={entity} />
      )}
    </section>
  );
};

// A person's first and last name and your note. Saving a new name renames
// them on every event, keeping the old name as an AKA.
const PersonDetails: React.FC<{
  entity: Entity;
  events: number;
  busy: string | null;
  run: (what: string, fn: () => Promise<HistoryEntry>) => Promise<void>;
}> = ({ entity, events, busy, run }) => {
  const parts = personParts(entity.name, entity.attrs);
  const savedNote = typeof entity.attrs.note === 'string' ? entity.attrs.note : '';
  const [first, setFirst] = useState(parts.first);
  const [last, setLast] = useState(parts.last ?? '');
  const [note, setNote] = useState(savedNote);
  const name = [first.trim(), last.trim()].filter(Boolean).join(' ').replace(/\s+/g, ' ');
  const set = typeof entity.attrs.first === 'string';
  const changed = !set || name !== entity.name || note.trim() !== savedNote;
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (first.trim() && changed) void run('person', () => entitiesApi.updatePerson(entity.id, { first, last, note }));
      }}
    >
      <h3 className={sectionTitle}>Name</h3>
      <div className="grid grid-cols-2 gap-2">
        <input className={control} value={first} onChange={(e) => setFirst(e.target.value)} placeholder="First name" aria-label="First name" />
        <input className={control} value={last} onChange={(e) => setLast(e.target.value)} placeholder="Last name (optional)" aria-label="Last name" />
      </div>
      <textarea
        className={`${control} min-h-[4rem]`}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={2000}
        placeholder="A note about them (how you met, what they like)"
        aria-label="Note"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={!first.trim() || !changed || Boolean(busy)} className="min-h-11 shrink-0 sm:min-h-9">
          {busy === 'person' && <Equalizer size="sm" />} Save
        </Button>
        {name && name !== entity.name && (
          <p className="text-xs text-text-muted">
            Shows as “{name}” on {events} event{events === 1 ? '' : 's'}; “{entity.name}” is kept as an AKA.
          </p>
        )}
      </div>
    </form>
  );
};

// A record's details in your words (attrs.ts lists them per kind).
const Details: React.FC<{
  entity: Entity;
  busy: string | null;
  run: (what: string, fn: () => Promise<HistoryEntry>) => Promise<void>;
}> = ({ entity, busy, run }) => {
  const fields = attrFields(entity.kind);
  const saved = (key: string) => (typeof entity.attrs[key] === 'string' ? (entity.attrs[key] as string) : '');
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, saved(f.key)])));
  const changed = fields.some((f) => values[f.key].trim() !== saved(f.key));
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) void run('details', () => entitiesApi.updateAttrs(entity.id, values));
      }}
    >
      <h3 className={sectionTitle}>Details</h3>
      {fields.map((f) => (
        <label key={f.key} className="block space-y-1">
          <span className="text-xs text-text-muted">{f.label}</span>
          {f.multiline ? (
            <textarea
              className={`${control} min-h-[4rem]`}
              value={values[f.key]}
              maxLength={f.max}
              placeholder={f.placeholder}
              onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
            />
          ) : (
            <input
              className={control}
              value={values[f.key]}
              maxLength={f.max}
              placeholder={f.placeholder}
              onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
            />
          )}
        </label>
      ))}
      <Button type="submit" variant="primary" disabled={!changed || Boolean(busy)} className="min-h-11 shrink-0 sm:min-h-9">
        {busy === 'details' && <Equalizer size="sm" />} Save details
      </Button>
    </form>
  );
};

// A venue's or series' labels, picked from your list: one per group, the
// groups other records of this kind use offered as gaps, and labels the
// linked series or venues have offered in one tap.
const Labels: React.FC<{
  entity: Entity;
  data: ManageData;
  events: LoggedEvent[];
  busy: string | null;
  onOpen: (id: string) => void;
  link: (label: Entity, add: boolean) => Promise<void>;
}> = ({ entity, data, events, busy, onOpen, link }) => {
  const byId = new Map(data.entities.map((e) => [e.id, e]));
  const mine = data.links
    .filter((l) => l.fromId === entity.id && l.role === 'has_label')
    .map((l) => byId.get(l.toId))
    .filter((l): l is Entity => Boolean(l));
  const all = data.entities.filter((e) => e.kind === 'label' && !e.mergedIntoId);
  const input = { entities: data.entities, links: data.links, events };
  const gaps = categoryGaps(input).filter((g) => g.kind === entity.kind && g.missing.some((m) => m.id === entity.id));
  const offers = linkedSuggestions(input).filter((o) => o.recordId === entity.id);
  const group = (l: Entity) => (typeof l.attrs.group === 'string' ? l.attrs.group : '');
  return (
    <div className="space-y-1.5">
      <h3 className={sectionTitle}>Labels</h3>
      {mine.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {mine.map((l) => (
            <li key={l.id} className="inline-flex items-center gap-1 rounded-full border border-transparent bg-neutral-soft px-2 py-0.5 text-xs text-text-muted">
              <RecordLink href={entityUrl(l.kind, l.id)} onOpen={() => onOpen(l.id)} className="hover:text-accent" title={group(l) || undefined}>
                {l.name}
              </RecordLink>
              <button onClick={() => void link(l, false)} disabled={Boolean(busy)} className="text-text-muted hover:text-bad" aria-label={`Remove label ${l.name}`}>
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {offers.map((o) => {
        const label = byId.get(o.labelId);
        const because = byId.get(o.becauseId);
        if (!label || !because) return null;
        return (
          <p key={o.labelId} className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
            <Sparkles className="h-3.5 w-3.5 text-accent" />
            {because.name} is {label.name}.
            <button onClick={() => void link(label, true)} disabled={Boolean(busy)} className="rounded-full bg-accent-tint px-2 py-0.5 text-text hover:bg-row-hover">
              Add {label.name}
            </button>
          </p>
        );
      })}
      {gaps.map((g) => (
        <p key={g.group} className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
          Set {g.group.toLowerCase()}:
          {g.labels.map((l) => (
            <button key={l.id} onClick={() => void link(l, true)} disabled={Boolean(busy)} className="rounded-full bg-neutral-soft px-2 py-0.5 text-text hover:bg-accent-tint">
              {l.name}
            </button>
          ))}
        </p>
      ))}
      {all.length ? (
        <Picker options={all.filter((l) => !mine.includes(l))} placeholder="Add a label…" label="Add a label" onPick={(l) => void link(l, true)} />
      ) : (
        <p className="text-xs text-text-muted">No labels yet. Add them in the Labels list (for example Indoor and Outdoor, group Indoor/Outdoor).</p>
      )}
    </div>
  );
};

const dayLabel = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });

// Worked out from the events you went to (src/services/insights.ts): for an
// artist the gap since you last saw them and your longest wait, and who
// introduced you; for a person your shows together, the first, the acts you
// saw only with them, and who they introduced you to; for a series the
// editions you went to and your streaks.
const Insights: React.FC<{
  entity: Entity;
  data: ManageData;
  events: LoggedEvent[];
  allEvents: LoggedEvent[];
  busy: string | null;
  onOpen: (id: string) => void;
  onOpenEvent: (id: string) => void;
  link: (to: Entity, role: LinkRole, add: boolean) => Promise<void>;
}> = ({ entity, data, events, allEvents, busy, onOpen, onOpenEvent, link }) => {
  const today = new Date().toISOString().slice(0, 10);
  const [genreData, setGenreData] = useState<Pick<GenresList, 'genres' | 'vocabulary' | 'map'> | null>(null);
  useEffect(() => {
    if (entity.kind !== 'person') return;
    let live = true;
    genresApi
      .list()
      .then((r) => {
        if (live) setGenreData({ genres: r.genres, vocabulary: r.vocabulary, map: r.map });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [entity.kind, entity.id]);
  const byArtist = useMemo(
    () => (genreData ? genresByArtist(genreData.genres, genreData.vocabulary, genreData.map) : new Map()),
    [genreData],
  );
  const byId = new Map(data.entities.map((e) => [e.id, e]));
  const went = wentTo(events, today);
  const chipClass = 'inline-flex items-center gap-1 rounded-full border border-transparent bg-neutral-soft px-2 py-0.5 text-xs text-text-muted';
  const lines: React.ReactNode[] = [];

  if (entity.kind === 'artist') {
    const g = artistGaps(went, today);
    if (g.sinceLast !== undefined) lines.push(<>Last seen {g.sinceLast === 0 ? 'today' : `${spanLabel(g.sinceLast)} ago`} ({dayLabel(g.lastDate!)}).</>);
    if (g.longest) lines.push(<>Longest wait between shows: {spanLabel(g.longest.days)} ({dayLabel(g.longest.from)} to {dayLabel(g.longest.to)}).</>);
    if (g.dated && g.dated < g.total) lines.push(<span className="text-text-muted">Based on the {g.dated} of {g.total} events dated to the day.</span>);
    const by = data.links.filter((l) => l.toId === entity.id && l.role === 'introduced_me_to').map((l) => byId.get(l.fromId)).filter((p): p is Entity => Boolean(p));
    if (by.length)
      lines.push(
        <span className="flex flex-wrap items-center gap-1.5">
          Introduced by
          {by.map((p) => (
            <RecordLink href={entityUrl(p.kind, p.id)} key={p.id} onOpen={() => onOpen(p.id)} className={`${chipClass} hover:text-accent`}>
              {p.name}
            </RecordLink>
          ))}
        </span>,
      );
  }

  if (entity.kind === 'series') {
    const s = seriesStreak(went, entity.id);
    if (s.years.length) lines.push(<>Editions you went to: {s.years.join(', ')}.</>);
    if (s.longest && s.longest.length > 1) lines.push(<>Longest streak: {s.longest.length} years in a row ({s.longest.from} to {s.longest.to}).</>);
    if (s.latest && s.longest && s.latest !== s.longest && s.latest.length > 1) lines.push(<>Latest run: {s.latest.length} years ({s.latest.from} to {s.latest.to}).</>);
  }

  let introduced: Entity[] = [];
  if (entity.kind === 'person') {
    const p = personInsights(wentTo(allEvents, today), entity.id);
    if (p.together) lines.push(<>{p.together} show{p.together === 1 ? '' : 's'} together.</>);
    const sharedGenres = personGenreGroups(wentTo(allEvents, today), entity.id, byArtist);
    if (sharedGenres.length > 0) {
      lines.push(<>Your genres together: {sharedGenres.map((g) => g.toLowerCase()).join(', ')}</>);
    }
    if (p.first)
      lines.push(
        <>
          First show together:{' '}
          <button onClick={() => onOpenEvent(p.first!.id)} className="text-text hover:text-accent">
            <EventTitle event={p.first} />
          </button>{' '}
          <span className="font-mono tabular-nums text-text-muted">{whenLabel(p.first)}</span>
        </>,
      );
    if (p.onlyWith.length)
      lines.push(
        <span className="flex flex-wrap items-center gap-1.5">
          Seen only with them:
          {p.onlyWith.slice(0, 12).map((a) => (
            <span key={a.key} className={chipClass}>
              {a.name}
              {a.times > 1 && <span className="font-mono tabular-nums text-text-muted">×{a.times}</span>}
            </span>
          ))}
          {p.onlyWith.length > 12 && <span className="font-mono text-xs tabular-nums text-text-muted">+{p.onlyWith.length - 12}</span>}
        </span>,
      );
    introduced = data.links
      .filter((l) => l.fromId === entity.id && l.role === 'introduced_me_to')
      .map((l) => byId.get(l.toId))
      .filter((a): a is Entity => Boolean(a));
  }

  const artists = data.entities.filter((e) => e.kind === 'artist' && !e.mergedIntoId && !introduced.includes(e));
  if (!lines.length && entity.kind !== 'person') return null;
  return (
    <div className="space-y-1.5">
      <h3 className={sectionTitle}>Insights</h3>
      {lines.length ? (
        <ul className="space-y-1 text-sm text-text-muted">
          {lines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-text-muted">Nothing yet: insights come from the events you went to.</p>
      )}
      {entity.kind === 'person' && (
        <div className="space-y-1.5 pt-1">
          <p className="text-xs text-text-muted">Introduced you to</p>
          {introduced.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {introduced.map((a) => (
                <li key={a.id} className={chipClass}>
                  <RecordLink href={entityUrl(a.kind, a.id)} onOpen={() => onOpen(a.id)} className="hover:text-accent">
                    {a.name}
                  </RecordLink>
                  <button
                    onClick={() => void link(a, 'introduced_me_to', false)}
                    disabled={Boolean(busy)}
                    className="text-text-muted hover:text-bad"
                    aria-label={`Remove ${a.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Picker options={artists} placeholder="An artist they got you into…" label="Add an artist they introduced" onPick={(a) => void link(a, 'introduced_me_to', true)} />
        </div>
      )}
    </div>
  );
};

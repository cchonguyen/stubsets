import React, { useEffect, useState } from 'react';
import { ArrowRight, GitMerge, MapPin, Sparkles, Tag } from 'lucide-react';
import { entitiesApi, eventsApi, fetchPortraitHealth, LoggedEvent, type PortraitHealthCounts } from '../services/lineupApi';
import type { Entity, HistoryEntry } from '../server/entities/types';
import { entityLabel, KINDS, ManageData } from './ManageView';
import { categoryGaps, linkedSuggestions, placeOfferVenues, rareLabels, recentAutoLinks, venuesWithoutPlace } from '../services/dataHealth';
import { Equalizer } from './ui/Equalizer';
import { HintPill } from './ui/HintPill';
import { Ledger } from './ui/Ledger';
import { Notice } from './ui/Notice';
import { SeriesHealth } from './SeriesHealth';
import { EditionDuplicates } from './EditionDuplicates';
import { SetNotesHealth } from './SetNotesHealth';
import { VenueTies } from './VenueTies';
import { HealthSection, healthChip } from './manage/HealthSection';
import { useIsOwner } from './MeContext';

// Data health in the Manage tab: what needs your call to keep records from
// drifting. Checks are grouped into Shared catalog (owner only) and My log,
// with a top summary bar and zero-issue checks tucked into "All clear".
// Nothing here changes on its own; every change can be undone from History.

interface DataHealthProps {
  data: ManageData;
  events: LoggedEvent[];
  counts: Map<string, LoggedEvent[]>; // events per record
  onOpen: (id: string) => void;
  onChanged: (entry: HistoryEntry, eventsToo?: boolean) => Promise<void>;
  onOpenPortraitIssues?: (filter: 'failed' | 'missing') => void;
}

type VenuePlaces = Awaited<ReturnType<typeof entitiesApi.health>>['venuePlaces'];

const groupHeading = 'text-[11px] font-bold uppercase tracking-wider text-text-muted';
const filterPill = (active: boolean) =>
  `min-h-11 rounded-full border px-2.5 py-0.5 text-xs sm:min-h-9 ${
    active ? 'border-transparent bg-accent-tint text-text' : 'border-transparent bg-neutral-soft text-text-muted hover:text-text'
  }`;

export const DataHealth: React.FC<DataHealthProps> = ({ data, events, counts, onOpen, onChanged, onOpenPortraitIssues }) => {
  const isOwner = useIsOwner();
  const [venues, setVenues] = useState<VenuePlaces | null>(null);
  const [portraitHealth, setPortraitHealth] = useState<PortraitHealthCounts | null>(null);
  const [ownerCounts, setOwnerCounts] = useState<Record<string, number | null>>({
    series: null,
    editions: null,
    venueTies: null,
    setNotes: null,
  });
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [merging, setMerging] = useState<{ from: Entity; into: Entity } | null>(null);
  const [unlinked, setUnlinked] = useState<Set<string>>(() => new Set());
  const byId = new Map(data.entities.map((e) => [e.id, e]));
  const n = (id: string) => counts.get(id)?.length ?? 0;

  const load = () =>
    entitiesApi
      .health()
      .then((h) => setVenues(h.venuePlaces))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
  }, [data]);

  useEffect(() => {
    if (!isOwner) return;
    let cancelled = false;
    fetchPortraitHealth()
      .then((h) => {
        if (!cancelled) setPortraitHealth(h);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isOwner]);

  const setOwnerCount = (key: string) => (count: number | null) =>
    setOwnerCounts((prev) => (prev[key] === count ? prev : { ...prev, [key]: count }));

  const run = async (what: string, fn: () => Promise<HistoryEntry | null>, done?: (entry: HistoryEntry | null) => void) => {
    setBusy(what);
    setError(null);
    try {
      const entry = await fn();
      if (entry) await onChanged(entry, true);
      done?.(entry);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  // Look-alike groups with every record still live, most used first.
  const groups = data.duplicates
    .map((g) => g.map((id) => byId.get(id)).filter((e): e is Entity => Boolean(e && !e.mergedIntoId)))
    .filter((g) => g.length > 1)
    .map((g) => [...g].sort((a, b) => n(b.id) - n(a.id) || entityLabel(a).localeCompare(entityLabel(b))));
  const input = { entities: data.entities, links: data.links, events };
  const gaps = categoryGaps(input);
  const offers = linkedSuggestions(input);
  const rare = rareLabels(input);
  const unplaced = venuesWithoutPlace(input);
  const offered = placeOfferVenues(data.entities);
  const label = (kind: string, count: number) => `${count} ${KINDS.find((k) => k.kind === kind)?.[count === 1 ? 'one' : 'label'].toLowerCase() ?? kind}`;
  const addLabel = (recordId: string, labelId: string) =>
    void run(`label:${recordId}:${labelId}`, () => entitiesApi.link(recordId, labelId, 'has_label'));
  const autoLinked = recentAutoLinks(events, new Date()).filter((e) => !unlinked.has(e.id));
  const unlink = async (id: string) => {
    setBusy(`unlink:${id}`);
    setError(null);
    try {
      await eventsApi.unlink(id);
      setUnlinked((prev) => new Set(prev).add(id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const disagree = (venues ?? []).filter((v) => byId.get(v.venueId) && !byId.get(v.venueId)!.mergedIntoId);
  const unplacedOnly = unplaced.filter((v) => !disagree.some((d) => d.venueId === v.id));
  const portraitIssues = portraitHealth ? portraitHealth.failed + portraitHealth.unfetched + portraitHealth.missing : null;
  const gapCount = gaps.reduce((sum, g) => sum + g.missing.length, 0);

  // Build summary counts for the top bar and the "All clear" row.
  const summaryItems: Array<{ label: string; count: number | null; group: 'catalog' | 'mine' }> = [
    ...(isOwner
      ? [
          { label: 'Shared series', count: ownerCounts.series, group: 'catalog' as const },
          { label: 'Editions stored twice', count: ownerCounts.editions, group: 'catalog' as const },
          { label: 'Untied venues', count: ownerCounts.venueTies, group: 'catalog' as const },
          { label: 'Set notes', count: ownerCounts.setNotes, group: 'catalog' as const },
          { label: 'Artist portraits', count: portraitIssues, group: 'catalog' as const },
        ]
      : []),
    { label: 'Linked automatically', count: autoLinked.length, group: 'mine' },
    { label: 'Disagreeing venue cities', count: venues ? disagree.length : null, group: 'mine' },
    { label: 'Look-alikes', count: groups.length, group: 'mine' },
    { label: 'Missing labels', count: gapCount, group: 'mine' },
    { label: 'Offered labels', count: offers.length, group: 'mine' },
    { label: 'Rare labels', count: rare.length, group: 'mine' },
    { label: 'Other cities', count: offered.length, group: 'mine' },
    { label: 'Venues with no place', count: unplacedOnly.length, group: 'mine' },
  ];

  const totalNeeds = summaryItems.reduce((sum, item) => sum + (item.count && item.count > 0 ? 1 : 0), 0);
  const checking = summaryItems.filter((item) => item.count === null).length;
  const clearItems = summaryItems.filter((item) => item.count === 0);
  const catalogHasActive =
    isOwner &&
    (ownerCounts.series !== 0 ||
      ownerCounts.editions !== 0 ||
      ownerCounts.venueTies !== 0 ||
      ownerCounts.setNotes !== 0 ||
      (portraitIssues !== null && portraitIssues > 0));
  const mineHasActive =
    autoLinked.length > 0 ||
    venues === null ||
    disagree.length > 0 ||
    groups.length > 0 ||
    gapCount > 0 ||
    offers.length > 0 ||
    rare.length > 0 ||
    offered.length > 0 ||
    unplacedOnly.length > 0;
  const hideEmpty = !showAll;

  return (
    <section className="space-y-5">
      <div className="space-y-2.5 rounded-card border border-line bg-surface-1 p-3">
        <p className="text-xs text-text-muted">
          Things that need your call to keep names consistent. Nothing here changes on its own, and every change can be undone from History.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {checking > 0 ? (
            <HintPill tone="busy">
              <span className="inline-flex items-center gap-1.5">
                <Equalizer size="sm" /> Checking {checking}
              </span>
            </HintPill>
          ) : null}
          {totalNeeds > 0 ? (
            <HintPill tone="needs">
              {totalNeeds} check{totalNeeds === 1 ? '' : 's'} need attention
            </HintPill>
          ) : checking === 0 ? (
            <HintPill tone="done">Everything looks clean</HintPill>
          ) : null}
          {clearItems.length > 0 && (
            <HintPill tone="info">{clearItems.length} all clear</HintPill>
          )}
          <div className="ml-auto flex gap-1.5" role="group" aria-label="Filter health checks">
            <button type="button" aria-pressed={!showAll} onClick={() => setShowAll(false)} className={filterPill(!showAll)}>
              Needs attention
            </button>
            <button type="button" aria-pressed={showAll} onClick={() => setShowAll(true)} className={filterPill(showAll)}>
              Show all
            </button>
          </div>
        </div>
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      {isOwner && (
        <div className={showAll || catalogHasActive ? 'space-y-2.5' : 'hidden'}>
          <h3 className={groupHeading}>Shared catalog</h3>
          <SeriesHealth onCount={setOwnerCount('series')} hideWhenEmpty={hideEmpty} />
          <EditionDuplicates onCount={setOwnerCount('editions')} hideWhenEmpty={hideEmpty} />
          <VenueTies onCount={setOwnerCount('venueTies')} hideWhenEmpty={hideEmpty} />
          <SetNotesHealth onCount={setOwnerCount('setNotes')} hideWhenEmpty={hideEmpty} />
          {portraitHealth && (showAll || (portraitIssues ?? 0) > 0) && (
            <HealthSection
              id="health-portraits"
              title="Artist portraits"
              count={portraitIssues}
              hideWhenEmpty={hideEmpty}
              emptyText="All artist portraits are ready."
            >
              <p className="font-mono text-xs tabular-nums text-text-muted">
                {portraitHealth.ready} ready · {portraitHealth.unfetched} unfetched · {portraitHealth.missing} missing ·{' '}
                {portraitHealth.failed} failed · {portraitHealth.manual} manual · {portraitHealth.suppressed} suppressed
              </p>
              <div className="flex flex-wrap gap-1.5">
                {portraitHealth.failed > 0 && onOpenPortraitIssues && (
                  <button type="button" onClick={() => onOpenPortraitIssues('failed')} className={healthChip}>
                    Review failed ({portraitHealth.failed}) <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
                {(portraitHealth.unfetched > 0 || portraitHealth.missing > 0) && onOpenPortraitIssues && (
                  <button type="button" onClick={() => onOpenPortraitIssues('missing')} className={healthChip}>
                    Review missing ({portraitHealth.unfetched + portraitHealth.missing}){' '}
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            </HealthSection>
          )}
        </div>
      )}

      {(showAll || mineHasActive) && (
        <div className="space-y-2.5">
          <h3 className={groupHeading}>My log</h3>

          <HealthSection
            id="health-auto-links"
            title="Linked automatically"
            description="These events had the same date, name and venue as one shared edition, so they were linked to it. What you typed still shows. Unlink one to keep it on its own; it will not be linked again."
            count={autoLinked.length}
            hideWhenEmpty={hideEmpty}
            emptyText="No recent automatic links."
          >
            <Ledger bare>
              {autoLinked.map((e) => (
                <Ledger.Row key={e.id} className="flex flex-wrap items-center gap-2 p-2 text-sm">
                  <span className="text-text">{e.name}</span>
                  <span className="font-mono text-xs tabular-nums text-text-muted">{e.startDate}</span>
                  <button onClick={() => void unlink(e.id)} disabled={busy !== null} className={`ml-auto ${healthChip}`}>
                    {busy === `unlink:${e.id}` ? 'Unlinking…' : 'Unlink'}
                  </button>
                </Ledger.Row>
              ))}
            </Ledger>
          </HealthSection>

          <HealthSection
            id="health-venue-cities"
            title="Venues whose events disagree on the city"
            count={venues ? disagree.length : null}
            hideWhenEmpty={hideEmpty}
            emptyText="None. Every venue with a city on its events is in one place."
            footer={
              <button
                onClick={() =>
                  void run('venues', () => entitiesApi.linkVenuePlaces(), (entry) => {
                    if (!entry) setError('No venue to put in a city: every venue whose events share one city already has it.');
                  })
                }
                disabled={Boolean(busy)}
                className="min-h-11 rounded-control text-xs text-text-muted hover:text-accent disabled:opacity-40 sm:min-h-9"
              >
                {busy === 'venues' ? 'Working…' : 'Put venues whose events all share a city in it'}
              </button>
            }
          >
            <Ledger bare>
              {disagree.map((v) => {
                const venue = byId.get(v.venueId)!;
                return (
                  <Ledger.Row key={v.venueId} edge="needs" className="flex-col items-stretch gap-2 p-2.5">
                    <p className="text-sm text-text">
                      <button onClick={() => onOpen(venue.id)} className="font-semibold hover:text-accent">
                        {venue.name}
                      </button>{' '}
                      <span className="text-text-muted">is in which city? Its events will all take the one you pick.</span>
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {v.places.map((p) => {
                        const place = byId.get(p.placeId);
                        if (!place) return null;
                        return (
                          <button
                            key={p.placeId}
                            onClick={() => void run(`venue:${v.venueId}`, () => entitiesApi.link(v.venueId, p.placeId, 'in'))}
                            disabled={Boolean(busy)}
                            className={healthChip}
                          >
                            {busy === `venue:${v.venueId}` ? <Equalizer size="sm" /> : <MapPin className="h-3 w-3" />}
                            {entityLabel(place)}
                            <span className="font-mono tabular-nums text-text-muted">
                              {p.events} event{p.events === 1 ? '' : 's'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </Ledger.Row>
                );
              })}
            </Ledger>
          </HealthSection>

          <HealthSection
            id="health-lookalikes"
            title="Look-alikes"
            count={groups.length}
            hideWhenEmpty={hideEmpty}
            emptyText="None. No two records differ only by spacing, a leading “the”, or “and”."
          >
            <Ledger bare>
              {groups.map((g) => {
                const kind = KINDS.find((k) => k.kind === g[0].kind)!;
                return (
                  <Ledger.Row key={g.map((e) => e.id).join()} edge="needs" className="flex-col items-stretch gap-2 p-2.5">
                    <p className="text-[11px] uppercase tracking-wide text-text-muted">{kind.one}</p>
                    <ul className="space-y-1">
                      {g.map((e) => (
                        <li key={e.id} className="flex flex-wrap items-center gap-2 text-sm">
                          <button onClick={() => onOpen(e.id)} className="text-text hover:text-accent">
                            {entityLabel(e)}
                          </button>
                          <span className="font-mono text-xs tabular-nums text-text-muted">
                            {n(e.id)} event{n(e.id) === 1 ? '' : 's'}
                          </span>
                          {g
                            .filter((o) => o.id !== e.id)
                            .map((into) => (
                              <button key={into.id} onClick={() => setMerging({ from: e, into })} disabled={Boolean(busy)} className={healthChip}>
                                <GitMerge className="h-3 w-3" /> into {entityLabel(into)}
                              </button>
                            ))}
                        </li>
                      ))}
                    </ul>
                    {merging && g.includes(merging.from) && (
                      <div className="space-y-2 rounded-card border border-line bg-accent-tint p-2.5 text-sm text-text">
                        <p>
                          Merge “{entityLabel(merging.from)}” into “{entityLabel(merging.into)}”? Its {n(merging.from.id)} event
                          {n(merging.from.id) === 1 ? '' : 's'} will show “{entityLabel(merging.into)}”
                          {merging.from.kind !== 'place' && <>, and “{merging.from.name}” becomes an AKA</>}.
                        </p>
                        <div className="flex gap-2">
                          <button
                            onClick={() =>
                              void run('merge', () => entitiesApi.merge(merging.from.id, merging.into.id), () => setMerging(null))
                            }
                            disabled={Boolean(busy)}
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-control bg-accent-fill px-3 py-1.5 text-sm font-semibold text-on-accent hover:bg-accent-fill disabled:opacity-40 sm:min-h-9"
                          >
                            {busy === 'merge' ? <Equalizer size="sm" /> : <GitMerge className="h-3.5 w-3.5" />} Merge
                          </button>
                          <button onClick={() => setMerging(null)} className="min-h-11 rounded-control border border-line-strong px-3 py-1.5 text-sm text-text-muted hover:text-text sm:min-h-9">
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </Ledger.Row>
                );
              })}
            </Ledger>
          </HealthSection>

          <HealthSection
            id="health-label-gaps"
            title="Labels some records lack"
            count={gapCount}
            hideWhenEmpty={hideEmpty}
            emptyText="None."
          >
            <div className="space-y-2">
              {gaps.map((g) => (
                <div key={`${g.kind}:${g.group}`} className="space-y-1.5 rounded-card border border-line bg-surface-2 p-2.5">
                  <p className="text-sm text-text">
                    {label(g.kind, g.missing.length)} with no {g.group.toLowerCase()}
                  </p>
                  <ul className="space-y-1">
                    {g.missing.slice(0, 12).map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center gap-1.5 text-sm">
                        <button onClick={() => onOpen(r.id)} className="mr-1 text-text hover:text-accent">
                          {r.name}
                        </button>
                        {g.labels.map((l) => (
                          <button key={l.id} onClick={() => addLabel(r.id, l.id)} disabled={Boolean(busy)} className={healthChip}>
                            <Tag className="h-3 w-3" /> {l.name}
                          </button>
                        ))}
                      </li>
                    ))}
                  </ul>
                  {g.missing.length > 12 && <p className="font-mono text-xs tabular-nums text-text-muted">and {g.missing.length - 12} more</p>}
                </div>
              ))}
            </div>
          </HealthSection>

          <HealthSection
            id="health-label-offers"
            title="Offered from linked records"
            count={offers.length}
            hideWhenEmpty={hideEmpty}
            emptyText="None."
          >
            <ul className="space-y-1.5">
              {offers.map((o) => {
                const r = byId.get(o.recordId);
                const l = byId.get(o.labelId);
                const because = byId.get(o.becauseId);
                if (!r || !l || !because) return null;
                return (
                  <li key={`${o.recordId}:${o.labelId}`} className="flex flex-wrap items-center gap-2 text-sm text-text">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" />
                    <button onClick={() => onOpen(r.id)} className="text-text hover:text-accent">
                      {r.name}
                    </button>
                    <span className="text-text-muted">
                      has no {String(l.attrs.group ?? 'such label').toLowerCase()}; {because.name} is {l.name}.
                    </span>
                    <button onClick={() => addLabel(r.id, l.id)} disabled={Boolean(busy)} className={`ml-auto ${healthChip}`}>
                      Add {l.name}
                    </button>
                  </li>
                );
              })}
            </ul>
          </HealthSection>

          <HealthSection
            id="health-rare-labels"
            title="Labels used once or not at all"
            description="Often a typo of another label: open one to merge or rename it."
            count={rare.length}
            hideWhenEmpty={hideEmpty}
            emptyText="None."
          >
            <ul className="flex flex-wrap gap-1.5">
              {rare.map(({ label: l, uses }) => (
                <li key={l.id}>
                  <button onClick={() => onOpen(l.id)} className={healthChip}>
                    {l.name} <span className="text-text-muted">{uses ? 'once' : 'unused'}</span>
                  </button>
                </li>
              ))}
            </ul>
          </HealthSection>

          <HealthSection
            id="health-other-cities"
            title="Other cities a save brought"
            description="These events took their venue's city in place of the one shown. If the venue's city is the wrong one, open the venue and move it."
            count={offered.length}
            hideWhenEmpty={hideEmpty}
            emptyText="None."
          >
            <ul className="space-y-1.5">
              {offered.map(({ venue, offers: cities }) => (
                <li key={venue.id} className="text-sm text-text-muted">
                  <button onClick={() => onOpen(venue.id)} className="font-semibold text-text hover:text-accent">
                    {venue.name}
                  </button>{' '}
                  <span>
                    {cities.map((c) => `${[c.city, c.region, c.country].filter(Boolean).join(', ')} (from ${c.from === 'user' ? 'you' : c.from})`).join('; ')}
                  </span>
                </li>
              ))}
            </ul>
          </HealthSection>

          <HealthSection
            id="health-unplaced-venues"
            title="Venues with no place"
            count={unplacedOnly.length}
            hideWhenEmpty={hideEmpty}
            emptyText="None. Every venue on your events is in a place."
          >
            <ul className="flex flex-wrap gap-1.5">
              {unplacedOnly.map((v) => (
                <li key={v.id}>
                  <button onClick={() => onOpen(v.id)} className={healthChip}>
                    <MapPin className="h-3 w-3" /> {v.name}
                    <span className="font-mono tabular-nums text-text-muted">{n(v.id)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </HealthSection>
        </div>
      )}

      {!showAll && clearItems.length > 0 && (
        <div className="space-y-1.5 rounded-card border border-line bg-surface-1 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className={groupHeading}>All clear ({clearItems.length})</span>
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="ml-auto text-xs text-text-muted hover:text-accent"
            >
              Show details
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {clearItems.map((item) => (
              <HintPill key={item.label} tone="done">
                {item.label}
              </HintPill>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};

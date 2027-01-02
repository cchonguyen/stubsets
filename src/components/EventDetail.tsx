import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search, Sparkles, Trash2 } from 'lucide-react';
import { useIsOwner } from './MeContext';
import {
  EventField,
  eventsApi,
  isActive,
  LoggedEvent,
  FIELD_SOURCE_LABELS,
  sharedVenueNamesOnce,
} from '../services/lineupApi';
import { dateConfirmations, datesBetween, pastArtistNames, pastSets, whenLabel } from '../services/format';
import { actSets, setLabel } from '../server/events/sets';
import { eventScale, lineupFacts } from '../server/events/scale';
import { EventSources } from './EventSources';
import { isSampleMode } from '../services/sampleMode';
import { eventTitle } from '../services/series';
import { CountBubble } from './ui/Pill';
import { Stars } from './ui/Stars';
import { hasGap, type Gap } from '../services/table';
import { dateText, GAP_SECTION, needsWeekendPrompt, thingsLeft } from '../services/poster';
import { PosterHeader } from './PosterHeader';
import { HeroBar } from './HeroBar';
import { showNumber as showNumberFor } from '../services/ticket';
import { cityWithRegion, sameCountry } from '../server/events/regions';
import { attendanceOf } from '../server/events/attendance';
import type { ManageTarget } from './ManageView';
import { DetailShell, type DetailRow } from './ui/DetailShell';
import { useToast } from './ui/Toast';
import { CheckDetails, type Suggestion } from './CheckDetails';
import { Notice } from './ui/Notice';
import { Equalizer } from './ui/Equalizer';
import { SaveStatus } from './ui/SaveStatus';
import { mergePortraitMaps, useEditionPortraits, useMemberPortraits } from '../services/portraits';
import { scrollBehavior } from '../services/motion';
import {
  card,
  EditionIdContext,
  FlashContext,
  SourceHighlightContext,
  toPatch,
  WentCard,
} from './event-detail/shared';
import { useEventDrafts, useEventHeaderPhoto } from './event-detail/useEventDrafts';
import { EventEditionStrip } from './event-detail/EventEditionStrip';
import { EditionFactsList, YourNightCard } from './event-detail/EventFactsCard';
import { EventLineupTabs } from './event-detail/EventLineupTabs';
import { EventModals } from './event-detail/EventModals';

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

export const EventDetail: React.FC<EventDetailProps> = ({
  event: propEvent,
  events,
  onChange,
  onDeleted,
  onClose,
  rows,
  onOpen,
  onManage,
  onOpenHistory,
}) => {
  const isOwner = useIsOwner();
  const canManageEdition = isOwner || Boolean(onManage);
  const toast = useToast();
  const drafts = useEventDrafts({ propEvent, onChange, onClose, onOpen });
  const {
    event,
    job,
    edition,
    setEdition,
    inferred,
    inferredBilling,
    suggestions,
    busy,
    error,
    checkError,
    justChecked,
    setJustChecked,
    lineupStatus,
    weekendPromptDismissed,
    setWeekendPromptDismissed,
    weekendOpen,
    setWeekendOpen,
    highlightedSource,
    setHighlightedSource,
    openRow,
    setOpenRow,
    load,
    verifyInferred,
    run,
    track,
    flashing,
    hint,
    shownSeen,
    save,
    formatBusy,
    formatNote,
    saveFormat,
    retrySaves,
    requestClose,
    goTo,
    weatherNote,
    lookUpWeather,
    picking,
    setPicking,
    tear,
    facts,
    wentHere,
    shouldScrollSourcesAfterCheck,
  } = drafts;

  const [lineupUrl, setLineupUrl] = useState('');
  const [lookupOpen, setLookupOpen] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [confirmingMissed, setConfirmingMissed] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [rightTab, setRightTab] = useState<'lineup' | 'seen' | 'genres'>('seen');
  const [guide, setGuide] = useState<Gap | null>(null);
  const [fillGapsOpen, setFillGapsOpen] = useState(false);
  const whenWhereRef = useRef<HTMLElement>(null);

  const others = useMemo(() => events.filter((e) => e.id !== event.id), [events, event.id]);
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
  const pastArtists = useMemo(() => pastArtistNames(others), [others]);
  const pastSetsList = useMemo(() => pastSets(events), [events]);

  const { headerPhoto, headerStubPhoto } = useEventHeaderPhoto(event, edition, inferredBilling);

  const seenSignature = useMemo(() => event.seen.map((s) => s.key).join(','), [event.seen]);
  const memberPortraits = useMemberPortraits(seenSignature);
  const editionPortraits = useEditionPortraits(event.editionId);
  const portraits = useMemo(() => mergePortraitMaps(memberPortraits, editionPortraits), [memberPortraits, editionPortraits]);
  const seenKeys = new Set(event.seen.map((s) => s.key));
  const lineupActs = (edition?.performances ?? []).filter((p) => p.status !== 'cancelled');
  const multiDay = Boolean(event.endDate && event.endDate !== event.startDate);

  const sharedSets = new Map<string, string | undefined>();
  for (const p of lineupActs) {
    if (p.slotId && !sharedSets.has(`${p.artistKey}::${p.slotId}`)) sharedSets.set(`${p.artistKey}::${p.slotId}`, p.set);
    if (!sharedSets.has(p.artistKey)) sharedSets.set(p.artistKey, p.set);
  }

  const writeSharedSet = async (act: { key: string; slotId?: string }, set: string | null): Promise<boolean> => {
    if (!event.editionId || !lineupActs.some((p) => p.artistKey === act.key)) return false;
    try {
      const r = await eventsApi.setActSet(event.id, { artistKey: act.key, ...(act.slotId ? { slotId: act.slotId } : {}), set });
      if (!r.personal && r.edition) setEdition(r.edition);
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
  const starts = new Map<string, string>();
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
  const confirmations = dateConfirmations(event);
  const worked = eventScale({ ...event, kind: undefined }, edition ? lineupFacts(edition) : undefined);
  const isConcert = eventScale(event, edition ? lineupFacts(edition) : undefined).kind === 'concert';
  const addMode = isConcert && !lookupOpen && !isActive(job?.status);
  const offered = suggestions.filter((s) => !seenKeys.has(s.key));
  const state = attendanceOf(event, new Date().toISOString().slice(0, 10));
  const showWeekend = Boolean(edition?.weekends && edition.weekends.length > 1) || (Boolean(event.series) && (event.weekend != null || weekendOpen));
  const aiReadsLeft = lineupStatus?.quota ? Math.max(0, lineupStatus.quota.limit - lineupStatus.quota.used) : null;
  const sourcesButton =
    'inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-control border border-line-strong px-2.5 text-xs text-text hover:bg-surface-2 hover:text-text disabled:opacity-50 sm:min-h-8';

  const confirmed = details.status === 'matched' || details.status === 'resolved' ? details.candidates[0] : undefined;
  const offer = (field: EventField) => {
    const v = confirmed?.[field];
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

  const dateAdds = [
    { label: 'Edit dates', onPick: () => setOpenRow('date') },
    ...(event.series
      ? [
          {
            label: 'Edit weekends',
            onPick: () => {
              setWeekendOpen(true);
              window.requestAnimationFrame(() => document.getElementById('weekend-row')?.scrollIntoView({ block: 'nearest' }));
            },
          },
        ]
      : []),
  ];

  const gapsLeft = thingsLeft(event, (e, g) => hasGap(e, g, undefined, edition ? lineupFacts(edition) : undefined));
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
  const revealGap = (gap: Gap) => {
    const el = document.getElementById(GAP_SECTION[gap]);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    el.classList.add('ring-2', 'ring-accent/70', 'rounded-card');
    window.setTimeout(() => el.classList.remove('ring-2', 'ring-accent/70', 'rounded-card'), 1600);
    el.querySelector<HTMLElement>('input, select, textarea')?.focus({ preventScroll: true });
  };
  const showGap = (gap: Gap) => {
    setGuide(gap);
    const row = GAP_ROW[gap];
    if (row) setOpenRow(row);
    if (GAP_SECTION[gap] === 'who-you-saw' && rightTab !== 'seen') {
      setRightTab('seen');
      window.requestAnimationFrame(() => revealGap(gap));
      return;
    }
    revealGap(gap);
  };
  const current = guide && gapsLeft.includes(guide) ? guide : (gapsLeft[0] ?? null);
  const at = current ? gapsLeft.indexOf(current) : -1;

  const jumpToSources = () => {
    document.getElementById('event-sources')?.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
  };

  const handleTopCheckDetails = async () => {
    const activeBefore = typeof document !== 'undefined' ? document.activeElement : null;
    const updated = await run('research', () => eventsApi.research(event.id));
    setJustChecked(true);
    if (!updated || typeof document === 'undefined' || typeof window === 'undefined') return;
    const activeAfter = document.activeElement;
    const focusedOtherInput =
      activeAfter &&
      activeAfter !== activeBefore &&
      (activeAfter.tagName === 'INPUT' ||
        activeAfter.tagName === 'TEXTAREA' ||
        activeAfter.tagName === 'SELECT' ||
        (activeAfter as HTMLElement).isContentEditable);
    if (focusedOtherInput) return;
    const sourcesEl = document.getElementById('event-sources');
    if (!sourcesEl) return;
    const belowFold = sourcesEl.getBoundingClientRect().top > window.innerHeight - 40;
    if (!belowFold) return;
    if (shouldScrollSourcesAfterCheck(updated)) {
      sourcesEl.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
    }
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
            onShowSources={() => document.getElementById('event-sources')?.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' })}
            onWent={() => wentHere(lineupActs, seenKeys, days)}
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
                  canReview={Boolean(job && job.status === 'needs_review' && !edition)}
                  onSave={(patch) => void save(patch)}
                  onReview={() => setReviewing(true)}
                  offered={picking}
                  setOffered={setPicking}
                />

                <section id="when-where" ref={whenWhereRef} className={card}>
                  <EventEditionStrip
                    event={event}
                    edition={edition}
                    busy={busy}
                    checkError={checkError}
                    justChecked={justChecked}
                    canDeepSearch={Boolean(lineupStatus?.gemini && aiReadsLeft !== 0)}
                    weekendPromptDismissed={weekendPromptDismissed}
                    onDismissWeekendPrompt={() => setWeekendPromptDismissed(true)}
                    onOpenDateRow={() => setOpenRow('date')}
                    onSave={(patch) => void save(patch)}
                    onTopCheckDetails={() => void handleTopCheckDetails()}
                    onRun={run}
                    onJumpToSources={jumpToSources}
                  />
                  <EditionFactsList
                    event={event}
                    others={others}
                    events={events}
                    edition={edition}
                    inferred={inferred}
                    sharedVenues={sharedVenues}
                    days={days}
                    state={state}
                    showWeekend={showWeekend}
                    dateAdds={dateAdds}
                    flashing={flashing}
                    openRow={openRow}
                    setOpenRow={setOpenRow}
                    busy={busy}
                    weatherNote={weatherNote}
                    onLookUpWeather={() => void lookUpWeather()}
                    onSave={save}
                    onVerifyInferred={verifyInferred}
                    onConfirmMissed={() => setConfirmingMissed(true)}
                  />
                </section>

                <YourNightCard
                  event={event}
                  others={others}
                  events={events}
                  canManageEdition={canManageEdition}
                  onManage={onManage}
                  flashing={flashing}
                  openRow={openRow}
                  setOpenRow={setOpenRow}
                  formatBusy={formatBusy}
                  formatNote={formatNote}
                  onSaveFormat={saveFormat}
                  onSave={save}
                />
              </div>

              <EventLineupTabs
                event={event}
                events={events}
                edition={edition}
                job={job}
                rightTab={rightTab}
                setRightTab={setRightTab}
                shownSeen={shownSeen}
                lineupActs={lineupActs}
                sets={sets}
                starts={starts}
                sharedSets={sharedSets}
                onSharedSet={edition ? (a, v) => void writeSharedSet(a, v) : undefined}
                pastArtists={pastArtists}
                pastSetsList={pastSetsList}
                inferredBilling={inferredBilling}
                portraits={portraits}
                offered={offered}
                isConcert={isConcert}
                addMode={addMode}
                lineupUrl={lineupUrl}
                setLineupUrl={setLineupUrl}
                onLookupOpen={() => setLookupOpen(true)}
                busy={busy}
                isOwner={isOwner}
                canManageEdition={canManageEdition}
                onSave={save}
                onRun={run}
                onLoad={load}
                onChange={onChange}
                onReview={() => setReviewing(true)}
                onOpenHistory={onOpenHistory}
              />
            </div>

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
                      {aiReadsLeft !== null && lineupStatus.quota ? ` It uses up to 3 of the ${aiReadsLeft} AI reads left today (of ${lineupStatus.quota.limit}).` : ''}
                    </p>
                  )}
                </>
              }
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void run('research', () => eventsApi.research(event.id))}
                    disabled={busy === 'research' || busy === 'research-gemini'}
                    className={sourcesButton}
                  >
                    {busy === 'research' ? <Equalizer size="sm" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                    Check details
                  </button>
                  {lineupStatus?.gemini && details.checkedAt && (
                    <button
                      type="button"
                      onClick={() => void run('research-gemini', () => eventsApi.research(event.id, true))}
                      disabled={busy === 'research' || busy === 'research-gemini' || aiReadsLeft === 0}
                      className={sourcesButton}
                    >
                      {busy === 'research-gemini' ? <Equalizer size="sm" /> : <Search className="h-3.5 w-3.5" aria-hidden="true" />}
                      Deep search with AI
                    </button>
                  )}
                </div>
              }
            >
              <CheckDetails
                inline
                busy={busy === 'research'}
                geminiBusy={busy === 'research-gemini'}
                checkedAt={details.checkedAt}
                status={details.status}
                candidates={details.candidates}
                notes={details.notes}
                lineupStatus={lineupStatus}
                suggestions={checkOffers}
                onCheck={() => void run('research', () => eventsApi.research(event.id))}
                onGemini={() => void run('research-gemini', () => eventsApi.research(event.id, true))}
                onPick={(id, bundle) => void run('pick', () => eventsApi.pick(event.id, id, undefined, undefined, bundle))}
                onNone={() => void run('pick', () => eventsApi.pick(event.id))}
                onDismissCanon={() => void run('dismiss-canon', () => eventsApi.dismissCanon(event.id))}
                dismissBusy={busy === 'dismiss-canon'}
                pickBusy={busy === 'pick'}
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
                  void run(useGemini ? 'research-gemini' : 'research', () =>
                    eventsApi.research(event.id, Boolean(useGemini), q),
                  )
                }
                onPasteText={async (text) => {
                  await run('paste-details', () => eventsApi.pasteDetails(event.id, text));
                }}
                pasteBusy={busy === 'paste-details'}
                onKeepMine={() => void run('pick', () => eventsApi.keepMine(event.id))}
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

      <EventModals
        event={event}
        edition={edition}
        job={job}
        lineupActs={lineupActs}
        portraits={portraits}
        sets={sets}
        lineupUrl={lineupUrl}
        busy={busy}
        isOwner={isOwner}
        canManageEdition={canManageEdition}
        confirmingMissed={confirmingMissed}
        setConfirmingMissed={setConfirmingMissed}
        confirmingDelete={confirmingDelete}
        setConfirmingDelete={setConfirmingDelete}
        reviewing={reviewing}
        setReviewing={setReviewing}
        onSave={save}
        onRun={run}
        onChange={onChange}
        onDeleted={onDeleted}
        onLoad={load}
      />
    </DetailShell>
  );
};

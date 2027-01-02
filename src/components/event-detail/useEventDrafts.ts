import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArtistSuggestion,
  canonicalApi,
  Edition,
  EventPatch,
  eventsApi,
  isActive,
  importsApi,
  lineupApi,
  LineupStatus,
  LoggedEvent,
  LookupJob,
} from '../../services/lineupApi';
import { isSampleMode } from '../../services/sampleMode';
import { buildCandidatePickBundle, clearRetainedCandidates } from '../CheckDetails';
import { beginSave, emptyTrack, failSave, hintVisit, succeedSave, takeFailed, type SaveTrack } from '../../services/saveStatus';
import { burstConfetti } from '../ui/confetti';
import type { TearState } from '../PosterHeader';
import type { TicketFacts } from '../../server/events/email/ticketFacts';
import type { InferenceField } from '../../server/lineup/types';
import type { InferredBilling } from '../../server/canon/inferredBilling';
import type { InferredView, Offered } from './shared';
import { useIsOwner } from '../MeContext';
import { eventScale, lineupFacts } from '../../server/events/scale';
import { mergePortraitMaps, resolveArtistPortraits, useEditionPortraits, useMemberPortraits } from '../../services/portraits';

// Counts how many times an event has been opened on this device, for the "Changes save as you go" hint.
const HINT_KEY = 'liveArchive.saveHint';
const SEEN_DEBOUNCE_MS = 700;

export interface UseEventDraftsOptions {
  propEvent: LoggedEvent;
  onChange: (event: LoggedEvent) => void;
  onClose: () => void;
  onOpen: (id: string) => void;
}

export function useEventDrafts({ propEvent, onChange, onClose, onOpen }: UseEventDraftsOptions) {
  const isOwner = useIsOwner();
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

  const [job, setJob] = useState<LookupJob | null>(null);
  const [edition, setEdition] = useState<Edition | null>(null);
  const [inferred, setInferred] = useState<Partial<Record<InferenceField, InferredView>>>({});
  const [inferredBilling, setInferredBilling] = useState<Record<string, InferredBilling>>({});
  const [suggestions, setSuggestions] = useState<ArtistSuggestion[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [justChecked, setJustChecked] = useState(false);

  useEffect(() => {
    setJustChecked(false);
    setCheckError(null);
  }, [event.id]);

  const [lineupStatus, setLineupStatus] = useState<LineupStatus | null>(null);
  useEffect(() => {
    lineupApi.status().then(setLineupStatus, () => {});
  }, [event.details.checkedAt]);

  const [weekendPromptDismissed, setWeekendPromptDismissed] = useState(false);
  const [weekendOpen, setWeekendOpen] = useState(false);
  const [highlightedSource, setHighlightedSource] = useState<string | null>(null);
  const [openRow, setOpenRow] = useState<string | null>(null);

  // Strictly keyed on event.id so background GET /api/events refreshes never reset an active openRow input.
  useEffect(() => {
    setWeekendPromptDismissed(false);
    setWeekendOpen(false);
    setHighlightedSource(null);
    setOpenRow(null);
  }, [event.id]);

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

  // A member's Verify, or the owner's Confirm, on an inferred value of this event. Reloads to show the result.
  const verifyInferred = async (inferenceId: string) => {
    if (isOwner) await canonicalApi.confirmInference(inferenceId);
    else await eventsApi.verifyInference(event.id, inferenceId);
    await load();
  };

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
        label === 'research' ||
        label === 'research-gemini' ||
        label === 'pick' ||
        label === 'dismiss-canon' ||
        label === 'paste-details';
      if (label === 'pick' && /no longer available/i.test(message)) {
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

  // Helper used by top Check details button to determine whether to scroll to #event-sources.
  const shouldScrollSourcesAfterCheck = (updated: LoggedEvent): boolean => {
    const cands = updated.details.candidates ?? [];
    const singleNeedsReview =
      cands.length === 1 &&
      buildCandidatePickBundle(cands[0], {
        eventFormat: updated.format ?? null,
        existingSeenKeys: (updated.seen ?? []).map((s) => s.key),
      }).needsReview;
    return cands.length > 1 || singleNeedsReview || updated.details.status === 'none';
  };

  // "Yes, I went": counts the show, tears the stub unless reduced motion is on, and offers who you saw.
  const wentHere = (lineupActs: Edition['performances'], seenKeys: Set<string>, days: string[]) => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!still) burstConfetti();
    setTear(still ? 'torn' : 'tearing');
    void save({ attendance: null });
    const acts: Offered[] = [
      ...event.seen.map((s) => ({ key: s.key, name: s.name, from: s.from, role: s.role })),
      ...lineupActs.filter((p) => !seenKeys.has(p.artistKey)).map((p) => ({ key: p.artistKey, name: p.name, from: 'lineup' as const, role: p.billing })),
    ];
    if (acts.length || days.length > 1 || Boolean(job && job.status === 'needs_review' && !edition)) setPicking(acts);
  };

  return {
    event,
    job,
    setJob,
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
  };
}

// Header photo for a non-festival, non-brand concert using the unified headliner precedence.
export function useEventHeaderPhoto(
  event: LoggedEvent,
  edition: Edition | null,
  inferredBilling: Record<string, InferredBilling>,
): { headerPhoto?: string; headerStubPhoto?: string } {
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
  }, [inferredBilling, event, edition]);
  const headerMemberPortraits = useMemberPortraits(namedAfterKey ?? undefined);
  const headerEditionPortraits = useEditionPortraits(namedAfterKey ? event.editionId : null);
  return useMemo(() => {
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
    return { headerPhoto: item?.urlLg, headerStubPhoto: item?.url ?? item?.urlLg };
  }, [namedAfterKey, event.seen, edition, headerMemberPortraits, headerEditionPortraits]);
}

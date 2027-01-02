import type { Fetcher } from '../../lineup/types';
import { normalizeName } from '../../lineup/text';
import { eventWords } from '../../lineup/search';
import { decomposeBlurb, type BlurbStore, type DecomposedBlurb } from '../blurb';
import { parseEventInput } from '../parse';
import { cityWithRegion } from '../regions';
import type { IngestTraceRow } from '../../lineup/store/types';
import { editionCoversDate } from '../../canon/match';
import { currentBudget } from '../../lineup/budget';
import { commitBackgroundEventUpdate } from '../backgroundCommit';
import { hydrateDiscoveredCandidates } from '../urlHydrate';
import { startTrace, type Trace } from '../../telemetry/trace';
import { DetailCandidate, EventDetails, EVENT_FIELDS, LoggedEvent } from '../types';
import {
  DetailFinder,
  DetailQuery,
  DetailReader,
  DetailsLookupDiagnostics,
  MAX_CANDIDATES,
  candidateOrigin,
  classifyMissReason,
  createEmptyDeepStats,
  createQueryStats,
  setQueryStats,
} from './diagnostics';
import {
  addPlaces,
  applyCandidate,
  autoPick,
  covers,
  crowdedMetro,
  leavesGap,
  mergeCandidates,
  nearMatches,
  rankCandidates,
} from './candidates';
import {
  ResearchCatalog,
  catalogDay,
  catalogHit,
  editionCandidate,
  enrichCandidatesWithStore,
  persistOccurrence,
  persistOwnEntry,
  resolveTier0SeriesEditions,
} from './catalog';

function budgetRemaining(): number {
  const b = currentBudget();
  return b ? b.limit - b.reserve - (b.hold ?? 0) - b.used : Number.POSITIVE_INFINITY;
}

// Runs every configured finder and decides what to do with the results.
// One trace step per finder: outcome, candidate count and milliseconds. Counts only, never page text.
async function timedFind(f: DetailFinder, query: DetailQuery, fetcher: Fetcher, trace?: Trace, now?: Date): Promise<DetailCandidate[]> {
  const started = Date.now();
  try {
    const out = await f.find(query, fetcher, now);
    trace?.step('finder', { finder: f.id, outcome: out.length ? 'ok' : 'empty', candidates: out.length, ms: Date.now() - started });
    return out;
  } catch (err) {
    trace?.step('finder', { finder: f.id, outcome: 'failed', ms: Date.now() - started });
    throw err;
  }
}

export async function researchEvent(
  event: LoggedEvent,
  finders: DetailFinder[],
  fetcher: Fetcher,
  now: Date,
  reader?: DetailReader,
  catalog?: ResearchCatalog,
  opts?: {
    skipCanon?: boolean;
    trace?: Trace;
    searchQuery?: string;
    store?: BlurbStore;
    onDiagnostics?: (d: DetailsLookupDiagnostics) => void;
  },
): Promise<LoggedEvent> {
  const startedAt = Date.now();
  const checkedAt = now.toISOString();
  const skipCanon = Boolean(opts?.skipCanon || catalog?.skipCanon || event.details?.skipCanon);
  const year = event.year ?? (event.startDate ? Number(event.startDate.slice(0, 4)) : undefined);
  const mode: DetailsLookupDiagnostics['mode'] = reader ? 'deep' : 'structured';
  const usedSearchAs = Boolean(opts?.searchQuery?.trim());
  const priorGeminiNoteCount = (event.details?.notes ?? []).filter((n) => /^gemini:\s+(?:read|skipped)\b/i.test(n)).length;
  const deepRetryAttempt =
    mode === 'deep'
      ? priorGeminiNoteCount > 0
        ? 1 + Math.max(1, Math.ceil(priorGeminiNoteCount / 3))
        : 1
      : undefined;
  let blurb: DecomposedBlurb = { isAfterparty: false, venueIds: [], artistLookupsUsed: 0, anchorSource: 'none' };
  let tier0ShortCircuit = false;
  const stats = createQueryStats();
  let fallbackTriggered = false;
  let fallbackSkipReason: DetailsLookupDiagnostics['structured']['fallbackSkipReason'] = 'not_needed';
  let fallbackCount = 0;
  let structuredRawCount = 0;
  let structuredAfterRelCount = 0;
  let hydratedCount = 0;
  let placePagesFetched = 0;
  let placeFieldsResolved = 0;
  const emitDiagnostics = (finalCandidates: DetailCandidate[]) => {
    if (!opts?.onDiagnostics) return;
    const finalCandidateCount = finalCandidates.length;
    const origins = [...new Set(finalCandidates.map(candidateOrigin))];
    const deep = stats.deep ?? (mode === 'deep' ? createEmptyDeepStats() : undefined);
    const isColdLookup = !tier0ShortCircuit && !origins.includes('catalog_tier0');
    const missReason = classifyMissReason({ mode, finalCandidateCount, deep });
    const subrequestsUsed = currentBudget()?.used;
    const droppedSamples =
      finalCandidateCount === 0 && stats.droppedSamples.length > 0 ? stats.droppedSamples.slice(0, 2) : undefined;
    const diag: DetailsLookupDiagnostics = {
      event: 'details_lookup',
      mode,
      usedSearchAs,
      isColdLookup,
      missReason,
      ...(typeof subrequestsUsed === 'number' ? { subrequestsUsed } : {}),
      ...(deepRetryAttempt !== undefined ? { deepRetryAttempt } : {}),
      blurb: {
        artistMatched: Boolean(blurb.artistKey || blurb.artistName),
        artistLookupsUsed: blurb.artistLookupsUsed,
        venueMatched: Boolean(blurb.venueId || blurb.venueHint),
        ...(blurb.venueIds.length > 0 ? { venueIdsChecked: blurb.venueIds.length } : {}),
        ...(blurb.seriesSlug ? { seriesMatched: true } : { seriesMatched: false }),
        tier0ShortCircuit,
        isAfterparty: blurb.isAfterparty,
        anchorSource: blurb.anchorSource,
        hasAnchorWindow: Boolean(blurb.dateWindow),
      },
      structured: {
        rawCount: structuredRawCount + stats.rawCount,
        afterRelevanceCount: structuredAfterRelCount + stats.afterRelevanceCount,
        fallbackTriggered,
        fallbackSkipReason,
        fallbackCount,
      },
      ...(deep ? { deep } : {}),
      relevance: {
        droppedCount: stats.droppedCount,
        ...(droppedSamples ? { droppedSamples } : {}),
      },
      finalCandidateCount,
      origins,
      ...(hydratedCount > 0 ? { hydratedCount } : {}),
      ...(placePagesFetched > 0 ? { placePagesFetched } : {}),
      ...(placeFieldsResolved > 0 ? { placeFieldsResolved } : {}),
      durationMs: Math.max(0, Date.now() - startedAt),
    };
    opts.onDiagnostics(diag);
  };
  const done = (details: Omit<EventDetails, 'checkedAt'>, ev: LoggedEvent = event): LoggedEvent => {
    emitDiagnostics(details.candidates);
    return {
      ...ev,
      details: { ...details, ...(skipCanon ? { skipCanon: true } : {}), checkedAt },
      updatedAt: checkedAt,
    };
  };
  const found: DetailCandidate[] = [];
  const notes: string[] = [];
  let catalogMatched = false;
  if (catalog && !skipCanon) {
    try {
      const hit = await catalogHit(event, catalog);
      if (hit) {
        const cov = event.startDate ? editionCoversDate(hit, event.startDate) : { matched: false };
        const c = editionCandidate(hit, event.weekend ?? cov.weekend);
        const fromEdition = (ev: LoggedEvent): LoggedEvent => {
          const sources = { ...ev.sources };
          for (const f of EVENT_FIELDS) if (ev[f] !== event[f] && ev[f]) sources[f] = { sourceType: 'edition', editionId: hit.id };
          return { ...ev, sources };
        };
        if (event.startDate && catalogDay(hit, event.startDate)) {
          catalogMatched = true;
          const filled = fromEdition(applyCandidate(event, c, false));
          notes.push('catalog: a verified shared edition matches.');
          if (filled.startDate && filled.venue && filled.city) {
            return done({ status: 'matched', candidates: [c], notes }, filled);
          }
          event = filled; // gaps remain: ask the outside sources for the rest
        } else {
          notes.push('catalog: a verified shared edition was found, but not on the date you gave; not used.');
        }
      }
    } catch (err) {
      notes.push(`catalog lookup failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (catalog && !catalogMatched) await persistOwnEntry(event, catalog, notes);
  // A finder that is off is named in the notes; one skipped only for lack of a year is not.
  const configured = finders.filter((f) => f.enabled());
  notes.push(...finders.filter((f) => !configured.includes(f)).map((f) => `${f.id}: not configured.`));
  for (const f of finders.filter((x) => !configured.includes(x))) opts?.trace?.step('finder', { finder: f.id, outcome: 'off' });
  const enabled = configured.filter((f) => year || f.withoutYear);
  if (!enabled.length && !reader) {
    return year
      ? done({ status: 'off', candidates: [], notes: [...notes, 'No event source is configured.'] })
      : done({ status: 'needs_date', candidates: [], notes: [...notes, 'Add when it was (a year is enough) to look it up.'] });
  }

  const searchName = opts?.searchQuery?.trim() || event.name;
  try {
    blurb = await decomposeBlurb(
      {
        name: searchName,
        year,
        startDate: event.startDate,
        endDate: event.endDate,
        venue: event.venue,
        city: event.city,
        eventId: event.id,
      },
      opts?.store ?? catalog?.store,
    );
  } catch {
    // Local decomposition is best-effort; never block research.
  }
  if (blurb.anchorDate && !event.startDate) {
    const metro = cityWithRegion(blurb.anchorCity, blurb.anchorRegion);
    notes.push(`anchor: using ${blurb.anchorDate} (±1 day)${metro ? ` in ${metro}` : ''} from matching event.`);
  }

  const activeStore = opts?.store ?? catalog?.store;
  const tier0 = await resolveTier0SeriesEditions({ event, activeStore, blurb, year, skipCanon, notes });
  tier0ShortCircuit = tier0.tier0ShortCircuit;
  if (tier0.shortCircuitResult) {
    return done(
      { status: tier0.shortCircuitResult.status, candidates: tier0.shortCircuitResult.candidates, notes },
      tier0.shortCircuitResult.event ?? event,
    );
  }
  found.push(...tier0.extraCandidates);

  // Carry forward previously failed/skipped Gemini URL notes (capped at 20) only when the effective
  // search query is unchanged, so repeated Deep search presses advance through Brave ranks instead of looping.
  const MAX_CARRIED_GEMINI_NOTES = 20;
  const queryUnchanged = !opts?.searchQuery?.trim() || normalizeName(opts.searchQuery) === normalizeName(event.name);
  const priorFailedNotes: string[] = [];
  const priorSkipUrls: string[] = [];
  if (reader && queryUnchanged) {
    const seenSkip = new Set<string>();
    for (const n of event.details?.notes ?? []) {
      const isFailedRead = /^gemini: read (https?:\/\/\S+?), nothing found on the page\.?$/.exec(n);
      const isSkipped = /^gemini: skipped (https?:\/\/\S+?)(?:,|\.$|\s)/.exec(n);
      const match = isFailedRead ?? isSkipped;
      if (!match) continue;
      const url = match[1];
      if (seenSkip.has(url)) continue;
      seenSkip.add(url);
      priorSkipUrls.push(url);
      priorFailedNotes.push(n);
      if (priorFailedNotes.length >= MAX_CARRIED_GEMINI_NOTES) break;
    }
  }
  const q: DetailQuery = {
    name: searchName,
    year,
    month: event.month,
    startDate: event.startDate,
    endDate: event.endDate,
    // Never copy the anchor event's venue onto an afterparty query.
    venue: event.venue,
    city: cityWithRegion(event.city, event.region) ?? cityWithRegion(blurb.anchorCity, blurb.anchorRegion),
    ...(blurb.artistKey ? { artistKey: blurb.artistKey } : {}),
    ...(blurb.artistName ? { artistName: blurb.artistName } : {}),
    ...(blurb.isAfterparty ? { isAfterparty: true } : {}),
    ...(!event.startDate && blurb.dateWindow ? { dateWindow: blurb.dateWindow } : {}),
    ...(priorSkipUrls.length ? { skipUrls: priorSkipUrls } : {}),
  };
  if (priorFailedNotes.length) {
    notes.push(...priorFailedNotes);
  }
  setQueryStats(q, stats);
  const runFinders = async (list: DetailFinder[], query: DetailQuery, tagChooseOnly = false) => {
    const settled = await Promise.allSettled(list.map((f) => timedFind(f, query, fetcher, opts?.trace, now)));
    let added = 0;
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        const items = tagChooseOnly ? r.value.map((c) => ({ ...c, chooseOnly: true })) : r.value;
        found.push(...items);
        added += items.length;
        notes.push(`${list[i].id}: ${r.value.length} match(es) for "${query.name}".`);
      } else {
        notes.push(`${list[i].id} failed: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
      }
    });
    return added;
  };
  // The free finders run first. Web search (Brave, id 'discovered') runs only when they leave a gap.
  const search = async (query: DetailQuery, isPrimary = false) => {
    const structured = enabled.filter((f) => f.id !== 'discovered');
    const structuredHits = await runFinders(structured, query);
    if (isPrimary) {
      structuredRawCount += structuredHits;
      structuredAfterRelCount += structuredHits;
    }
    // (artist, year/dateWindow) fallback for descriptive 4+ word queries that returned 0 structured hits.
    if (found.length) {
      if (isPrimary) fallbackSkipReason = 'not_needed';
    } else if (eventWords(query.name).length < 4) {
      if (isPrimary) fallbackSkipReason = 'lt_4_words';
    } else if (!query.artistName) {
      if (isPrimary) fallbackSkipReason = 'no_artist';
    } else if (!(query.year || query.dateWindow)) {
      if (isPrimary) fallbackSkipReason = 'no_window';
    } else {
      const fallbackFinders = structured.filter((f) => f.id === 'setlistfm' || f.id === 'ticketmaster');
      if (fallbackFinders.length) {
        const fallbackQuery: DetailQuery = { ...query, name: query.artistName };
        setQueryStats(fallbackQuery, stats);
        const count = await runFinders(fallbackFinders, fallbackQuery, true);
        if (isPrimary) {
          fallbackTriggered = true;
          fallbackSkipReason = 'not_needed';
          fallbackCount += count;
        }
        notes.push(`fallback: searched ${fallbackFinders.map((f) => f.id).join(', ')} for "${query.artistName}" (${count} match(es)).`);
      }
    }
    const web = enabled.filter((f) => f.id === 'discovered');
    if (reader && web.length) {
      notes.push('discovered: deferred to deep search.');
    } else if (
      web.length &&
      leavesGap(event, found, {
        city: query.city,
        venue: query.venue,
        startDate: query.startDate,
        dateWindow: query.dateWindow,
      })
    ) {
      await runFinders(web, query);
    } else if (web.length) {
      notes.push('discovered: not searched; the free sources answered the gaps.');
    }
  };
  await search(q, true);
  // You may have renamed the event after saving it ("Coachella" to
  // "Coachella Weekend 1"); when the new name finds nothing, the name you
  // first typed is tried once.
  const typedName = parseEventInput(event.input ?? '').name;
  if (!opts?.searchQuery?.trim() && !found.length && typedName && normalizeName(typedName) !== normalizeName(event.name)) {
    const typedQuery: DetailQuery = { ...q, name: typedName };
    setQueryStats(typedQuery, stats);
    await search(typedQuery, false);
  }
  if (reader) {
    const urls = found.flatMap((c) => c.sources.filter((s) => s.sourceType === 'discovered').map((s) => s.sourceUrl));
    found.push(...(await reader.read(q, [...new Set(urls)], fetcher, notes)));
  }

  if (catalog) await persistOccurrence(event, found, catalog, notes);

  let merged = rankCandidates(mergeCandidates(found), event.venue, {
    city: q.city,
    startDate: event.startDate,
    dateWindow: q.dateWindow,
  }).map((c) => ({
    ...c,
    ...(!c.seriesSlug && blurb.seriesSlug ? { seriesSlug: blurb.seriesSlug } : {}),
    ...(!c.seriesName && blurb.seriesName ? { seriesName: blurb.seriesName } : {}),
  }));

  // Hydrate discovered canonical setlist.fm URLs via API before post-resolution batching & addPlaces.
  const hydrateStats = !reader
    ? await hydrateDiscoveredCandidates(
        merged,
        { name: q.name, startDate: event.startDate, artistName: q.artistName, isAfterparty: q.isAfterparty },
        fetcher,
        MAX_CANDIDATES,
      )
    : null;
  if (hydrateStats && hydrateStats.attempted > 0) {
    hydratedCount += hydrateStats.hydrated;
    opts?.trace?.step('url_hydrate', {
      provider: hydrateStats.provider,
      attempted: hydrateStats.attempted,
      hydrated: hydrateStats.hydrated,
      skippedBudget: hydrateStats.skippedBudget,
      ms: hydrateStats.ms,
    });
  }

  merged = await enrichCandidatesWithStore({ candidates: merged, activeStore, blurb, searchName });
  if (!merged.length) {
    return year
      ? done({ status: 'none', candidates: [], notes })
      : done({ status: 'needs_date', candidates: [], notes: [...notes, 'No dates found; add when it was (a year is enough).'] });
  }

  // Your date is verified when a source covers it; that source (the best
  // supported, if several) fills empty fields on its own.
  // Candidates flagged chooseOnly (Brave snippets, pasted text, artist-year fallbacks) are never auto-applied.
  if (event.startDate) {
    const autoEligible = merged.filter((c) => !c.chooseOnly);
    const pick = autoPick(autoEligible, event.startDate, event.venue, q.city);
    if (pick) {
      if (!reader && budgetRemaining() >= 6) {
        const placeStats = await addPlaces([pick], event.name, fetcher, {
          artistName: q.artistName,
          isAfterparty: q.isAfterparty,
          skipUrls: hydrateStats?.attemptedUrls,
        });
        placePagesFetched += placeStats.pagesFetched;
        placeFieldsResolved += placeStats.resolvedFields;
        if (placeStats.pagesFetched > 0 || placeStats.dedupedHosts > 0) {
          opts?.trace?.step('place_from_page', { ...placeStats });
        }
      }
      const near = nearMatches(pick, merged, { startDate: event.startDate, month: event.month, year, venue: event.venue, city: q.city });
      return done(
        { status: 'matched', candidates: [pick], notes, ...(near.length ? { nearMatches: near } : {}) },
        applyCandidate(event, pick, false),
      );
    }
    const hitsExist = autoEligible.some((c) => covers(c, event.startDate!));
    if (hitsExist && crowdedMetro(autoEligible, q.city).length) {
      notes.push('guardrail: the same act has more than one show in your area in this window; pick one.');
    }
  } else if (reader) {
    // Single-pass convergence for undated events during manual Deep search:
    // if full-page extraction corroborated an unambiguous date + venue (>= 2 sources, not chooseOnly),
    // apply empty fields in Run 1 instead of requiring a second Deep search press.
    const autoEligible = merged.filter((c) => !c.chooseOnly);
    if (
      autoEligible.length === 1 &&
      autoEligible[0].startDate &&
      autoEligible[0].venue &&
      autoEligible[0].sources.length >= 2 &&
      autoEligible[0].sources.some((s) => s.readBy === 'gemini')
    ) {
      const converged = autoEligible[0];
      return done({ status: 'matched', candidates: [converged], notes }, applyCandidate(event, converged, false));
    }
  }
  const shown = merged.slice(0, MAX_CANDIDATES);
  if (!reader && budgetRemaining() >= 6) {
    const placeStats = await addPlaces(shown, event.name, fetcher, {
      artistName: q.artistName,
      isAfterparty: q.isAfterparty,
      skipUrls: hydrateStats?.attemptedUrls,
    });
    placePagesFetched += placeStats.pagesFetched;
    placeFieldsResolved += placeStats.resolvedFields;
    if (placeStats.pagesFetched > 0 || placeStats.dedupedHosts > 0) {
      opts?.trace?.step('place_from_page', { ...placeStats });
    }
  }
  return done({ status: 'choose', candidates: shown, notes });
}

// The queued research message for a freshly saved event (ladder rungs 1 to 3: structured APIs
// and web search results read in code; never the reader model, which is rung 4).
// It runs only while the event is still waiting ('pending'): "Look again" or Fill gaps may have finished it
// first, and a second run must not overwrite that. Results follow researchEvent's rules (candidates; typed
// fields are never overwritten). Returns the saved event, or null when there was nothing to do.
export async function runQueuedResearch(
  store: {
    getEvent(id: string): Promise<LoggedEvent | null>;
    putEvent(event: LoggedEvent): Promise<void>;
    addIngestTrace?(row: IngestTraceRow): Promise<void>;
  },
  eventId: string,
  finders: DetailFinder[],
  fetcher: Fetcher,
  now: Date,
  catalog?: ResearchCatalog,
): Promise<LoggedEvent | null> {
  const startUsed = currentBudget()?.used ?? null;
  const event = await store.getEvent(eventId);
  if (!event || event.details.status !== 'pending') return null;
  const trace = startTrace('research', { eventId });
  try {
    const updated = await researchEvent(event, finders, fetcher, now, undefined, catalog, { trace });
    const commit = await commitBackgroundEventUpdate(store, eventId, {
      stillWanted: (latest) => latest.details.status === 'pending' && latest.details.checkedAt === event.details.checkedAt,
      buildNext: (latest) =>
        latest.updatedAt === event.updatedAt
          ? updated
          : {
              ...latest,
              startDate: latest.startDate ?? updated.startDate,
              endDate: latest.endDate ?? updated.endDate,
              venue: latest.venue ?? updated.venue,
              city: latest.city ?? updated.city,
              region: latest.region ?? updated.region,
              country: latest.country ?? updated.country,
              year: latest.year ?? updated.year,
              month: latest.startDate ?? updated.startDate ? undefined : (latest.month ?? updated.month),
              sources: { ...updated.sources, ...latest.sources },
              details: updated.details,
              editionId: latest.editionId ?? updated.editionId,
              updatedAt: updated.updatedAt,
            },
    });
    trace.step('bg_commit', { consumer: 'queued_research', outcome: commit.outcome, unlinked: commit.unlinked });
    return commit.event;
  } finally {
    const b = currentBudget();
    if (b && startUsed !== null) trace.subrequests(Math.max(0, b.used - startUsed));
    await trace.finish(typeof store.addIngestTrace === 'function' ? { addIngestTrace: store.addIngestTrace.bind(store) } : null);
  }
}

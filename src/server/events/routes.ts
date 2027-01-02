import { Router } from 'express';
import { startTrace } from '../telemetry/trace';
import { InputError, PipelineDeps } from '../lineup/pipeline';
import { BudgetExhausted, currentBudget, runReserved } from '../lineup/budget';
import { logServerError, redactSecrets } from '../lineup/http';
import { MusicBrainzUnavailableError } from '../lineup/musicbrainz';
import { JobRunner } from '../lineup/service';
import { DetailFinder, defaultFinders, dismissNearMatches, pickCandidate, researchCatalogFor, researchEvent, type DetailsLookupDiagnostics, type ResolutionOrigin } from './details';
import { geminiReader, type ReaderInference } from './detailsGemini';
import { parsePastedEventTextWithDiagnostics } from './pasteEventText';
import { clearPendingResolutionOrigin, tagNextResolutionTelemetry } from './activityLog';
import { isFormatKey } from '../../shared/formats';
import { guessFormat } from './formatGuess';
import { cityPoint, citySuggestions, placeGuess } from './place';
import { applyLinkedPatch, editionPlaceValue, ensureCaptured, loadTourSiblings, loadVenueFormats, recordOverrides, resetEventOverrides, resolveEvent, resolveEvents, unlinkEvent } from './inherit';
import { applyPatch, clashfinderChoices, EventPatch, lineupSummary, newEvent, newEventFromEdition, sortEvents, withTypedArtist, startBulkLookups, startLineupLookup } from './service';
import { enterTourOutcome, placeKey, splitArtistAndPlace } from '../tours/match';
import { tourStopChoices, typedArtistKey } from '../lineup/routes';
import { AcceptedBundleField, DetailCandidate, EVENT_FIELDS, EventField, LineupSummary, LoggedEvent } from './types';
import { isVerifiedStatus } from '../lineup/store/types';
import { recordWhoISawTicks } from '../canon/memberTick';
import { ensureDraftEdition } from '../canon/draftEdition';
import type { Edition, EditionHeader } from '../lineup/types';
import { editionCoversDate, findSeriesEditionMatches, upsertOccurrence } from '../canon/match';
import { parseEventInput } from './parse';
import { isAhead } from './attendance';
import { normalizeName } from '../lineup/normalizeName';
import { removeUnusedSeries } from '../entities/manage';
import { needsEntityRelink, putEventUnlinked } from '../entities/linkingStore';
import { findSeries } from '../lineup/seriesResolve';
import { sharedSeriesName } from '../../services/series';
import type { LineupStore } from '../lineup/store/types';
import { artistSuggestions, eventPerformers, nameArtistSuggestions, MAX_BULK_SUGGESTIONS, storedNameSuggestions } from './artists';
import type { LineupFacts } from './scale';
import { lookupWeather } from './weather';
import { weatherForEdition } from './editionWeather';
import { inferredFieldsFor, storeReaderInferences, type InferredField } from '../canon/inferences';
import { inferenceStanding, type InferenceStanding, voteInference } from '../canon/inferenceReview';
import type { InferenceVote } from '../lineup/types';
import { inferredBillingFor, type InferredBilling } from '../canon/inferredBilling';
import { undoActivity } from './undo';
import { currentMember } from '../auth/requestScope';

// A runner that can also run stage 1 research off the request (the Cloudflare queue).
// The Node runner has no such method; the browser then asks for research itself, as before.
// actor: the member who saved the event, so the consumer reads and writes that member's rows.
export interface DetailsManualRescueEvent {
  event: 'details_manual_rescue';
  fields: Array<'startDate' | 'venue'>;
  priorStatus: 'none' | 'needs_date' | 'resolved';
  hadDeepAttempt: boolean;
  hadAnchorHint: boolean;
  hadFormatHint: boolean;
}

const RESCUE_STATUSES = new Set<DetailsManualRescueEvent['priorStatus']>(['none', 'needs_date', 'resolved']);

// Zero-PII wide-event payload emitted when a user manually enters startDate or venue
// after Check Details already ran and returned zero usable candidates.
export function buildManualRescueEvent(
  before: LoggedEvent,
  patch: EventPatch & { import?: boolean },
): DetailsManualRescueEvent | null {
  if (patch.import === true) return null;
  const details = before.details;
  if (!details?.checkedAt) return null;
  if ((details.candidates?.length ?? 0) !== 0) return null;
  if (!RESCUE_STATUSES.has(details.status as DetailsManualRescueEvent['priorStatus'])) return null;
  const fields: Array<'startDate' | 'venue'> = [];
  const nextDate = typeof patch.startDate === 'string' ? patch.startDate.trim() : '';
  if (nextDate && nextDate !== (before.startDate ?? '').trim()) fields.push('startDate');
  const nextVenue = typeof patch.venue === 'string' ? patch.venue.trim() : '';
  if (nextVenue && nextVenue !== (before.venue ?? '').trim()) fields.push('venue');
  if (fields.length === 0) return null;
  const notes = details.notes ?? [];
  return {
    event: 'details_manual_rescue',
    fields,
    priorStatus: details.status as DetailsManualRescueEvent['priorStatus'],
    hadDeepAttempt: Boolean(details.deepSearchedAt) || notes.some((n) => /^gemini:/i.test(n)),
    hadAnchorHint: notes.some((n) => /^anchor:/i.test(n)),
    hadFormatHint: Boolean(before.format || guessFormat({ name: before.name })),
  };
}
// The shared series an event points at (logged_events.series_slug, 0058): its edition's series when the
// event shows that name, else the one shared series its own wording matches (findSeries), else none.
// The member's wording in `series` is never changed here.
export async function eventSeriesSlug(store: LineupStore, event: LoggedEvent, edition: EditionHeader | Edition | null): Promise<string | undefined> {
  const shown = resolveEvent(event, edition).series?.trim();
  if (!shown) return undefined;
  if (edition?.seriesSlug && edition.id === event.editionId && shown === sharedSeriesName(edition)) return edition.seriesSlug;
  return (await findSeries(store, shown))?.slug;
}

export interface ResearchActor {
  userId: string;
  role: 'owner' | 'member';
}
export type EventsRunner = JobRunner & { kickResearch?(eventId: string, actor?: ResearchActor): void | Promise<void> };

// /api/events: your event log. Stage 1 is capture plus details research;
// stage 2 starts a lineup lookup from a saved event.
export function eventsRouter(deps: PipelineDeps, runner: EventsRunner, finders: DetailFinder[] = defaultFinders()): Router {
  const router = Router();
  const fail = (res: any, err: unknown) => {
    const status = err instanceof InputError ? 400 : 500;
    if (status === 500) logServerError('eventsRouter', err);
    return res.status(status).json({ error: err instanceof Error ? err.message : String(err) });
  };
  const load = async (id: string, res: any) => {
    const event = await deps.store.getEvent(id);
    if (!event) res.status(404).json({ error: 'Event not found.' });
    return event;
  };
  // Minimum total subrequests needed for a full entity-linking save:
  // 4 entity-table reads + up to 3 entity writes + 3 putEvents calls + 1 getEvent re-read.
  const RELINK_SAVE_MIN_BUDGET = 11;
  // Central save helper: skips the 4-table entity scan when updating an existing event without
  // entity-linked field changes (Rule #6), falls back to putEventUnlinked when remaining budget
  // cannot fit a full relink (preserving the 4-call reserve contract), and tolerates a
  // BudgetExhausted on the post-write getEvent re-read after putEvent has already committed.
  const saveEvent = async (event: LoggedEvent, before?: LoggedEvent): Promise<LoggedEvent> => {
    const needsRelink = !before || needsEntityRelink(before, event);
    const b = currentBudget();
    const totalLeft = b ? b.limit - b.used : Number.POSITIVE_INFINITY;
    if (!needsRelink || (before && totalLeft < RELINK_SAVE_MIN_BUDGET)) {
      await putEventUnlinked(deps.store, event);
      return event;
    }
    await deps.store.putEvent(event);
    try {
      return (await deps.store.getEvent(event.id)) ?? event;
    } catch (err) {
      if (err instanceof BudgetExhausted) return event;
      throw err;
    }
  };
  const canonicalCandidate = (e: EditionHeader): DetailCandidate => {
    const raw: Record<string, string | undefined> = {
      name: e.name,
      startDate: e.startDate ?? undefined,
      endDate: e.endDate ?? undefined,
      venue: e.venue ?? undefined,
      city: editionPlaceValue(e, 'city'),
      region: editionPlaceValue(e, 'region'),
      country: editionPlaceValue(e, 'country'),
    };
    const cleanFacts = Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string' && v.trim())) as Partial<
      Record<'name' | EventField, string>
    >;
    const fields = EVENT_FIELDS.filter((f) => Boolean(cleanFacts[f]));
    return {
      id: e.id,
      editionId: e.id,
      ...(e.seriesName ? { seriesName: e.seriesName } : {}),
      ...(e.weekends?.length ? { weekends: e.weekends } : {}),
      ...cleanFacts,
      sources: [{ sourceType: 'promoter', sourceUrl: '', fields }],
    };
  };
  // The tour nights as pick-list candidates (no link is made here).
  const tourCandidates = async (editionIds: string[]): Promise<DetailCandidate[]> => {
    const out: DetailCandidate[] = [];
    for (const id of editionIds) {
      const edition = await deps.store.getEdition(id);
      if (edition) out.push(canonicalCandidate(edition));
    }
    return out;
  };

  const completeEditionLink = async (
    event: LoggedEvent,
    edition: Edition,
  ): Promise<{ event: LoggedEvent; job?: Awaited<ReturnType<typeof startLineupLookup>>['job'] }> => {
    let current = event;
    let job: Awaited<ReturnType<typeof startLineupLookup>>['job'] | undefined;
    try {
      // The lookup reads the edition's facts through inheritance; the stored event keeps only what was typed.
      const seen = resolveEvent(event, edition);
      const linked = await startLineupLookup(deps, { ...seen, year: seen.year ?? edition.year });
      current = await saveEvent({ ...event, lineupJobId: linked.event.lineupJobId, updatedAt: linked.event.updatedAt }, event);
      job = linked.job;
    } catch (err) {
      // The plain saved event stands.
      console.warn('eventsRouter: completeEditionLink lookup failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
    }
    // Weather is one record per edition: copied when the edition has one, otherwise looked up once and
    // kept on the edition. Never re-run from here, and a failure never fails the save.
    try {
      const got = await weatherForEdition(deps.store, edition, current, deps.fetcher, deps.now());
      if (got.weather) {
        current = await saveEvent({ ...current, weather: got.weather, updatedAt: deps.now().toISOString() }, current);
      }
    } catch (err) {
      // No weather is stored.
      console.warn('eventsRouter: weatherForEdition failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
    }
    const [venueFormats, tourSiblings] = await Promise.all([
      loadVenueFormats(deps.store, [edition]),
      loadTourSiblings(deps.store, [edition]),
    ]);
    return { event: resolveEvent(current, edition, venueFormats, tourSiblings), job };
  };

  router.get('/events', async (_req, res) => {
    try {
      const bundle = deps.store.getMemberEventsBundle ? await deps.store.getMemberEventsBundle() : null;
      if (bundle) {
        const hasLinked = bundle.events.some((e) => Boolean(e.editionId));
        const events = sortEvents(
          hasLinked
            ? resolveEvents(bundle.events, bundle.headers, bundle.venueFormats, bundle.tourSiblings)
            : bundle.events,
        );
        const lineups: Record<string, LineupSummary> = {};
        for (const s of bundle.jobSummaries) {
          if (!s.eventId) continue;
          lineups[s.eventId] = {
            jobId: s.id,
            status: s.status,
            actCount: s.actCount,
            waitingReason: s.waitingReason,
            nextAttemptAt: s.nextAttemptAt,
          };
        }
        const editions: Record<string, LineupFacts> = {};
        for (const e of events) if (e.editionId && bundle.byEdition[e.editionId]) editions[e.id] = bundle.byEdition[e.editionId];
        return res.json({ events, lineups, editions });
      }
      const raw = deps.store.listEventSummaries ? await deps.store.listEventSummaries() : await deps.store.listEvents();
      // A linked event shows its edition's value unless you overrode that field (inherit.ts).
      const linkedIds = [...new Set(raw.map((e) => e.editionId).filter((id): id is string => Boolean(id)))];
      const jobIds = raw.map((e) => e.lineupJobId).filter((id): id is string => Boolean(id));
      const [headers, summaries, byEdition] = await Promise.all([
        linkedIds.length ? deps.store.getEditionHeaders(linkedIds) : Promise.resolve([]),
        deps.store.getJobSummaries
          ? deps.store.getJobSummaries(jobIds)
          : deps.store.getJobs(jobIds).then((jobs) =>
              jobs.map((job) => ({
                id: job.id,
                eventId: job.eventId,
                ...lineupSummary(job),
              })),
            ),
        deps.store.editionLineupFacts(linkedIds),
      ]);
      const [venueFormats, tourSiblings] = linkedIds.length
        ? await Promise.all([
            loadVenueFormats(deps.store, headers),
            loadTourSiblings(deps.store, headers),
          ])
        : [undefined, undefined];
      const events = sortEvents(linkedIds.length ? resolveEvents(raw, headers, venueFormats, tourSiblings) : raw);
      const lineups: Record<string, LineupSummary> = {};
      for (const s of summaries) {
        if (!s.eventId) continue;
        lineups[s.eventId] = {
          jobId: s.id,
          status: s.status,
          actCount: s.actCount,
          waitingReason: s.waitingReason,
          nextAttemptAt: s.nextAttemptAt,
        };
      }
      const editions: Record<string, LineupFacts> = {};
      for (const e of events) if (e.editionId && byEdition[e.editionId]) editions[e.id] = byEdition[e.editionId];
      res.json({ events, lineups, editions });
    } catch (err) {
      fail(res, err);
    }
  });

  // Saves at once; the client then asks for details research. With { editionId }
  // (you tapped a canonical edition), the event is copied from that confirmed
  // edition and its lineup is linked, with no research and no network calls.
  router.post('/events', async (req, res) => {
    try {
      const text = String(req.body?.text ?? '');
      if (typeof req.body?.editionId !== 'string') {
        const draft = ensureCaptured(newEvent(text, deps.now()));
        const parsed = parseEventInput(draft.input);
        // Tour stops first (docs/specs/tour-ingestion-v1.md): one stop links at once, several are choices, none falls through.
        const choices = await tourStopChoices(deps.store, draft.input, []);
        const tourStops = choices.tourStops;
        const tourOutcome = enterTourOutcome(tourStops);
        if (tourOutcome === 'link') {
          const edition = await deps.store.getEdition(tourStops[0].editionId);
          if (edition) {
            const inferredWeekend = parsed.weekend ?? (parsed.startDate ? editionCoversDate(edition, parsed.startDate).weekend : undefined);
            const linked = await saveEvent(
              withTypedArtist(newEventFromEdition(text, edition, deps.now(), inferredWeekend), edition, choices.artistKey),
            );
            const { event: shown, job } = await completeEditionLink(linked, edition);
            return res.status(201).json(job ? { event: shown, job } : { event: shown });
          }
        }
        if (tourOutcome === 'choose') {
          const candidates = await tourCandidates(tourStops.map((s) => s.editionId));
          const event = await saveEvent({
            ...draft,
            details: {
              status: 'candidates',
              candidates,
              notes: [tourNightsNote(tourStops.length, null, null, 'Pick yours, or enter your own date.', draft.input)],
            },
          });
          return res.status(201).json({ event });
        }
        const rawMatches = await findSeriesEditionMatches(deps.store, parsed);
        const matches = parsed.month && !parsed.startDate
          ? rawMatches.filter((m) => {
              const dates = m.weekends?.length
                ? m.weekends.flatMap((w) => [w.startDate, w.endDate].filter((d): d is string => Boolean(d)))
                : [m.startDate, m.endDate].filter((d): d is string => Boolean(d));
              return !dates.length || dates.some((d) => Number(d.slice(5, 7)) === parsed.month);
            })
          : rawMatches;

        if (matches.length === 1) {
          const edition = await deps.store.getEdition(matches[0].id);
          if (edition && isVerifiedStatus(edition.status)) {
            const inferredWeekend = parsed.weekend ?? (parsed.startDate ? editionCoversDate(edition, parsed.startDate).weekend : undefined);
            const linked = await saveEvent(newEventFromEdition(text, edition, deps.now(), inferredWeekend));
            const { event: shown, job } = await completeEditionLink(linked, edition);
            return res.status(201).json(job ? { event: shown, job } : { event: shown });
          }
        }

        if (matches.length >= 2) {
          const canonicalCandidates = matches.map(canonicalCandidate);
          const event = await saveEvent({
            ...draft,
            details: {
              status: 'candidates',
              candidates: canonicalCandidates,
              notes: ['Matched multiple canonical series editions; pick one or dismiss to search web.'],
            },
          });
          return res.status(201).json({ event });
        }

        const event = await saveEvent(draft);
        // Stage 1 never waits on research: the save is done, and research runs from the queue. If the
        // send fails the event stays 'pending' and the save stands. Only when asked (research: true, the capture
        // bar): list imports do not research. Without a queue, the browser asks.
        const trace = startTrace('save', { eventId: event.id });
        if (req.body?.research !== true || !runner.kickResearch) {
          trace.step('saved', { research: 'not_asked' });
          await trace.finish(deps.store); // +1 subrequest on the save request
          return res.status(201).json({ event });
        }
        try {
          const member = currentMember();
          await runner.kickResearch(event.id, member ? { userId: member.userId, role: member.role === 'owner' ? 'owner' : 'member' } : undefined);
          trace.step('saved', { research: 'queued' });
          await trace.finish(deps.store); // +1 subrequest on the save request
          return res.status(201).json({ event, research: 'queued' });
        } catch {
          trace.step('saved', { research: 'pending' });
          await trace.finish(deps.store); // +1 subrequest on the save request
          return res.status(201).json({ event, research: 'pending' });
        }
      }
      const edition = await deps.store.getEdition(req.body.editionId);
      // A tour night is provisional until verified; a picked one links like Enter does (docs/specs/tour-ingestion-v1.md).
      const pickable = edition && (isVerifiedStatus(edition.status) || (edition.seriesKind === 'tour' && edition.status !== 'draft'));
      if (!edition || !pickable) return res.status(404).json({ error: 'Edition not found.' });
      const weekendOpt = typeof req.body?.weekend === 'number' ? req.body.weekend : undefined;
      const typedKey = edition.seriesKind === 'tour' ? await typedArtistKey(deps.store, text) : null;
      const event = await saveEvent(withTypedArtist(newEventFromEdition(text, edition, deps.now(), weekendOpt), edition, typedKey));
      const { event: shown, job } = await completeEditionLink(event, edition);
      return res.status(201).json(job ? { event: shown, job } : { event: shown });
    } catch (err) {
      fail(res, err);
    }
  });

  // Recently deleted shows, kept 90 days. Listed before /events/:id so "deleted" is not read as an id.
  router.get('/events/deleted', async (_req, res) => {
    try {
      res.json({ events: await deps.store.listDeletedEvents() });
    } catch (err) {
      fail(res, err);
    }
  });

  // Undo one Log row. 409 says why it was left alone, so the Log can tell you.
  // The body says whether the vault is unlocked; anything but `vaultLocked: false` counts as locked.
  router.post('/activity/:id/undo', async (req, res) => {
    try {
      const out = await undoActivity(deps.store, req.params.id, req.body?.vaultLocked !== false);
      if (out.ok) return res.status(204).end();
      res.status(out.reason === 'not-found' ? 404 : 409).json({ error: out.reason });
    } catch (err) {
      fail(res, err);
    }
  });

  // The Log: every save, delete and restore, paginated and filterable. Kept one year.
  const VALID_ACTIONS = new Set(['create', 'update', 'delete', 'restore', 'undo']);
  router.get('/activity', async (req, res) => {
    try {
      const limit = Math.min(Math.max(Number(req.query.limit) || 25, 1), 200);
      const offset = Math.max(Number(req.query.offset) || 0, 0);
      const rawAction = typeof req.query.action === 'string' ? req.query.action : '';
      const action = VALID_ACTIONS.has(rawAction) ? (rawAction as import('./activityLog').ActivityAction) : undefined;
      const eventId = typeof req.query.eventId === 'string' && req.query.eventId.trim() ? req.query.eventId.trim() : undefined;
      const sort = req.query.sort === 'asc' ? 'asc' : 'desc';
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      let eventIds: string[] | undefined;
      if (q) {
        const needle = q.toLowerCase();
        const [active, deleted] = await Promise.all([deps.store.listEvents(), deps.store.listDeletedEvents()]);
        eventIds = [...active, ...deleted]
          .filter((e) => e.name.toLowerCase().includes(needle))
          .map((e) => e.id);
      }
      const page = await deps.store.listActivityPage({
        limit,
        offset,
        action,
        eventId,
        eventIds,
        fieldQuery: q || undefined,
        sort,
      });
      res.json(page);
    } catch (err) {
      fail(res, err);
    }
  });

  // Delete permanently: only a show already in Recently deleted can be erased.
  router.post('/events/:id/erase', async (req, res) => {
    try {
      const erased = await deps.store.eraseDeletedEvent(req.params.id);
      if (!erased) return res.status(404).json({ error: 'Not in Recently deleted.' });
      res.status(204).end();
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/events/trash/empty', async (_req, res) => {
    try {
      res.json({ removed: await deps.store.emptyTrash() });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/events/:id/restore', async (req, res) => {
    try {
      const restored = await deps.store.restoreEvent(req.params.id);
      if (!restored) return res.status(404).json({ error: 'Not in Recently deleted.' });
      res.status(204).end();
    } catch (err) {
      fail(res, err);
    }
  });

  // Lightweight poll for active lookups and pending research across events.
  router.get('/events/poll', async (req, res) => {
    try {
      const rawIds = typeof req.query.ids === 'string' ? req.query.ids : '';
      const ids = rawIds.split(',').map((s) => s.trim()).filter(Boolean);
      if (ids.length === 0) {
        return res.json({ jobs: [], pendingIds: [] });
      }
      const eventLookups = await Promise.all(ids.map((id) => deps.store.getEvent(id)));
      const events = eventLookups.filter((e): e is LoggedEvent => Boolean(e));
      const pendingIds = events.filter((e) => e.details?.status === 'pending').map((e) => e.id);
      const jobIdsFromEvents = events.map((e) => e.lineupJobId).filter((id): id is string => Boolean(id));
      const missedIds = ids.filter((_, idx) => !eventLookups[idx]);
      const allJobIds = [...new Set([...jobIdsFromEvents, ...missedIds])];
      const jobs = allJobIds.length
        ? deps.store.getJobSummaries
          ? await deps.store.getJobSummaries(allJobIds)
          : await deps.store.getJobs(allJobIds)
        : [];
      for (const e of events) {
        if (e.lineupJobId) {
          const j = jobs.find((job) => job.id === e.lineupJobId);
          if (j && !j.eventId) j.eventId = e.id;
        }
      }
      res.json({ jobs, pendingIds });
    } catch (err) {
      fail(res, err);
    }
  });

  // Lightweight poll for a single event's job and research status (never selects candidate JSONB).
  router.get('/events/:id/poll', async (req, res) => {
    try {
      const event = await deps.store.getEvent(req.params.id);
      if (!event) return res.status(404).json({ error: 'Event not found.' });
      let job: unknown = null;
      if (event.lineupJobId) {
        if (deps.store.getJobSummaries) {
          const summaries = await deps.store.getJobSummaries([event.lineupJobId]);
          job = summaries[0] ?? null;
        } else {
          job = await deps.store.getJob(event.lineupJobId);
        }
      }
      if (job && !(job as { eventId?: string }).eventId) (job as { eventId?: string }).eventId = event.id;
      res.json({ job, detailsStatus: event.details?.status });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/events/:id', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      const job = event.lineupJobId ? await deps.store.getJob(event.lineupJobId) : null;
      const edition = event.editionId ? await deps.store.getEdition(event.editionId) : null;
      const seenNames = await deps.store.listSeenArtistNames();
      const past = seenNames
        .filter((name) => normalizeName(name).length >= 4)
        .map((name) => ({ name, sourceType: 'user' as const }));
      const suggestions = artistSuggestions(event, [...eventPerformers(event, job, edition), ...past]);
      const [venueFormats, tourSiblings] = edition
        ? await Promise.all([
            loadVenueFormats(deps.store, [edition]),
            loadTourSiblings(deps.store, [edition]),
          ])
        : [undefined, undefined];
      const resolved = resolveEvent(event, edition, venueFormats, tourSiblings);
      // Inferred values are a display aid: a failed lookup shows none and never fails the request.
      let inferred: Record<string, InferredField & { votes: number; standing: InferenceStanding }> = {};
      let inferredBilling: Record<string, InferredBilling> = {};
      if (edition) {
        try {
          const rows = await deps.store.listEditionInferences(edition.id);
          const shown = Object.entries(inferredFieldsFor(resolved, rows)).flatMap(([field, f]) => {
            const inf = f ? rows.find((r) => r.id === f.inferenceId) : undefined;
            return f && inf ? [{ field, f, inf }] : [];
          });
          // One read for every shown value. Before migration 0057 the votes table is missing, so they count as 0.
          let votes: InferenceVote[] = [];
          try {
            votes = await deps.store.listInferenceVotesFor(shown.map((s) => s.inf.id));
          } catch (err) {
            console.warn('inference votes not loaded', err instanceof Error ? err.name : 'error');
          }
          for (const { field, f, inf } of shown) {
            const own = votes.filter((v) => v.inferenceId === inf.id);
            inferred[field] = { ...f, votes: new Set(own.map((v) => v.memberId)).size, standing: inferenceStanding(inf, own) };
          }
          inferredBilling = inferredBillingFor(rows, edition);
        } catch (err) {
          console.warn('inferred values not loaded', err instanceof Error ? err.name : 'error');
        }
      }
      res.json({ event: resolved, job, edition, suggestions, inferred, inferredBilling });
    } catch (err) {
      fail(res, err);
    }
  });

  // Format and house rules on the event's linked edition (docs/specs/format-and-badges.md). The owner writes;
  // a member fills an empty Format or, when one is set, proposes a change for the owner.
  router.post('/events/:id/format', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      if (!event.editionId) return res.status(409).json({ error: 'Link this event to an edition first.' });
      const { cleanChoice, setEditionFormat } = await import('./formatWrite');
      const choice = cleanChoice(req.body);
      if (typeof choice === 'string') return res.status(400).json({ error: choice });
      const member = currentMember();
      const r = await setEditionFormat(deps.store, event.editionId, choice, {
        role: !member || member.role === 'owner' ? 'owner' : 'member',
        userId: member?.userId,
      });
      if (!r.ok) return res.status(r.status).json({ error: r.error });
      if (!r.applied) return res.json({ proposed: true });
      const venueFormats = await loadVenueFormats(deps.store, [r.edition]);
      res.json({ proposed: false, event: resolveEvent(event, r.edition, venueFormats) });
    } catch (err) {
      fail(res, err);
    }
  });

  // An act's set type on the event's linked edition (docs/specs/special-set-types.md). The owner writes or clears;
  // a member fills an empty set. A member's different pick is answered with personal: true and kept on their seen act.
  router.post('/events/:id/set', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      if (!event.editionId) return res.status(409).json({ error: 'Link this event to an edition first.' });
      const { cleanSetChoice, setActSet } = await import('./setWrite');
      const choice = cleanSetChoice(req.body);
      if (typeof choice === 'string') return res.status(400).json({ error: choice });
      const member = currentMember();
      const r = await setActSet(deps.store, event.editionId, choice, { role: !member || member.role === 'owner' ? 'owner' : 'member' });
      if (!r.ok) return res.status(r.status).json({ error: r.error });
      if (!r.applied) return res.json({ personal: true });
      res.json({ personal: false, edition: r.edition });
    } catch (err) {
      fail(res, err);
    }
  });

  // A member's Verify tap on an inferred value of the event's linked edition. Two different members verify it.
  router.post('/events/:id/inferences/:inferenceId/verify', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      const member = currentMember();
      if (!member?.userId) return res.status(403).json({ error: 'Sign in to verify a value.' });
      if (member.role === 'owner') return res.status(400).json({ error: 'The owner confirms an inferred value instead.' });
      if (!event.editionId) return res.status(400).json({ error: 'That event is not linked to an edition.' });
      const r = await voteInference(deps.store, req.params.inferenceId, member.userId, event.editionId);
      if (!r.ok) return res.status(409).json({ error: r.reason });
      res.json({ votes: r.votes, verified: r.verified });
    } catch (err) {
      fail(res, err);
    }
  });

  router.patch('/events/:id', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      let edition: EditionHeader | null = event.editionId
        ? deps.store.getEditionHeader
          ? await deps.store.getEditionHeader(event.editionId)
          : await deps.store.getEdition(event.editionId)
        : null;
      const body = (req.body ?? {}) as EventPatch & { import?: boolean };
      // `import: true` (list import, Sheets): an event not yet edited takes these values as what was first imported.
      const { event: patched, changes } = applyLinkedPatch(event, edition, body, deps.now(), { recapture: body.import === true });
      let updated = patched;
      if (body.seen && event.seen?.length && updated.seen?.length) {
        const priorIds = new Map(event.seen.filter((s) => s.artistId).map((s) => [`${s.key}\u0000${s.name}`, s.artistId!]));
        const priorGuestIds = new Map(
          event.seen.flatMap((s) => (s.guests ?? []).filter((g) => g.artistId).map((g) => [`${g.key}\u0000${g.name}`, g.artistId!] as const)),
        );
        updated = {
          ...updated,
          seen: updated.seen.map((s) => {
            const artistId = s.artistId ?? priorIds.get(`${s.key}\u0000${s.name}`);
            const guests = s.guests?.map((g) => {
              const gId = g.artistId ?? priorGuestIds.get(`${g.key}\u0000${g.name}`);
              return gId ? { ...g, artistId: gId } : g;
            });
            return {
              ...s,
              ...(artistId ? { artistId } : {}),
              ...(guests ? { guests } : {}),
            };
          }),
        };
      }
      if (body.series !== undefined) {
        const seriesSlug = await eventSeriesSlug(deps.store, patched, edition).catch((err) => {
          console.warn('shared series not found', err instanceof Error ? err.name : 'error');
          return patched.seriesSlug;
        });
        const { seriesSlug: _old, ...rest } = patched;
        updated = seriesSlug ? { ...rest, seriesSlug } : rest;
      }
      let stored = await saveEvent(updated, event);
      await recordOverrides(deps.store, stored, changes);
      // The series it had may now be used by no event (a part-typed name, or a changed one): remove that record, logged and undoable.
      if (body.series !== undefined && event.series && normalizeName(event.series) !== normalizeName(stored.series ?? '')) {
        await removeUnusedSeries(deps.store, { names: [event.series] }).catch((err) => console.warn('unused series not removed', err instanceof Error ? err.name : 'error'));
      }
      // An unlinked dated event with Who I Saw acts gets a draft shared edition, then links to it.
      // A failure here never fails the save.
      if (!edition && body.seen) {
        try {
          const d = await ensureDraftEdition(deps.store, stored, deps.now());
          if (d) {
            stored = await saveEvent(d.event, stored);
            edition = d.edition;
          }
        } catch (err) {
          console.warn('draft edition not made', err instanceof Error ? err.name : 'error');
        }
      }
      // The event is already saved; a failed shared write must not fail the save. The tick is retried on the next save.
      if (edition && body.seen && stored.seen?.some((s) => s.from === 'you' && s.key)) {
        await recordWhoISawTicks(deps.store, edition, stored.seen ?? []).catch((err) => console.warn('member tick not recorded', err instanceof Error ? err.name : 'error'));
      }
      const rescue = buildManualRescueEvent(event, body);
      if (rescue) console.log(JSON.stringify(rescue));
      const [venueFormats, tourSiblings] = edition
        ? await Promise.all([
            loadVenueFormats(deps.store, [edition]),
            loadTourSiblings(deps.store, [edition]),
          ])
        : [undefined, undefined];
      res.json({ event: resolveEvent(stored, edition, venueFormats, tourSiblings) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Clear explicit post-link overrides so a linked event inherits canonical edition/series taxonomy again.
  router.post('/events/:id/reset-canon', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      if (!event.editionId) return res.status(400).json({ error: 'That event is not linked to an edition.' });
      const edition = deps.store.getEditionHeader
        ? await deps.store.getEditionHeader(event.editionId)
        : await deps.store.getEdition(event.editionId);
      const fields = Array.isArray(req.body?.fields) ? req.body.fields : undefined;
      const updated = resetEventOverrides(event, edition, deps.now(), fields);
      const stored = await saveEvent(updated, event);
      const [venueFormats, tourSiblings] = edition
        ? await Promise.all([
            loadVenueFormats(deps.store, [edition]),
            loadTourSiblings(deps.store, [edition]),
          ])
        : [undefined, undefined];
      res.json({ event: resolveEvent(stored, edition, venueFormats, tourSiblings) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Detach from the shared edition. Fields fall back to your override, else what you first typed.
  router.post('/events/:id/unlink', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      if (!event.editionId) return res.status(400).json({ error: 'That event is not linked to an edition.' });
      const updated = unlinkEvent(event, deps.now());
      res.json({ event: await saveEvent(updated, event) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Change date (docs/specs/tour-ingestion-v1.md, Feature 2): unlink, never link the same night again on its own,
  // then link to the other night you pick, or save the date you were there. A date that is not on the tour adds one
  // owner review row (kind tour_stop) with no member id. An identical open row is not added twice.
  // The tour's other nights at the same place in the same year, for "Different date" on a linked tour night.
  // Shared editions only (names, dates, venues); nothing personal.
  router.get('/events/:id/tour-nights', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      const night = event.editionId ? await deps.store.getEdition(event.editionId) : null;
      if (!night || night.seriesKind !== 'tour' || !night.seriesSlug) return res.json({ nights: [] });
      const place = placeKey(night.venue ?? '');
      const headers = await deps.store.listEditionsBySeriesSlugs!([night.seriesSlug]);
      const nights = headers
        .filter((h) => h.year === night.year && h.id !== night.id && h.status !== 'draft' && h.startDate && (!place || placeKey(h.venue ?? '') === place))
        .sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? ''))
        .map((h) => ({ editionId: h.id, name: h.name, startDate: h.startDate!, venue: h.venue ?? null }));
      res.json({ nights });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/events/:id/change-date', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      if (!event.editionId) return res.status(400).json({ error: 'Only a linked event has a night to change.' });
      const rejectedId = event.editionId;
      const rejected = await deps.store.getEdition(rejectedId);
      const date = typeof req.body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date) ? req.body.date : undefined;
      const otherId = typeof req.body?.editionId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(req.body.editionId) ? req.body.editionId : undefined;
      if (!date && !otherId) return res.status(400).json({ error: 'Give the new date, or the other night.' });
      const now = deps.now();
      const unlinked = unlinkEvent(event, now);
      const declined = [...new Set([...(unlinked.details?.autoLinkDeclined ?? []), rejectedId])];
      const base: LoggedEvent = { ...unlinked, details: { ...unlinked.details, autoLinkDeclined: declined } };
      const onTour = Boolean(rejected && rejected.seriesKind === 'tour' && rejected.seriesSlug);

      let targetId = otherId;
      if (!targetId && date && onTour && rejected) {
        const stops = await deps.store.tourSuggest({
          artistKeys: rejected.subjectKey ? [rejected.subjectKey] : [],
          place: placeKey(rejected.venue ?? ''),
          startDate: date,
          exclude: declined,
          limit: 5,
        });
        if (stops.length === 1) targetId = stops[0].editionId;
        if (stops.length > 1) {
          const candidates = await tourCandidates(stops.map((s) => s.editionId));
          const saved = await saveEvent({ ...base, startDate: date, details: { ...base.details, status: 'candidates', candidates, notes: [tourNightsNote(stops.length, rejected.subjectKey ? (rejected.performances.find((p) => p.artistKey === rejected.subjectKey)?.name ?? null) : null, rejected.venue ?? null, 'Pick yours.')] } }, event);
          return res.json({ event: saved });
        }
        if (stops.length === 0) {
          // Not on the tour: the correction makes a provisional night from the night left behind (name,
          // the new date, venue, city, state; nothing personal), the show links to it, and the owner review row points
          // at it, once per open tour and date. "Add to tour" in the inbox then puts this same night into the tour.
          const made = await upsertOccurrence(deps.store, {
            name: rejected.name,
            startDate: date,
            venue: rejected.venue,
            city: rejected.city,
            region: rejected.region,
            subjectKey: rejected.subjectKey,
            externalIds: [],
            trust: 'provisional',
            actor: 'member:entry',
            reason: 'Member correction: a night not on the tour',
          });
          const night = made.edition && made.edition.id !== rejectedId && !declined.includes(made.edition.id) ? made.edition : null;
          const open = await deps.store.listReviewItems({ status: 'open', kind: 'tour_stop' });
          const seriesSlug = rejected.seriesSlug as string;
          const already = open.some((r) => (r.payload as Record<string, unknown>)?.seriesSlug === seriesSlug && (r.payload as Record<string, unknown>)?.date === date);
          if (!already) {
            await deps.store.addReviewItem({
              kind: 'tour_stop',
              eventId: event.id,
              ...(night ? { editionId: night.id } : {}),
              payload: { seriesSlug, date, venueText: rejected.venue ?? '' },
            });
          }
          if (night) {
            const full = (await deps.store.getEdition(night.id)) ?? night;
            const linkedDraft: LoggedEvent = {
              ...base,
              startDate: date,
              editionId: full.id,
              overrides: {},
              details: { ...base.details, status: 'matched', candidates: [] },
              updatedAt: now.toISOString(),
            };
            const saved = await saveEvent(linkedDraft, event);
            const { event: shown, job } = await completeEditionLink(saved, full);
            return res.json(job ? { event: shown, job } : { event: shown });
          }
        }
      }

      if (targetId) {
        const other = await deps.store.getEdition(targetId);
        if (!other || other.status === 'draft' || (onTour && other.seriesSlug !== rejected?.seriesSlug)) {
          return res.status(404).json({ error: 'That night is not on this tour.' });
        }
        const linkedDraft: LoggedEvent = {
          ...base,
          editionId: other.id,
          overrides: {},
          details: { ...base.details, status: 'matched', candidates: [] },
          updatedAt: now.toISOString(),
        };
        const saved = await saveEvent(linkedDraft, event);
        const { event: shown, job } = await completeEditionLink(saved, other);
        return res.json(job ? { event: shown, job } : { event: shown });
      }

      res.json({ event: await saveEvent(applyPatch(base, { startDate: date ?? null }, now), event) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.delete('/events/:id', async (req, res) => {
    try {
      await deps.store.deleteEvent(req.params.id);
      res.status(204).end();
    } catch (err) {
      fail(res, err);
    }
  });

  // Stage 1 research: structured sources and search results read in code,
  // finished within the request. { useGemini: true } (you chose "Look again
  // with Gemini") also has Gemini read the pages found.
  router.post('/events/:id/details', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      let reader;
      const inferred: ReaderInference[] = [];
      if (req.body?.useGemini === true) {
        if (!deps.reader) throw new InputError('Gemini is not set up on this server.');
        reader = geminiReader(deps.reader, event.id, deps.now, { onInferences: (list) => inferred.push(...list) });
      }
      const searchQuery = typeof req.body?.searchQuery === 'string' && req.body.searchQuery.trim() ? req.body.searchQuery.trim() : undefined;
      const trace = startTrace('research', { eventId: event.id });
      let diagnostics: DetailsLookupDiagnostics | undefined;
      const updated = await researchEvent(event, finders, deps.fetcher, deps.now(), reader, undefined, {
        trace,
        store: deps.store,
        onDiagnostics: (d) => { diagnostics = d; },
        ...(searchQuery ? { searchQuery } : {}),
      });
      try {
        await trace.finish(deps.store);
      } catch (err) {
        if (!(err instanceof BudgetExhausted)) throw err;
      }
      const saved = await runReserved(() => saveEvent(updated, event));
      // Reader inferences go to the shared edition, so only the owner (or a single-user install) writes them.
      const member = currentMember();
      if (inferred.length && saved.editionId && (!member || member.role === 'owner')) {
        try {
          const edition = await deps.store.getEdition(saved.editionId);
          if (edition) await storeReaderInferences(deps.store, edition, inferred);
        } catch (err) {
          console.warn('reader inferences not stored', err instanceof Error ? err.name : 'error');
        }
      }
      let responseEvent = saved;
      if (saved.editionId) {
        try {
          const edition = await runReserved(() =>
            deps.store.getEditionHeader ? deps.store.getEditionHeader(saved.editionId!) : deps.store.getEdition(saved.editionId!),
          );
          if (edition) {
            const venueFormats = await loadVenueFormats(deps.store, [edition]).catch(() => undefined);
            responseEvent = resolveEvent(saved, edition, venueFormats);
          }
        } catch (err) {
          if (!(err instanceof BudgetExhausted)) {
            console.warn('edition hydration skipped', err instanceof Error ? err.name : 'error');
          }
        }
      }
      if (diagnostics) {
        const used = currentBudget()?.used;
        if (typeof used === 'number') diagnostics.subrequestsUsed = used;
        console.log(JSON.stringify(diagnostics));
      }
      res.json({ event: responseEvent, ...(diagnostics ? { diagnostics } : {}) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Inline "Paste event / ticket text" escape hatch (copied AXS confirmations, RA blurbs, IG captions).
  // Extracts a chooseOnly candidate locally without writing pasted text to source_documents.
  router.post('/events/:id/details/paste', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      const raw = typeof req.body?.text === 'string' ? req.body.text : '';
      if (!raw.trim()) return res.status(400).json({ error: 'Paste some event or ticket text first.' });
      const { candidate: c, diagnostics } = parsePastedEventTextWithDiagnostics(raw, event.year);
      if (!c) {
        console.log(JSON.stringify(diagnostics));
        return res.status(400).json({ error: "Couldn't find a date, venue, or city in that text.", diagnostics });
      }
      const nowIso = deps.now().toISOString();
      const updated: LoggedEvent = {
        ...event,
        details: {
          ...event.details,
          status: 'choose',
          checkedAt: nowIso,
          candidates: [c, ...(event.details.candidates ?? [])],
          notes: [...(event.details.notes ?? []), `pasted: extracted ${c.sources[0].fields.join(', ')} from pasted text.`],
        },
        updatedAt: nowIso,
      };
      const saved = await saveEvent(updated, event);
      console.log(JSON.stringify(diagnostics));
      res.json({ event: saved, diagnostics });
    } catch (err) {
      fail(res, err);
    }
  });

  // Pick a suggestion ({ candidateId }), take some of its fields
  // ({ candidateId, fields }), apply an Enrichment Bundle, or dismiss them all ({}).
  const RESOLUTION_ORIGINS = new Set<ResolutionOrigin>([
    'catalog_tier0',
    'structured',
    'fallback',
    'deep_page',
    'snippet',
    'pasted',
    'manual',
  ]);
  const AFTERPARTY_TITLE_RE = /\b(after\s*party|afterparty|pre\s*party|preparty)\b/i;
  router.post('/events/:id/details/pick', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      // "Keep mine" (Stage 5.3): removes the near matches and changes nothing else.
      if (req.body?.keepMine === true) return res.json({ event: await saveEvent(dismissNearMatches(event, deps.now()), event) });
      const fields = Array.isArray(req.body?.fields) ? req.body.fields : undefined;
      const candidateId = typeof req.body?.candidateId === 'string' ? req.body.candidateId : undefined;
      const rawOrigin = typeof req.body?.resolutionOrigin === 'string' ? (req.body.resolutionOrigin as ResolutionOrigin) : undefined;
      const resolutionOrigin = rawOrigin && RESOLUTION_ORIGINS.has(rawOrigin) ? rawOrigin : undefined;
      const cand = candidateId ? event.details.candidates.find((x) => x.id === candidateId) : undefined;
      const isAfterparty =
        AFTERPARTY_TITLE_RE.test(event.name ?? '') ||
        cand?.inferredFormat?.format === 'afterparty' ||
        cand?.inferredFormat?.format === 'pre_party';
      const isTier23Origin = resolutionOrigin === 'snippet' || resolutionOrigin === 'pasted' || cand?.origin === 'snippet' || cand?.origin === 'pasted';
      const saveWithTelemetry = async (
        ev: LoggedEvent,
        acceptedFields?: AcceptedBundleField[],
        performersAddedCount?: number,
      ) => {
        if (resolutionOrigin || acceptedFields?.length) {
          tagNextResolutionTelemetry(ev.id, {
            resolutionOrigin: resolutionOrigin ?? 'structured',
            acceptedFields,
            performersAddedCount,
          });
        }
        try {
          return await saveEvent(ev, event);
        } finally {
          clearPendingResolutionOrigin(ev.id);
        }
      };

      const computeAcceptedFields = (before: LoggedEvent, after: LoggedEvent, performersAddedCount: number): AcceptedBundleField[] => {
        const out: AcceptedBundleField[] = [];
        if (after.startDate && after.startDate !== before.startDate) out.push('date');
        if (after.endDate && after.endDate !== before.endDate) out.push('endDate');
        if (after.venue && after.venue !== before.venue) out.push('venue');
        if (after.region && after.region !== before.region) out.push('region');
        if (after.format && after.format !== before.format) out.push('format');
        if (after.series && after.series !== before.series) out.push('series');
        if (performersAddedCount > 0) out.push('performers');
        return out;
      };

      // Apply optional personal Enrichment Bundle extras (format with replaceFormat guard,
      // series, endDate, region, and matched personal logged_event_sets via event.seen).
      // Never mutates event.name, captured.name, overrides.name, canonical_artists, or shared performances.
      const applyBundleExtras = (base: LoggedEvent): { event: LoggedEvent; performersAddedCount: number } => {
        let next: LoggedEvent = base;
        let performersAddedCount = 0;

        const rawEndDate = typeof req.body?.endDate === 'string' ? req.body.endDate.trim() : undefined;
        if (rawEndDate && /^\d{4}-\d{2}-\d{2}$/.test(rawEndDate) && !next.endDate) {
          next = { ...next, endDate: rawEndDate };
        }
        const rawRegion = typeof req.body?.region === 'string' ? req.body.region.trim() : undefined;
        if (rawRegion && !next.region) {
          next = { ...next, region: rawRegion };
        }
        const rawFormat = typeof req.body?.format === 'string' ? req.body.format.trim() : undefined;
        const replaceFormat = req.body?.replaceFormat === true;
        if (rawFormat && isFormatKey(rawFormat)) {
          if (event.format == null || event.format === '') {
            next = { ...next, format: rawFormat };
          } else if (event.format !== rawFormat && replaceFormat) {
            next = { ...next, format: rawFormat };
          }
          // If event.format === rawFormat, leave unchanged (omitted from acceptedFields).
          // If event.format differs and !replaceFormat, server guard ignores the overwrite.
        }
        const rawSeriesName =
          typeof req.body?.seriesName === 'string' && req.body.seriesName.trim()
            ? req.body.seriesName.trim()
            : cand?.seriesName?.trim();
        if (rawSeriesName && !next.series && !isAfterparty) {
          next = { ...next, series: rawSeriesName };
        }

        // Personal logged_event_sets staging (artist_key is NOT NULL in migration 0093,
        // so server ignores artistKey === null and never inserts into canonical_artists).
        if (Array.isArray(req.body?.performers) && req.body.performers.length > 0) {
          const existingSeen = Array.isArray(next.seen) ? [...next.seen] : [];
          const existingKeys = new Set(existingSeen.map((s) => normalizeName(s.key || s.name)).filter(Boolean));
          for (const item of req.body.performers) {
            if (!item || typeof item !== 'object') continue;
            const artistKey = typeof item.artistKey === 'string' ? item.artistKey.trim() : '';
            if (!artistKey) continue; // NOT NULL constraint on logged_event_sets.artist_key
            const normKey = normalizeName(artistKey);
            if (!normKey || existingKeys.has(normKey)) continue;
            const displayName = typeof item.rawName === 'string' && item.rawName.trim() ? item.rawName.trim() : artistKey;
            existingSeen.push({ key: normKey, name: displayName, from: 'lineup' });
            existingKeys.add(normKey);
            performersAddedCount += 1;
          }
          if (performersAddedCount > 0) {
            next = { ...next, seen: existingSeen };
          }
        }

        return { event: next, performersAddedCount };
      };

      // Tier 0/1 verified edition link only when NOT an afterparty and NOT a Tier 2/3 snippet/pasted origin.
      if (cand?.editionId && !fields?.length && !isAfterparty && !isTier23Origin) {
        const edition = await deps.store.getEdition(cand.editionId);
        if (!edition || !isVerifiedStatus(edition.status)) return res.status(404).json({ error: 'Edition not found.' });
        const base = ensureCaptured(event);
        const parsed = parseEventInput(base.input ?? '');
        const rawWeekend =
          base.weekend ??
          parsed.weekend ??
          (base.startDate ? editionCoversDate(edition, base.startDate).weekend : undefined);
        let weekend: number | undefined;
        if (rawWeekend !== undefined && Number.isInteger(rawWeekend) && rawWeekend >= 1 && rawWeekend <= 9) {
          if (edition.weekends && edition.weekends.length > 1) {
            if (edition.weekends.some((w) => w.weekend === rawWeekend)) weekend = rawWeekend;
          } else {
            weekend = rawWeekend;
          }
        }
        const nowIso = deps.now().toISOString();
        const linkedBase: LoggedEvent = {
          ...base,
          editionId: edition.id,
          overrides: {},
          ...(weekend !== undefined ? { weekend } : {}),
          details: { ...base.details, status: 'matched', candidates: [] },
          updatedAt: nowIso,
        };
        const { event: linkedDraft, performersAddedCount } = applyBundleExtras(linkedBase);
        if (!linkedDraft.attendance && isAhead(resolveEvent(linkedDraft, edition), nowIso.slice(0, 10))) {
          linkedDraft.attendance = 'planned';
        }
        const acceptedFields = computeAcceptedFields(event, linkedDraft, performersAddedCount);
        const saved = await saveWithTelemetry(linkedDraft, acceptedFields, performersAddedCount);
        const { event: shown, job } = await completeEditionLink(saved, edition);
        return res.json(job ? { event: shown, job } : { event: shown });
      }
      const picked = pickCandidate(event, candidateId, deps.now(), fields);
      const { event: updated, performersAddedCount } = applyBundleExtras(picked);
      const acceptedFields = computeAcceptedFields(event, updated, performersAddedCount);
      let stored = await saveWithTelemetry(updated, acceptedFields, performersAddedCount);
      // An unlinked event that now has a full start date from the picked candidate gets a draft shared edition,
      // matching PATCH /events/:id. A failure here never fails the pick.
      let edition: Edition | null = null;
      if (!stored.editionId && stored.startDate) {
        try {
          const d = await ensureDraftEdition(deps.store, stored, deps.now());
          if (d) {
            stored = await saveEvent(d.event, stored);
            edition = d.edition;
          }
        } catch (err) {
          console.warn('draft edition not made', err instanceof Error ? err.name : 'error');
        }
      }
      if (edition) {
        const [venueFormats, tourSiblings] = await Promise.all([
          loadVenueFormats(deps.store, [edition]),
          loadTourSiblings(deps.store, [edition]),
        ]);
        return res.json({ event: resolveEvent(stored, edition, venueFormats, tourSiblings) });
      }
      res.json({ event: stored });
    } catch (err) {
      fail(res, err);
    }
  });

  // Dismiss canonical series candidates and proceed with external Stage 1 research.
  router.post('/events/:id/details/dismiss-canon', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      const nowIso = deps.now().toISOString();
      const remaining = event.details.candidates.filter((c) => !c.editionId);
      const cleared: LoggedEvent = {
        ...event,
        details: {
          status: 'pending',
          candidates: remaining,
          notes: event.details.notes,
          skipCanon: true,
        },
        updatedAt: nowIso,
      };
      const saved = await saveEvent(cleared, event);
      const member = currentMember();
      if (runner.kickResearch) {
        try {
          await runner.kickResearch(
            saved.id,
            member ? { userId: member.userId, role: member.role === 'owner' ? 'owner' : 'member' } : undefined,
          );
          return res.json({ event: saved, research: 'queued' });
        } catch (err) {
          // Fall back to inline external research if queue dispatch fails.
          console.warn('eventsRouter: kickResearch queue fallback:', redactSecrets(err instanceof Error ? err.message : String(err)));
        }
      }
      const catalog = researchCatalogFor(
        member ? (member.role === 'owner' ? 'owner' : 'member') : undefined,
        member?.userId,
        deps.store,
      );
      const trace = startTrace('research', { eventId: saved.id });
      const updated = await researchEvent(saved, finders, deps.fetcher, deps.now(), undefined, { ...catalog, skipCanon: true }, { trace });
      try {
        await trace.finish(deps.store);
      } catch (err) {
        if (!(err instanceof BudgetExhausted)) throw err;
      }
      res.json({ event: await runReserved(() => saveEvent(updated, saved)) });
    } catch (err) {
      fail(res, err);
    }
  });

  // The weather on the event's days, when you ask. Returns { event, note }:
  // the event gains weather only when the archive had it.
  router.post('/events/:id/weather', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      const { weather, note } = await lookupWeather(event, deps.fetcher, deps.now());
      if (!weather) return res.json({ event, note });
      const updated = { ...event, weather, updatedAt: deps.now().toISOString() };
      res.json({ event: await saveEvent(updated, event) });
    } catch (err) {
      fail(res, err);
    }
  });

  // City suggestions as you type ("Las Vegas, NV").
  router.get('/places/cities', async (req, res) => {
    try {
      res.json({ cities: await citySuggestions(String(req.query.q ?? ''), deps.fetcher) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Where a city you stored is, for the map (?city=Las Vegas, NV&country=).
  router.get('/places/point', async (req, res) => {
    try {
      const city = String(req.query.city ?? '').slice(0, 200);
      const country = req.query.country ? String(req.query.country).slice(0, 100) : undefined;
      res.json({ point: await cityPoint(city, country, deps.fetcher) });
    } catch (err) {
      fail(res, err);
    }
  });

  // The state and country a stored city is in, offered for one tap
  // (?city=Las Vegas&region=&country=). Never saved here.
  router.get('/places/guess', async (req, res) => {
    try {
      const q = (k: string, max: number) => (req.query[k] ? String(req.query[k]).slice(0, max) : undefined);
      res.json(await placeGuess({ city: q('city', 200) ?? '', region: q('region', 100), country: q('country', 100) }, deps.fetcher));
    } catch (err) {
      fail(res, err);
    }
  });

  // Parts of the event's name that MusicBrainz knows as artists, offered as
  // one tap. Separate from GET /events/:id because it waits on MusicBrainz.
  router.get('/events/:id/name-artists', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      res.json({ suggestions: await nameArtistSuggestions(event, deps.fetcher) });
    } catch (err) {
      if (err instanceof MusicBrainzUnavailableError) {
        return res.status(200).json({ suggestions: [], unavailable: true });
      }
      fail(res, err);
    }
  });

  // Name suggestions for many events ({ ids }), from stored data only.
  router.post('/events/name-artists', async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
      if (ids.length > MAX_BULK_SUGGESTIONS) throw new InputError(`At most ${MAX_BULK_SUGGESTIONS} events at a time.`);
      res.json({ suggestions: await storedNameSuggestions(deps.store, ids) });
    } catch (err) {
      fail(res, err);
    }
  });

  // Stage 2 for several events at once ({ ids }), from the Table. Queued only;
  // the worker (or the Cloudflare cron) drains them one at a time.
  router.post('/events/lineups', async (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
      res.status(201).json(await startBulkLookups(deps, ids));
    } catch (err) {
      fail(res, err);
    }
  });

  // Stage 2: find who played. Optional { lineupUrl } points at a known page.
  router.post('/events/:id/lineup', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      const result = await startLineupLookup(deps, event, req.body?.lineupUrl, { replaceConfirmed: req.body?.replaceConfirmed === true });
      if (result.job.status === 'queued') await runner.kick(result.job.id);
      res.status(201).json(result);
    } catch (err) {
      fail(res, err);
    }
  });

  // Stage 2 from a set-times page the owner pasted: { url, text }. The link is never requested; the lookup runs only
  // the pasted source (docs/specs/pasted-set-times.md). Owner only until Charlie widens it.
  router.post('/events/:id/lineup/paste', async (req, res) => {
    try {
      const member = currentMember();
      if (member && member.role !== 'owner') return res.status(403).json({ error: 'Only the owner can paste set times for now.' });
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      if (!/^https?:\/\/\S+$/i.test(url)) throw new InputError('Add the link of the page you copied the set times from.');
      if (!text.trim()) throw new InputError('Paste the set times text.');
      const event = await load(req.params.id, res);
      if (!event) return;
      const result = await startLineupLookup(deps, event, undefined, { pasted: { url, text } });
      if (result.job.status === 'queued') await runner.kick(result.job.id);
      res.status(201).json(result);
    } catch (err) {
      fail(res, err);
    }
  });

  // Stage 2: every Clashfinder version that matches, for the "Not this version?" pick.
  router.get('/events/:id/lineup/versions', async (req, res) => {
    try {
      const event = await load(req.params.id, res);
      if (!event) return;
      res.json({ versions: await clashfinderChoices(deps, event) });
    } catch (err) {
      fail(res, err);
    }
  });

  return router;
}

// "3 nights for Max Styler at Shrine Expo Hall. Pick yours." The artist and place come from the night left behind,
// or from what was typed ("Max Styler at Shrine"); without either it says "3 nights match".
export function tourNightsNote(count: number, artist: string | null, venue: string | null, ask: string, typed?: string): string {
  let who = artist;
  let where = venue;
  if ((!who || !where) && typed) {
    const parsed = parseEventInput(typed);
    const split = parsed.venue ? { artist: parsed.name, place: parsed.venue } : splitArtistAndPlace(parsed.name);
    if (split) {
      who = who ?? split.artist;
      where = where ?? split.place;
    }
  }
  const lead = who && where ? `${count} nights for ${who} at ${where}.` : `${count} nights match.`;
  return `${lead} ${ask}`;
}

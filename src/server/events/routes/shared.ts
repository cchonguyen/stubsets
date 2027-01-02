import { InputError, PipelineDeps } from '../../lineup/pipeline';
import { BudgetExhausted, currentBudget } from '../../lineup/budget';
import { logServerError, redactSecrets } from '../../lineup/http';
import { JobRunner } from '../../lineup/service';
import { DetailFinder } from '../details';
import { guessFormat } from '../formatGuess';
import { editionPlaceValue, loadTourSiblings, loadVenueFormats, resolveEvent } from '../inherit';
import { EventPatch, startLineupLookup } from '../service';
import { splitArtistAndPlace } from '../../tours/match';
import { DetailCandidate, EVENT_FIELDS, EventField, LoggedEvent } from '../types';
import type { Edition, EditionHeader } from '../../lineup/types';
import { parseEventInput } from '../parse';
import { needsEntityRelink, putEventUnlinked } from '../../entities/linkingStore';
import { findSeries } from '../../lineup/seriesResolve';
import { sharedSeriesName } from '../../../services/series';
import type { LineupStore } from '../../lineup/store/types';
import { weatherForEdition } from '../editionWeather';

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

export interface EventRouteContext {
  deps: PipelineDeps;
  runner: EventsRunner;
  finders: DetailFinder[];
  fail: (res: any, err: unknown) => any;
  load: (id: string, res: any) => Promise<LoggedEvent | null | undefined>;
  saveEvent: (event: LoggedEvent, before?: LoggedEvent) => Promise<LoggedEvent>;
  canonicalCandidate: (e: EditionHeader) => DetailCandidate;
  tourCandidates: (editionIds: string[]) => Promise<DetailCandidate[]>;
  completeEditionLink: (
    event: LoggedEvent,
    edition: Edition,
  ) => Promise<{ event: LoggedEvent; job?: Awaited<ReturnType<typeof startLineupLookup>>['job'] }>;
}

// Minimum total subrequests needed for a full entity-linking save:
// 4 entity-table reads + up to 3 entity writes + 3 putEvents calls + 1 getEvent re-read.
const RELINK_SAVE_MIN_BUDGET = 11;

export function createEventRouteContext(deps: PipelineDeps, runner: EventsRunner, finders: DetailFinder[]): EventRouteContext {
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
  // Central save helper: skips the 4-table entity scan when updating an existing event without
  // entity-linked field changes, falls back to putEventUnlinked when remaining budget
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

  return { deps, runner, finders, fail, load, saveEvent, canonicalCandidate, tourCandidates, completeEditionLink };
}

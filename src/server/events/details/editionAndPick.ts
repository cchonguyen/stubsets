import type { Fetcher } from '../../lineup/types';
import { createRateLimitedFetcher } from '../../lineup/http';
import { InputError } from '../../lineup/pipeline';
import type { GuardedReader } from '../../reader/guardedReader';
import { geminiReader } from '../detailsGemini';
import { DetailCandidate, DetailsStatus, EventDetails, EventField, EVENT_FIELDS, LoggedEvent } from '../types';
import { DetailFinder, DetailQuery, DetailReader, MAX_CANDIDATES } from './diagnostics';
import { defaultFinders } from './finders';
import { addPlaces, applyCandidate, autoPick, groupWeekendCandidates, mergeCandidates, rankCandidates } from './candidates';

// "Keep mine" removes the near matches and changes nothing else.
export function dismissNearMatches(event: LoggedEvent, now: Date): LoggedEvent {
  const details: EventDetails = { ...event.details };
  delete details.nearMatches;
  return { ...event, details, updatedAt: now.toISOString() };
}

export function pickCandidate(event: LoggedEvent, candidateId: string | undefined, now: Date, fields?: EventField[]): LoggedEvent {
  const c = candidateId ? event.details.candidates.find((x) => x.id === candidateId) : undefined;
  // A near match is taken only as a whole (no fields), so it is looked up only then.
  const near = candidateId && !c && !fields?.length ? event.details.nearMatches?.find((x) => x.id === candidateId) : undefined;
  if (candidateId && !c && !near) throw new InputError('That suggestion is no longer available.');
  // One field you chose to take from a confirmed suggestion ("Use this"):
  // the suggestion stays as it was, and the other near matches are dropped.
  if (c && fields?.length) {
    if (fields.some((f) => !EVENT_FIELDS.includes(f))) throw new InputError('Unknown field.');
    const details: EventDetails = { ...event.details };
    delete details.nearMatches;
    return { ...applyCandidate(event, c, true, fields), details, updatedAt: now.toISOString() };
  }
  if (near) {
    // A near match replaces what the automatic fill gave. A field the fill gave that the near match
    // lacks is cleared first, then the near match is applied like your own pick.
    const filled = event.details.candidates[0];
    const cleared: LoggedEvent = { ...event, sources: { ...event.sources } };
    if (filled) {
      for (const f of EVENT_FIELDS) {
        const src = event.sources[f];
        if (!src || src.sourceType === 'user') continue;
        const fromFilled = filled.sources.some((s) => s.sourceUrl === src.sourceUrl && s.fields.includes(f));
        if (!fromFilled || near[f]) continue;
        cleared[f] = undefined;
        delete cleared.sources[f];
      }
    }
    const applied = applyCandidate(cleared, near, true);
    const details: EventDetails = { ...event.details, status: 'resolved', candidates: [near] };
    delete details.nearMatches;
    return { ...applied, details, updatedAt: now.toISOString() };
  }
  const base = c ? applyCandidate(event, c, true) : event;
  const details: EventDetails = { ...event.details, status: 'resolved', candidates: c ? [c] : [] };
  delete details.nearMatches;
  return {
    ...base,
    details,
    updatedAt: now.toISOString(),
  };
}

export interface EditionFactsDetailsInput {
  id: string;
  name: string;
  startDate?: string | null;
  endDate?: string | null;
  venue?: string | null;
  city?: string | null;
  country?: string | null;
  year?: number | null;
}

export interface ResearchEditionOptions {
  fetcher?: Fetcher;
  now?: Date | (() => Date);
  reader?: GuardedReader | DetailReader | null;
  detailReader?: DetailReader;
  useGemini?: boolean;
}

export interface EditionDetailsResult {
  status: DetailsStatus;
  candidates: DetailCandidate[];
  notes: string[];
  checkedAt: string;
}

// Check details for canonical edition facts (draft or stored). Runs finders and optional guarded Gemini reader
// without touching logged_events or personal store.
export async function researchEditionFacts(
  input: EditionFactsDetailsInput,
  finders: DetailFinder[] = defaultFinders(),
  options?: ResearchEditionOptions,
): Promise<EditionDetailsResult> {
  const now = typeof options?.now === 'function' ? options.now() : options?.now ?? new Date();
  const checkedAt = now.toISOString();
  const fetcher = options?.fetcher ?? createRateLimitedFetcher();
  const name = (input.name ?? '').trim();
  const parsedStartDateYear = input.startDate ? Number(input.startDate.slice(0, 4)) : undefined;
  const year = (input.year && Number.isInteger(input.year))
    ? input.year
    : (parsedStartDateYear && Number.isInteger(parsedStartDateYear) ? parsedStartDateYear : undefined);

  let reader = options?.detailReader;
  if (options?.useGemini === true && !reader) {
    if (!options?.reader) throw new InputError('Deep search is not set up on this server.');
    if ('read' in options.reader && typeof options.reader.read === 'function') {
      reader = options.reader as DetailReader;
    } else {
      reader = geminiReader(options.reader as GuardedReader, input.id, () => now);
    }
  } else if (!reader && options?.reader && 'read' in options.reader && typeof options.reader.read === 'function') {
    reader = options.reader as DetailReader;
  }

  const enabled = finders.filter((f) => f.enabled() && (year || f.withoutYear));
  if (!enabled.length && !reader) {
    return year
      ? { status: 'off', candidates: [], notes: ['No event source is configured.'], checkedAt }
      : { status: 'needs_date', candidates: [], notes: ['Add when it was (a year is enough) to look it up.'], checkedAt };
  }

  if (!name) {
    return { status: 'none', candidates: [], notes: ['Event name is required to look it up.'], checkedAt };
  }

  const q: DetailQuery = {
    name,
    year,
    startDate: input.startDate ?? undefined,
    endDate: input.endDate ?? undefined,
    venue: input.venue ?? undefined,
    city: input.city ?? undefined,
    ...(year ? { fullYearWindow: true } : {}),
  };

  const found: DetailCandidate[] = [];
  const notes: string[] = [];
  const search = async (query: DetailQuery) => {
    const settled = await Promise.allSettled(enabled.map((f) => f.find(query, fetcher)));
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        found.push(...r.value);
        notes.push(`${enabled[i].id}: ${r.value.length} match(es) for "${query.name}".`);
      } else {
        notes.push(`${enabled[i].id} failed: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
      }
    });
  };
  await search(q);

  if (reader) {
    const urls = found.flatMap((c) => c.sources.filter((s) => s.sourceType === 'discovered' && s.sourceUrl).map((s) => s.sourceUrl!));
    found.push(...(await reader.read(q, [...new Set(urls)], fetcher, notes)));
  }

  const merged = rankCandidates(mergeCandidates(found), input.venue ?? undefined);
  const grouped = rankCandidates(groupWeekendCandidates(merged, name), input.venue ?? undefined);

  if (!grouped.length) {
    return year
      ? { status: 'none', candidates: [], notes, checkedAt }
      : { status: 'needs_date', candidates: [], notes: [...notes, 'No dates found; add when it was (a year is enough).'], checkedAt };
  }

  if (input.startDate) {
    const pick = autoPick(grouped, input.startDate, input.venue ?? undefined, input.city ?? undefined);
    if (pick) {
      await addPlaces([pick], name, fetcher);
      return { status: 'matched', candidates: [pick], notes, checkedAt };
    }
  }

  const shown = grouped.slice(0, MAX_CANDIDATES);
  await addPlaces(shown, name, fetcher);
  return { status: 'choose', candidates: shown, notes, checkedAt };
}

import type { Edition, SourceType } from '../../lineup/types';
import type { LineupStore } from '../../lineup/store/types';
import { normalizeName, seriesSlugFor } from '../../lineup/text';
import { editionCoversDate, matchEdition as matchCatalog, upsertOccurrence } from '../../canon/match';
import { memberEntryPlace } from '../../canon/draftEdition';
import { resolvedEditionDates } from '../inherit';
import { candidateId } from '../backgroundCommit';
import { cleanSeriesName, tourSuffixVariants } from '../../lineup/seriesResolve';
import { guessFormat } from '../formatGuess';
import type { BlurbStore, DecomposedBlurb } from '../blurb';
import { DetailCandidate, EVENT_FIELDS, LoggedEvent, StagedPerformer } from '../types';
import { MAX_CANDIDATES } from './diagnostics';
import { applyCandidate, covers } from './candidates';

// The shared catalog. Optional: callers without it behave exactly as before.
// persist: rung 2 may write dated occurrences to shared editions. It is off unless the caller turns it on
// (owner or system path), because a member's notice for shared editions is not approved yet.
export interface ResearchCatalog {
  store: LineupStore;
  persist?: boolean;
  // persistOwn: the person's own typed name, full date, venue and city may create a `provisional` shared edition.
  // On for everyone (member notice version 2); see persistOwnEntry.
  persistOwn?: boolean;
  actor?: string;
  skipCanon?: boolean;
}

// Who may write shared editions from research: the owner, or single-user mode (no userId). A member never does
// (the member notice for shared editions is not approved). Rung 1 is read-only and runs for everyone.
export function researchCatalogFor(role: 'owner' | 'member' | undefined, userId: string | undefined, store: LineupStore): ResearchCatalog {
  return { store, persist: !userId || role === 'owner', persistOwn: true, actor: 'system:research' };
}

export const catalogDay = (e: Edition, date: string) => editionCoversDate(e, date).matched;

// Rung 1: a verified catalog edition for this event. External IDs first (at most one lookup, from a source link
// this event already holds), then date + venue + subject (matchEdition). Worst case 3 store calls.
export async function catalogHit(event: LoggedEvent, catalog: ResearchCatalog): Promise<Edition | null> {
  const externalIds = Object.values(event.sources)
    .filter((s): s is NonNullable<typeof s> => Boolean(s?.sourceUrl) && (s!.sourceType === 'ticketmaster' || s!.sourceType === 'clashfinder'))
    .slice(0, 1)
    .map((s) => ({ source: s.sourceType, externalId: s.sourceUrl! }));
  if (!externalIds.length && !event.startDate) return null;
  const m = await matchCatalog(catalog.store, {
    name: event.name,
    startDate: event.startDate,
    venue: event.venue,
    city: event.city,
    subjectKey: seriesSlugFor(event.name),
    externalIds,
  });
  if (m.kind !== 'same') return null; // ambiguous or suggested matches are never auto-used
  const e = m.edition;
  if (e.status !== 'verified' && e.status !== 'confirmed') return null;
  if (event.year && e.year !== event.year) return null;
  if (event.startDate) {
    const cov = editionCoversDate(e, event.startDate);
    if (cov.matched && event.weekend && cov.weekend !== undefined && cov.weekend !== event.weekend) return null;
  }
  return e;
}

export function editionCandidate(e: Edition, weekend?: number): DetailCandidate {
  const dates = resolvedEditionDates(e, weekend);
  const facts = {
    name: e.name,
    startDate: dates.startDate,
    endDate: dates.endDate,
    venue: e.venue,
    city: e.city,
    region: e.region,
    country: e.country,
  };
  const clean = Object.fromEntries(Object.entries(facts).filter(([, v]) => typeof v === 'string' && v.trim())) as Omit<DetailCandidate, 'id' | 'sources'>;
  // The catalog edition is the source; SourceType has no 'edition', so the stored FieldSource is rewritten by the caller.
  return {
    id: candidateId({ editionId: e.id }),
    editionId: e.id,
    ...(e.seriesName ? { seriesName: e.seriesName } : {}),
    ...(e.weekends?.length ? { weekends: e.weekends } : {}),
    ...clean,
    sources: [{ sourceType: 'promoter', sourceUrl: '', fields: EVENT_FIELDS.filter((f) => clean[f]) }],
  };
}

// Rung 2 persistence (docs/architecture/08-sources.md): only Ticketmaster and Clashfinder results,
// only name, date, venue, city and the source link as external id, as `provisional`. Never setlist.fm, never
// the member's typed values (the data comes from the candidate), never personal fields. At most ONE occurrence
// per message: the first Ticketmaster/Clashfinder candidate covering the event's own date (used only to choose,
// never stored from the event). Worst case 11 store calls: 3 match + venue + key check + 3 write + external id + 2 suggestion.
const PERSISTABLE: SourceType[] = ['ticketmaster', 'clashfinder'];

// Takes the finders' raw candidates (one source each), never merged ones, so a setlist.fm or web value can
// not ride along in a merged candidate.
export async function persistOccurrence(event: LoggedEvent, raw: DetailCandidate[], catalog: ResearchCatalog, notes: string[]): Promise<void> {
  if (!catalog.persist || !event.startDate) return;
  const c = raw.find((m) => m.startDate && m.name && covers(m, event.startDate!) && m.sources.length === 1 && PERSISTABLE.includes(m.sources[0].sourceType));
  if (!c) return;
  const src = c.sources[0];
  try {
    const r = await upsertOccurrence(catalog.store, {
      name: c.name!,
      startDate: c.startDate,
      endDate: c.endDate,
      venue: c.venue,
      city: c.city,
      region: c.region,
      country: c.country,
      subjectKey: seriesSlugFor(c.name!),
      externalIds: src.sourceUrl ? [{ source: src.sourceType, externalId: src.sourceUrl }] : [],
      trust: 'provisional',
      actor: catalog.actor ?? 'system:research',
      reason: `Dated occurrence from ${src.sourceType} during event research`,
    });
    notes.push(`catalog: ${r.action} a shared occurrence from ${src.sourceType}.`);
  } catch (err) {
    notes.push(`catalog write failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// A member's (or the owner's) own entry may create a `provisional` shared edition. Only the typed
// name, a full YYYY-MM-DD start date, venue, city and state (each only if the person typed it or their own ticket email
// gave it, memberEntryPlace; notice version 3); no external ids,
// no country, no end date, never personal fields. Actor 'member:entry' carries no user id. A provisional source
// only fills empty fields of a matched edition, so it never changes another edition. Runs only inside the
// research queue message, never in save. Worst case 8 store calls: 3 match + venue + key check + 3 write
// (no external ids, no suggestion beyond the 2 queued ones counted in persistOccurrence's 11).
export async function persistOwnEntry(event: LoggedEvent, catalog: ResearchCatalog, notes: string[]): Promise<void> {
  if (!catalog.persistOwn || !event.startDate || !/^\d{4}-\d{2}-\d{2}$/.test(event.startDate) || !event.name.trim()) return;
  try {
    const r = await upsertOccurrence(catalog.store, {
      name: event.name,
      startDate: event.startDate,
      ...memberEntryPlace(event),
      subjectKey: seriesSlugFor(event.name),
      externalIds: [],
      trust: 'provisional',
      actor: 'member:entry',
      reason: 'Member entry',
    });
    notes.push(`catalog: ${r.action} a provisional shared edition from your entry.`);
  } catch (err) {
    notes.push(`catalog write of your entry failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// Tier 0 local edition resolution with unique-edition short-circuit guardrail:
// Short-circuit external search ONLY when seriesSlug + explicit year (and !isAfterparty) resolves
// to exactly 1 verified/confirmed non-cancelled edition (or event.startDate disambiguates to 1).
// If 2+ verified editions exist for that series+year (e.g. W1/W2), emit all as chooseOnly without short-circuiting.
export async function resolveTier0SeriesEditions(args: {
  event: LoggedEvent;
  activeStore: BlurbStore | undefined;
  blurb: DecomposedBlurb;
  year: number | undefined;
  skipCanon: boolean;
  notes: string[];
}): Promise<{
  shortCircuitResult?: { status: 'matched' | 'choose'; candidates: DetailCandidate[]; event?: LoggedEvent };
  extraCandidates: DetailCandidate[];
  tier0ShortCircuit: boolean;
}> {
  const { event, activeStore, blurb, year, skipCanon, notes } = args;
  if (
    skipCanon ||
    blurb.isAfterparty ||
    !blurb.seriesSlug ||
    !year ||
    typeof activeStore?.listEditionsBySeriesSlugs !== 'function'
  ) {
    return { extraCandidates: [], tier0ShortCircuit: false };
  }
  try {
    const seriesEditions = await activeStore.listEditionsBySeriesSlugs([blurb.seriesSlug]);
    let verified = seriesEditions.filter(
      (ed) =>
        ed.year === year &&
        !ed.cancelled &&
        (ed.status === 'verified' || ed.status === 'confirmed'),
    );
    if (event.startDate) {
      const covering = verified.filter((ed) => ed.startDate === event.startDate);
      if (covering.length > 0) verified = covering;
    }
    const tier0Candidates: DetailCandidate[] = verified.map((ed) => {
      const fields = EVENT_FIELDS.filter((f) => Boolean(ed[f]));
      return {
        id: candidateId({ editionId: ed.id }),
        editionId: ed.id,
        seriesSlug: blurb.seriesSlug,
        seriesName: blurb.seriesName,
        ...(ed.name ? { name: ed.name } : {}),
        ...(ed.startDate ? { startDate: ed.startDate } : {}),
        ...(ed.endDate ? { endDate: ed.endDate } : {}),
        ...(ed.venue ? { venue: ed.venue } : {}),
        ...(ed.city ? { city: ed.city } : {}),
        ...(ed.region ? { region: ed.region } : {}),
        ...(ed.country ? { country: ed.country } : {}),
        ...(blurb.inferredFormat ? { inferredFormat: blurb.inferredFormat } : {}),
        origin: 'catalog_tier0' as const,
        chooseOnly: true,
        sources: [{ sourceType: 'promoter' as SourceType, sourceUrl: '', fields }],
      };
    });
    if (tier0Candidates.length === 1) {
      const only = tier0Candidates[0];
      if (event.startDate && only.startDate === event.startDate) {
        const filled = applyCandidate(event, only, false);
        const isSingleWeekend = !(only.weekends && only.weekends.length > 1);
        const linkedFilled =
          !event.editionId && only.editionId && isSingleWeekend ? { ...filled, editionId: only.editionId } : filled;
        notes.push(`tier0: matched unique verified edition for series ${blurb.seriesName ?? blurb.seriesSlug} (${year}).`);
        return {
          shortCircuitResult: { status: 'matched', candidates: [{ ...only, chooseOnly: false }], event: linkedFilled },
          extraCandidates: [],
          tier0ShortCircuit: true,
        };
      }
      notes.push(`tier0: matched unique verified edition for series ${blurb.seriesName ?? blurb.seriesSlug} (${year}).`);
      return {
        shortCircuitResult: { status: 'choose', candidates: [only] },
        extraCandidates: [],
        tier0ShortCircuit: true,
      };
    }
    if (tier0Candidates.length >= 2) {
      notes.push(`tier0: ${tier0Candidates.length} verified editions for series ${blurb.seriesName ?? blurb.seriesSlug} (${year}); offering all without short-circuit.`);
      return { extraCandidates: tier0Candidates, tier0ShortCircuit: false };
    }
  } catch {
    // Tier 0 lookup is best-effort; never block external research.
  }
  return { extraCandidates: [], tier0ShortCircuit: false };
}

const NOISE_PERFORMER_RE =
  /^(?:doors?(?:\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?|tba|tbd|more tba|special guests?|local support|support tba|presents?|all ages|21\+|18\+|vip|ga|general admission)$|\bpresents?\b$/i;

const isNoisyPerformerName = (name: string): boolean => {
  const t = name.trim();
  if (t.length < 2) return true;
  return NOISE_PERFORMER_RE.test(t);
};

const stripTitleTails = (raw: string): string =>
  raw
    .replace(/\s*[·|]\s*.*$/, '')
    .replace(/\s*-\s*on the\b.*$/i, '')
    .replace(/,\s*[A-Za-z .'-]+(?:,\s*[A-Z]{2})?$/, '')
    .trim();

// Batched post-resolution series matching, venue defaultFormat lookup, performer staging, and format guessing.
export async function enrichCandidatesWithStore(args: {
  candidates: DetailCandidate[];
  activeStore: BlurbStore | undefined;
  blurb: DecomposedBlurb;
  searchName: string;
}): Promise<DetailCandidate[]> {
  const { activeStore, blurb, searchName } = args;
  let merged = args.candidates;

  // Batched post-resolution series matching (at most 1 findSeriesByAliases call across all top candidates).
  // Matches both Setlist.fm tourName (and "${artist}: ${tourName}") and ticketing/Brave titles stripped of suffixes.
  if (typeof activeStore?.findSeriesByAliases === 'function' && merged.some((c) => !c.seriesSlug)) {
    const phrasesByIndex = new Map<number, string[]>();
    const allPostPhrases = new Set<string>();
    const topSlice = merged.slice(0, MAX_CANDIDATES);
    topSlice.forEach((c, idx) => {
      if (c.seriesSlug) return;
      const list = new Set<string>();
      const addPhrase = (p?: string) => {
        const trimmed = (p ?? '').trim();
        if (trimmed.length < 3) return;
        const addWithVariants = (base: string) => {
          if (base.length < 3) return;
          list.add(base);
          for (const v of tourSuffixVariants(base)) list.add(v);
        };
        addWithVariants(trimmed);
        const cleaned = cleanSeriesName(trimmed);
        if (cleaned.length >= 3) addWithVariants(cleaned);
        const stripped = stripTitleTails(trimmed);
        if (stripped.length >= 3) {
          addWithVariants(stripped);
          const strippedClean = cleanSeriesName(stripped);
          if (strippedClean.length >= 3) addWithVariants(strippedClean);
        }
      };
      if (c.tourName) {
        addPhrase(c.tourName);
        const artist = blurb.artistName ?? c.name;
        if (artist) addPhrase(`${artist}: ${c.tourName}`);
      }
      if (c.name) addPhrase(c.name);
      for (const s of c.sources) {
        if (s.quote && s.quote.length <= 160) {
          // Brave/snippet titles often include ticketing suffixes ("Oliver Smith 'footprints' Album Tour, Seattle · Shotgun Tickets").
          const head = s.quote.split(/[.\n…]/)[0];
          addPhrase(head);
        }
      }
      if (list.size > 0) {
        phrasesByIndex.set(idx, [...list]);
        for (const p of list) allPostPhrases.add(p);
      }
    });
    if (allPostPhrases.size > 0) {
      try {
        const seriesHits = await activeStore.findSeriesByAliases([...allPostPhrases]);
        if (seriesHits.length > 0) {
          const hitBySlug = new Map(seriesHits.map((s) => [s.slug, s]));
          const hitByNorm = new Map<string, (typeof seriesHits)[number]>();
          for (const s of seriesHits) {
            for (const n of [s.name, ...(s.aliases ?? [])]) {
              const nn = normalizeName(cleanSeriesName(n));
              if (nn && !hitByNorm.has(nn)) hitByNorm.set(nn, s);
            }
          }
          for (const [idx, phrases] of phrasesByIndex.entries()) {
            let matched: (typeof seriesHits)[number] | undefined;
            for (const p of phrases) {
              const bySlug = hitBySlug.get(seriesSlugFor(cleanSeriesName(p))) ?? hitBySlug.get(seriesSlugFor(p));
              if (bySlug) {
                matched = bySlug;
                break;
              }
              const byNorm = hitByNorm.get(normalizeName(cleanSeriesName(p)));
              if (byNorm) {
                matched = byNorm;
                break;
              }
            }
            if (matched) {
              merged[idx] = {
                ...merged[idx],
                seriesSlug: matched.slug,
                seriesName: matched.name,
                ...(!merged[idx].inferredFormat && !blurb.isAfterparty && matched.kind === 'festival'
                  ? { inferredFormat: { format: 'festival', by: 'scale', reason: `Festival: Matched series: ${matched.name}` } }
                  : {}),
              };
            }
          }
        }
      } catch {
        // Best-effort enrichment; never block research.
      }
    }
  }

  // Post-resolution venue defaultFormat lookup (at most 1 batched call for venues not already in blurb).
  const resolvedVenueFormats = new Map<string, string>();
  if (typeof activeStore?.listVenuesByAliases === 'function') {
    const venueAliases = [...new Set(merged.slice(0, MAX_CANDIDATES).map((c) => (c.venue ? normalizeName(c.venue) : '')).filter(Boolean))];
    if (venueAliases.length > 0) {
      try {
        const hits = await activeStore.listVenuesByAliases(venueAliases);
        for (const [alias, list] of hits.entries()) {
          const fmts = [...new Set(list.map((v) => v.defaultFormat?.trim()).filter((f): f is string => Boolean(f)))];
          if (fmts.length === 1) resolvedVenueFormats.set(alias, fmts[0]);
        }
      } catch {
        // Best-effort enrichment; never block research.
      }
    }
  }

  // Batched performer staging (at most 1 batched DB lookup; zero auto-creation of canonical_artists).
  const allCleanPerformers = new Set<string>();
  for (const c of merged.slice(0, MAX_CANDIDATES)) {
    for (const p of c.performers ?? []) {
      if (!isNoisyPerformerName(p.name)) {
        const norm = normalizeName(p.name);
        if (norm) allCleanPerformers.add(norm);
      }
    }
  }
  const artistKeyLookup = new Map<string, string>();
  if (allCleanPerformers.size > 0 && typeof activeStore?.resolveArtistKeys === 'function') {
    try {
      const resolved = await activeStore.resolveArtistKeys([...allCleanPerformers]);
      for (const [k, v] of resolved.entries()) artistKeyLookup.set(k, v);
    } catch {
      // Best-effort enrichment; never block research.
    }
  }

  return merged.map((c) => {
    const cleanPerfs: StagedPerformer[] = [];
    const seenNorm = new Set<string>();
    for (const p of c.performers ?? []) {
      if (isNoisyPerformerName(p.name)) continue;
      const norm = normalizeName(p.name);
      if (!norm || seenNorm.has(norm)) continue;
      seenNorm.add(norm);
      cleanPerfs.push({ rawName: p.name.trim(), artistKey: artistKeyLookup.get(norm) ?? null, role: 'unknown' });
    }
    const venueFmt = c.venue ? resolvedVenueFormats.get(normalizeName(c.venue)) : undefined;
    const guessed = guessFormat({
      name: c.name ?? searchName,
      festival: blurb.seriesKind === 'festival',
      festivalReason: blurb.seriesName ? `Matched series: ${blurb.seriesName}` : undefined,
      isAfterparty: blurb.isAfterparty,
      startDate: c.startDate,
      endDate: c.endDate,
      stageCount: c.stageCount,
      billSize: c.billSize ?? (cleanPerfs.length > 0 ? cleanPerfs.length : undefined),
      eventTypeHints: c.eventTypeHints,
      venueDefaultFormat: venueFmt ?? blurb.venueDefaultFormat,
    });
    return {
      ...c,
      ...(cleanPerfs.length > 0 ? { stagedPerformers: cleanPerfs } : {}),
      ...(guessed ? { inferredFormat: { format: guessed.format, by: guessed.by, reason: guessed.reason } } : c.inferredFormat ? { inferredFormat: c.inferredFormat } : {}),
    };
  });
}

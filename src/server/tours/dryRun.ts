// Tour import dry run (docs/specs/tour-ingestion-v1.md, "Dry run"). Reads only. Changes nothing.
// Each parsed row gets one outcome. Edition matching reuses matchEdition (src/server/canon/match.ts) and
// editionCoversDate; names map by exact or alias first, then show as a check list at 0.60 similarity, else new.
import type { CanonicalVenue, Edition, EditionHeader } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { redactSecrets } from '../lineup/http';
import { normalizeName } from '../lineup/normalizeName';
import { venuesClose } from '../canon/venueResolve';
import { editionCoversDate, matchEdition, type MatchResult } from '../canon/match';
import type { ImportKind, ParsedTour, TourRow, TourWarning } from './csv';
import { SIMILAR_NAME_THRESHOLD, similarNames, trigramSimilarity } from './names';

export type DryRunOutcome =
  | 'create_edition_and_link'
  | 'enrich_existing_edition'
  | 'link_existing_festival'
  | 'collapse_festival_duplicate'
  | 'create_festival_placeholder'
  | 'invalid_row';

export type SeriesTarget = { slug: string | null; name: string };

export type TourCatalog = {
  // Store is passed to matchEdition and findVenueByAlias. Read only.
  store: LineupStore;
  editions: EditionHeader[];
  venues: CanonicalVenue[];
  artists: { key: string; name: string }[];
  // Alias (normalized) to artist key.
  artistAliases: Map<string, string>;
  // Set when `artists` holds only the artists some names point at (a save request, saveCatalogFor). The similar-name
  // suggestions need every artist, so they are skipped; a save never uses them (the preview answered them).
  artistsTargeted?: boolean;
};

export type SeriesChoice = {
  currentSeriesSlug: string;
  currentSeriesName: string;
  targetSeriesSlug: string | null;
  targetSeriesName: string;
};

export type DryRunRow = {
  line: number;
  outcome: DryRunOutcome;
  reason?: string;
  editionId?: string;
  candidateEditionIds?: string[];
  // What the owner needs to tell the candidates apart: name, date, venue, series, and act count when it was read.
  candidates?: CandidateSummary[];
  blankFieldsToFill?: string[];
  // D4: set only when a matched edition belongs to another series. The owner picks "Move" or "Link only".
  seriesChoice?: SeriesChoice;
  collapsedIntoLine?: number;
  weekend?: number;
  placeholderKey?: string;
  // "Same event?" (docs/specs/artist-data-hygiene.md): an edition in another series covers these dates under a
  // related name. The owner picks one of candidateEditionIds (the row then becomes matchOutcome) or "new".
  sameEvent?: { matchOutcome: 'enrich_existing_edition' | 'link_existing_festival' };
};

// A festival's name without year, weekend and "festival" words: "Coachella 2027 Weekend 1" and "Coachella" both give "coachella".
export function coreEventName(name: string): string {
  return normalizeName(name)
    .split(' ')
    .filter((w) => w && !/^\d+$/.test(w) && !/^(?:weekend|wknd|w\d+|wk\d+|edition|festival|fest)$/.test(w))
    .join(' ');
}

export type CandidateSummary = {
  id: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  venue: string | null;
  city: string | null;
  seriesName: string | null;
  status: string;
  acts: number | null;
};

export type NameCheck = {
  kind: 'artist' | 'venue';
  typed: string;
  suggestions: { id: string; name: string; score: number }[];
  lines: number[];
};

export type DryRunWarning =
  | TourWarning
  | { kind: 'two_venue_records'; name: string; venueIds: string[] };

export type DryRunResult = {
  rows: DryRunRow[];
  counts: Record<DryRunOutcome, number>;
  nameChecks: NameCheck[];
  // Artist and venue names the import will create as typed.
  newArtists: string[];
  newVenues: string[];
  warnings: DryRunWarning[];
  errors: ParsedTour['errors'];
};

const emptyCounts = (): Record<DryRunOutcome, number> => ({
  create_edition_and_link: 0,
  enrich_existing_edition: 0,
  link_existing_festival: 0,
  collapse_festival_duplicate: 0,
  create_festival_placeholder: 0,
  invalid_row: 0,
});

const isFestival = (e: Pick<EditionHeader, 'seriesKind'>) => e.seriesKind !== 'tour';

const weekendOf = (legName: string): number | undefined => {
  const m = /weekend\s*(\d+)/i.exec(legName);
  return m ? Number(m[1]) : undefined;
};

// The first and last date an edition can cover, kept per header object. A row outside it cannot match, so most of
// the catalog is skipped without walking the row's days (that walk per edition per row ran past the CPU limit).
const spans = new WeakMap<EditionHeader, { from: string; to: string } | null>();
function spanOf(e: EditionHeader): { from: string; to: string } | null {
  if (spans.has(e)) return spans.get(e) ?? null;
  const ranges: Array<readonly [string, string]> = e.weekends && e.weekends.length > 0
    ? e.weekends.map((w) => [w.startDate, w.endDate ?? w.startDate] as const)
    : e.startDate ? [[e.startDate, e.endDate ?? e.startDate] as const] : [];
  let from = '';
  let to = '';
  for (const [a, b] of ranges) {
    // A weekend with no start date: the full check below decides.
    if (!a) { spans.set(e, null); return null; }
    if (from === '' || a < from) from = a;
    if (to === '' || b > to) to = b;
  }
  const span = from === '' ? null : { from, to };
  spans.set(e, span);
  return span;
}

// Date range overlap for a row, using the edition's weekends when it has them.
function rowCoversEdition(e: EditionHeader, row: TourRow): boolean {
  const span = spanOf(e);
  if (span && row.date) {
    const rowEnd = row.endDate && row.endDate > row.date ? row.endDate : row.date;
    if (rowEnd < span.from || row.date > span.to) return false;
  }
  if (editionCoversDate(e, row.date).matched) return true;
  if (row.endDate) {
    let d = row.date;
    while (d <= row.endDate) {
      if (editionCoversDate(e, d).matched) return true;
      const next = new Date(`${d}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      d = next.toISOString().slice(0, 10);
    }
  }
  return false;
}

// Every artist a typed name can mean. An alias stores the artist's display name, so it is
// normalized and matched like a typed name; it is never used as a key itself (that stored
// "Martin Garrix" as a key). Two or more matches is ambiguous: the owner picks
// (docs/specs/artist-data-hygiene.md).
export function artistMatchesOf(name: string, catalog: Pick<TourCatalog, 'artists' | 'artistAliases'>): string[] {
  const n = normalizeName(name);
  if (!n) return [];
  const alias = catalog.artistAliases.get(n);
  const target = alias ? normalizeName(alias) || n : n;
  return [...new Set(artistIndexOf(catalog.artists).get(target) ?? [])];
}

// Artist keys by key and by normalized name, built once per artist list (a scan per typed name was too slow).
const artistIndexes = new WeakMap<TourCatalog['artists'], Map<string, string[]>>();
function artistIndexOf(artists: TourCatalog['artists']): Map<string, string[]> {
  let idx = artistIndexes.get(artists);
  if (idx) return idx;
  idx = new Map();
  for (const a of artists) {
    for (const k of new Set([a.key, normalizeName(a.name)])) {
      const list = idx.get(k);
      if (list) list.push(a.key);
      else idx.set(k, [a.key]);
    }
  }
  artistIndexes.set(artists, idx);
  return idx;
}

// The one artist a typed name means, or null when it means none or more than one.
export function artistKeyOf(name: string, catalog: Pick<TourCatalog, 'artists' | 'artistAliases'>): string | null {
  const keys = artistMatchesOf(name, catalog);
  return keys.length === 1 ? keys[0] : null;
}

// The dry run's reads, kept inside one Worker request's subrequest budget (docs/architecture/16-hosting.md). Without
// this every row paid for its own edition list, venue alias lookup and full edition read, so a 14-row file ran out.
// Edition headers come from the catalog already loaded, and every typed venue name and every edition on a row's date
// is read in one batch up front. Anything else goes to the store as it is.
export function dryRunReads(store: LineupStore, catalog: TourCatalog, rows: TourRow[]): {
  store: LineupStore;
  prefetch: () => Promise<void>;
} {
  const venues = new Map<string, Promise<CanonicalVenue | null>>();
  const full = new Map<string, Edition | null>();
  const overrides: Partial<LineupStore> = {
    listEditionHeaders: (async (opts?: Parameters<LineupStore['listEditionHeaders']>[0]) => {
      const o = typeof opts === 'number' ? { limit: opts } : (opts ?? {});
      const filtered = o.startDate || o.seriesSlug || o.year !== undefined || (o.status && o.status !== 'all');
      if (filtered) return store.listEditionHeaders(opts);
      return o.limit !== undefined ? catalog.editions.slice(0, o.limit) : catalog.editions;
    }) as LineupStore['listEditionHeaders'],
    findVenueByAlias: (async (alias: string) => {
      if (!venues.has(alias)) venues.set(alias, store.findVenueByAlias(alias));
      return venues.get(alias)!;
    }) as LineupStore['findVenueByAlias'],
    getEdition: (async (id: string) => {
      if (!full.has(id)) full.set(id, await store.getEdition(id));
      return full.get(id) ?? null;
    }) as LineupStore['getEdition'],
  };
  const wrapped = new Proxy(store, {
    get(target, prop, receiver) {
      if (prop in overrides) return (overrides as any)[prop];
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const prefetch = async () => {
    const names = [...new Set(rows.map((r) => normalizeName(r.venue)).filter(Boolean))];
    if (names.length > 0) {
      const found = await store.findVenuesByAliases(names);
      for (const n of names) venues.set(n, Promise.resolve(found.get(n) ?? null));
    }
    const ids = catalog.editions.filter((e) => rows.some((r) => rowCoversEdition(e, r))).map((e) => e.id);
    if (ids.length === 0) return;
    for (const id of ids) full.set(id, null);
    for (const e of await store.getEditions(ids)) full.set(e.id, e);
  };
  return { store: wrapped, prefetch };
}

export async function dryRunTourImport(
  parsed: ParsedTour,
  target: SeriesTarget,
  catalog: TourCatalog,
  opts?: {
    onlyLines?: Set<number>;
    skipVenueCheck?: boolean;
    kind?: ImportKind;
    // catalog.store is already a dryRunReads store with its prefetch done (the festivals check reads once per file).
    prefetched?: boolean;
    // The caller reads act counts for all candidates at once.
    skipActCounts?: boolean;
  },
): Promise<DryRunResult> {
  const counts = emptyCounts();
  const rows: DryRunRow[] = [];
  const inScopeRows = parsed.rows.filter((r) => !opts?.onlyLines || opts.onlyLines.has(r.line));
  let store = catalog.store;
  if (!opts?.prefetched) {
    const reads = dryRunReads(catalog.store, catalog, inScopeRows);
    await reads.prefetch();
    store = reads.store;
  }

  const targetSlugOrNull = target.slug;

  // Names: exact or alias maps on its own. 0.60 or more goes to the check list. Below that, the name is new.
  const nameChecks = new Map<string, NameCheck>();
  const newArtists = new Set<string>();
  const newVenues = new Set<string>();

  const artistCheck = (typed: string, line: number) => {
    const matches = artistMatchesOf(typed, catalog);
    if (matches.length === 1) return;
    // Two artists answer to this name: list both, never pick the first.
    if (matches.length === 0 && catalog.artistsTargeted) {
      newArtists.add(typed);
      return;
    }
    const scored = matches.length > 1
      ? catalog.artists.filter((a) => matches.includes(a.key)).map((a) => ({ id: a.key, name: a.name, score: 1 }))
      : similarNames(typed, catalog.artists, SIMILAR_NAME_THRESHOLD, 3)
          .map(({ item, score }) => ({ id: item.key, name: item.name, score }));
    if (scored.length > 0) {
      const key = `artist|${normalizeName(typed)}`;
      const existing = nameChecks.get(key);
      if (existing) existing.lines.push(line);
      else nameChecks.set(key, { kind: 'artist', typed, suggestions: scored, lines: [line] });
    } else {
      newArtists.add(typed);
    }
  };

  const venueCache = new Map<string, string | null>();
  const venueMatch = async (typed: string): Promise<string | null> => {
    const key = normalizeName(typed);
    if (venueCache.has(key)) return venueCache.get(key)!;
    const alias = await store.findVenueByAlias(key);
    if (alias) {
      venueCache.set(key, alias.id);
      return alias.id;
    }
    const exact = catalog.venues.find((v) => normalizeName(v.name) === key);
    const id = exact ? exact.id : null;
    venueCache.set(key, id);
    return id;
  };

  const venueCheck = async (typed: string, line: number) => {
    if (await venueMatch(typed)) return;
    const scored = catalog.venues
      .map((v) => ({ id: v.id, name: v.name, score: trigramSimilarity(typed, v.name) }))
      .filter((s) => s.score >= SIMILAR_NAME_THRESHOLD)
      .sort((x, y) => y.score - x.score)
      .slice(0, 3);
    if (scored.length > 0) {
      const key = `venue|${normalizeName(typed)}`;
      const existing = nameChecks.get(key);
      if (existing) existing.lines.push(line);
      else nameChecks.set(key, { kind: 'venue', typed, suggestions: scored, lines: [line] });
    } else {
      newVenues.add(typed);
    }
  };

  const claimedFestival = new Map<string, number>();
  const placeholderFirst = new Map<string, number>();
  // Festival upload: the first row of each edition in this file (festival name or event name, and year).
  const fileEdition = new Map<string, { line: number; editionId?: string }>();

  for (const row of parsed.rows) {
    const inScope = !opts?.onlyLines || opts.onlyLines.has(row.line);
    const headlinerKey = artistKeyOf(row.headlinerSets.flat()[0] ?? '', catalog) ?? normalizeName(row.headlinerSets.flat()[0] ?? '');
    if (inScope) {
      for (const act of row.headlinerSets.flat()) artistCheck(act, row.line);
      for (const act of row.lineupActs) artistCheck(act, row.line);
      if (row.venue && !opts?.skipVenueCheck) await venueCheck(row.venue, row.line);
    }

    if (opts?.kind === 'festival') {
      // One row is one edition of the festival (docs/specs/festival-import-v1.md). An edition of this series that
      // covers the date matches first; a festival edition elsewhere matches only with its name or venue as well.
      const eventNorm = normalizeName(row.eventName ?? '');
      const venueNorm = normalizeName(row.venue);
      const covering = catalog.editions.filter((e) => e.status !== 'draft' && isFestival(e) && rowCoversEdition(e, row));
      const own = covering.filter((e) => targetSlugOrNull !== null && e.seriesSlug === targetSlugOrNull);
      let candidates = own.length > 0 ? own : covering.filter((e) =>
        (eventNorm !== '' && normalizeName(e.name) === eventNorm) ||
        normalizeName(e.seriesName ?? '') === normalizeName(target.name) ||
        (venueNorm !== '' && normalizeName(e.venue ?? '') === venueNorm));
      // A "Weekend N" row belongs to that year's edition of this series even when its dates are not on it yet.
      if (candidates.length === 0 && row.weekend !== undefined && targetSlugOrNull !== null) {
        const year = Number(row.date.slice(0, 4));
        candidates = catalog.editions.filter((e) => e.status !== 'draft' && e.seriesSlug === targetSlugOrNull && e.year === year);
      }
      const fileKey = `${row.eventName ? eventNorm : normalizeName(target.name)}|${row.date.slice(0, 4)}`;
      if (candidates.length === 0) {
        const core = coreEventName(row.eventName || target.name);
        const related = core === '' ? [] : covering.filter((e) => coreEventName(e.name) === core || coreEventName(e.seriesName ?? '') === core);
        if (related.length > 0 && !fileEdition.has(fileKey)) {
          fileEdition.set(fileKey, { line: row.line });
          rows.push({
            line: row.line,
            outcome: 'create_edition_and_link',
            weekend: row.weekend,
            candidateEditionIds: related.map((e) => e.id),
            sameEvent: { matchOutcome: 'enrich_existing_edition' },
            reason: 'An edition in another series is on these dates. Same event, or a new edition?',
          });
          counts.create_edition_and_link++;
          continue;
        }
        const first = fileEdition.get(fileKey);
        if (first !== undefined) {
          rows.push({ line: row.line, outcome: 'collapse_festival_duplicate', editionId: first.editionId, collapsedIntoLine: first.line, weekend: row.weekend, reason: 'Same edition as an earlier row in this file.' });
          counts.collapse_festival_duplicate++;
        } else {
          fileEdition.set(fileKey, { line: row.line });
          rows.push({ line: row.line, outcome: 'create_edition_and_link', weekend: row.weekend });
          counts.create_edition_and_link++;
        }
      } else if (candidates.length === 1) {
        const hit = candidates[0];
        const first = claimedFestival.get(hit.id);
        if (first !== undefined) {
          rows.push({ line: row.line, outcome: 'collapse_festival_duplicate', editionId: hit.id, collapsedIntoLine: first, weekend: row.weekend, reason: 'Same edition as an earlier row in this file.' });
          counts.collapse_festival_duplicate++;
        } else {
          claimedFestival.set(hit.id, row.line);
          if (!fileEdition.has(fileKey)) fileEdition.set(fileKey, { line: row.line, editionId: hit.id });
          const blank: string[] = [];
          if (!hit.venue && row.venue) blank.push('venue');
          if (!hit.city && row.city) blank.push('city');
          if (!hit.region && row.region) blank.push('region');
          if (!hit.country && row.country) blank.push('country');
          const r: DryRunRow = { line: row.line, outcome: 'enrich_existing_edition', editionId: hit.id, blankFieldsToFill: blank, weekend: row.weekend };
          if (hit.seriesSlug && hit.seriesSlug !== targetSlugOrNull) {
            r.seriesChoice = {
              currentSeriesSlug: hit.seriesSlug,
              currentSeriesName: hit.seriesName ?? hit.seriesSlug,
              targetSeriesSlug: targetSlugOrNull,
              targetSeriesName: target.name,
            };
          }
          rows.push(r);
          counts.enrich_existing_edition++;
        }
      } else {
        rows.push({
          line: row.line,
          outcome: 'enrich_existing_edition',
          candidateEditionIds: candidates.map((c) => c.id),
          reason: 'More than one edition covers these dates. Pick one.',
        });
        counts.enrich_existing_edition++;
      }
      continue;
    }

    if (row.stopType === 'festival_slot') {
      const eventName = row.eventName ?? '';
      const eventNorm = normalizeName(eventName);
      const venueNorm = normalizeName(row.venue);
      const candidates = catalog.editions.filter((e) => {
        if (e.status === 'draft' || !isFestival(e) || !rowCoversEdition(e, row)) return false;
        const nameHit =
          eventNorm !== '' &&
          (normalizeName(e.name) === eventNorm || trigramSimilarity(eventName, e.name) >= SIMILAR_NAME_THRESHOLD);
        const venueHit =
          venueNorm !== '' &&
          (normalizeName(e.venue ?? '') === venueNorm || trigramSimilarity(row.venue, e.venue ?? '') >= SIMILAR_NAME_THRESHOLD);
        // A name or venue match alone never links. The date must fall inside the edition.
        return nameHit || venueHit;
      });
      if (candidates.length === 0) {
        const key = `${eventNorm}|${row.date}|${row.endDate ?? ''}`;
        const core = coreEventName(eventName);
        const related = core === '' ? [] : catalog.editions.filter((e) =>
          e.status !== 'draft' && isFestival(e) && rowCoversEdition(e, row) &&
          (coreEventName(e.name) === core || coreEventName(e.seriesName ?? '') === core));
        if (related.length > 0 && !placeholderFirst.has(key)) {
          placeholderFirst.set(key, row.line);
          rows.push({
            line: row.line,
            outcome: 'create_festival_placeholder',
            placeholderKey: key,
            candidateEditionIds: related.map((e) => e.id),
            sameEvent: { matchOutcome: 'link_existing_festival' },
            reason: 'A festival edition is on these dates under a related name. Same event, or keep it separate?',
          });
          counts.create_festival_placeholder++;
          continue;
        }
        const first = placeholderFirst.get(key);
        if (first !== undefined) {
          rows.push({ line: row.line, outcome: 'collapse_festival_duplicate', collapsedIntoLine: first, placeholderKey: key, reason: 'Same festival night as an earlier row in this file.' });
          counts.collapse_festival_duplicate++;
        } else {
          placeholderFirst.set(key, row.line);
          rows.push({ line: row.line, outcome: 'create_festival_placeholder', placeholderKey: key });
          counts.create_festival_placeholder++;
        }
        continue;
      }
      if (candidates.length === 1) {
        const hit = candidates[0];
        const first = claimedFestival.get(hit.id);
        if (first !== undefined) {
          rows.push({ line: row.line, outcome: 'collapse_festival_duplicate', editionId: hit.id, collapsedIntoLine: first, weekend: weekendOf(row.legName), reason: 'Same festival edition as an earlier row in this file.' });
          counts.collapse_festival_duplicate++;
        } else {
          claimedFestival.set(hit.id, row.line);
          rows.push({ line: row.line, outcome: 'link_existing_festival', editionId: hit.id, weekend: weekendOf(row.legName) });
          counts.link_existing_festival++;
        }
      } else {
        // Two or more festival editions fit. The owner picks one. Nothing is linked by guessing.
        rows.push({
          line: row.line,
          outcome: 'link_existing_festival',
          candidateEditionIds: candidates.map((c) => c.id),
          reason: 'More than one festival edition fits. Pick one.',
        });
        counts.link_existing_festival++;
      }
      continue;
    }

    if (!inScope) continue;

    // headline_stop, residency, support_slot: one occurrence, matched by date, venue and subject.
    let match: MatchResult = await matchEdition(store, {
      startDate: row.date,
      venue: row.venue,
      subjectKey: headlinerKey,
    });
    // Same date and a close venue is the same night (Charlie, 2026-11-28): "Exposition Park" matches "Exposition Park
    // South Lawn". The headliner's own night wins when several fit; two or more left go to the owner to pick.
    if (match.kind === 'none' || match.kind === 'suggest') {
      const close = closeVenueNights(catalog.editions, row.date, row.venue, headlinerKey);
      if (close.length === 1) {
        const full = await store.getEdition(close[0].id);
        if (full) match = { kind: 'same', edition: full, via: 'date_venue_subject' };
      } else if (close.length > 1) {
        match = { kind: 'ambiguous', editions: close };
      }
    }
    if (match.kind === 'same') {
      const e: Edition = match.edition;
      const blank: string[] = [];
      if (!e.venue && row.venue) blank.push('venue');
      if (!e.city && row.city) blank.push('city');
      if (!e.region && row.region) blank.push('region');
      if (!e.country && row.country) blank.push('country');
      const currentSeries = e.seriesSlug;
      const row_: DryRunRow = {
        line: row.line,
        outcome: 'enrich_existing_edition',
        editionId: e.id,
        blankFieldsToFill: blank,
      };
      if (currentSeries && currentSeries !== targetSlugOrNull) {
        row_.seriesChoice = {
          currentSeriesSlug: currentSeries,
          currentSeriesName: e.seriesName ?? currentSeries,
          targetSeriesSlug: targetSlugOrNull,
          targetSeriesName: target.name,
        };
      }
      rows.push(row_);
      counts.enrich_existing_edition++;
    } else if (match.kind === 'ambiguous') {
      rows.push({
        line: row.line,
        outcome: 'enrich_existing_edition',
        candidateEditionIds: match.editions.map((e) => e.id),
        reason: 'More than one edition is on this date at this venue. Pick one.',
      });
      counts.enrich_existing_edition++;
    } else {
      rows.push({ line: row.line, outcome: 'create_edition_and_link' });
      counts.create_edition_and_link++;
    }
  }

  // Candidates get a readable summary. Act counts come from one batched read of every candidate's acts (a read per
  // edition ran a long file out of its subrequest budget), only in the owner's check, never a commit round. If the
  // read fails the counts stay blank: the check still answers.
  const headerById = new Map(catalog.editions.map((e) => [e.id, e] as const));
  const actCount = new Map<string, number | null>();
  const candidateIds = [...new Set(rows.flatMap((r) => r.candidateEditionIds ?? []))];
  if (!opts?.skipVenueCheck && !opts?.skipActCounts && candidateIds.length > 0) {
    try {
      for (const id of candidateIds) actCount.set(id, 0);
      for (const ref of await store.listEditionArtistRefs({ editionIds: candidateIds })) {
        actCount.set(ref.editionId, (actCount.get(ref.editionId) ?? 0) + 1);
      }
    } catch (err) {
      console.warn('toursDryRun: act count read failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
      actCount.clear();
    }
  }
  for (const r of rows) {
    if (!r.candidateEditionIds?.length) continue;
    const out: CandidateSummary[] = [];
    for (const id of r.candidateEditionIds) {
      const h = headerById.get(id);
      out.push({
        id,
        name: h?.name ?? id,
        startDate: h?.startDate ?? null,
        endDate: h?.endDate ?? null,
        venue: h?.venue ?? null,
        city: h?.city ?? null,
        seriesName: h?.seriesName ?? h?.seriesSlug ?? null,
        status: h?.status ?? 'unknown',
        acts: actCount.get(id) ?? null,
      });
    }
    r.candidates = out;
  }

  // Warnings: parse warnings pass through; two venue records for one typed name are flagged.
  const warnings: DryRunWarning[] = [...parsed.warnings];
  const seenVenueNames = new Set<string>();
  for (const row of parsed.rows) {
    if (!row.venue) continue;
    const key = normalizeName(row.venue);
    if (seenVenueNames.has(key)) continue;
    seenVenueNames.add(key);
    const same = catalog.venues.filter((v) => normalizeName(v.name) === key);
    if (same.length > 1) warnings.push({ kind: 'two_venue_records', name: row.venue, venueIds: same.map((v) => v.id) });
  }

  // Invalid rows come from the parser. They are reported, never imported.
  for (const err of parsed.errors) {
    rows.push({ line: err.line, outcome: 'invalid_row', reason: err.reason });
    counts.invalid_row++;
  }
  rows.sort((a, b) => a.line - b.line);

  return {
    rows,
    counts,
    nameChecks: [...nameChecks.values()],
    newArtists: [...newArtists],
    newVenues: [...newVenues],
    warnings,
    errors: parsed.errors,
  };
}

export { venuesClose } from '../canon/venueResolve';

// Shared nights on this date at a close venue. When the headliner has one of them, only theirs count.
export function closeVenueNights(editions: EditionHeader[], date: string, venue: string, headlinerKey: string): EditionHeader[] {
  if (!venue.trim()) return [];
  const close = editions.filter(
    (e) => e.status !== 'draft' && e.venue && venuesClose(venue, e.venue) && editionCoversDate(e, date).matched,
  );
  const theirs = close.filter((e) => e.subjectKey === headlinerKey);
  return theirs.length > 0 ? theirs : close;
}

// The catalog a dry run reads: editions (headers), artists and aliases, loaded once. Venues map by alias only.
// Shared by the festival dry run (src/server/festivals/dryRun.ts).
export async function tourCatalogFor(store: LineupStore): Promise<TourCatalog> {
  const [editions, artists, aliases] = await Promise.all([
    store.listEditionHeaders({ limit: 5000 }),
    store.listArtists(),
    store.getAliases(),
  ]);
  return {
    store,
    editions,
    venues: [],
    artists: artists.map((a) => ({ key: a.key, name: a.name })),
    artistAliases: new Map(Object.entries(aliases)),
  };
}

// The catalog a save request reads: editions and aliases as above, but only the artists the given names can mean
// (one keyed read). Reading and indexing all 2,500 artists, then a similar-name search per new act, ran saves past
// the Worker's CPU limit (docs/specs/import-request-budget.md). Artist keys are the normalized names.
export async function saveCatalogFor(store: LineupStore, names: string[]): Promise<TourCatalog> {
  const [editions, aliases] = await Promise.all([store.listEditionHeaders({ limit: 5000 }), store.getAliases()]);
  const artistAliases = new Map(Object.entries(aliases));
  const keys = new Set<string>();
  for (const name of names) {
    const n = normalizeName(name);
    if (!n) continue;
    keys.add(n);
    const alias = artistAliases.get(n);
    if (alias) keys.add(normalizeName(alias) || n);
  }
  const artists = keys.size > 0 ? await store.getArtists([...keys]) : [];
  return {
    store,
    editions,
    venues: [],
    artists: artists.map((a) => ({ key: a.key, name: a.name })),
    artistAliases,
    artistsTargeted: true,
  };
}

// Every act name on the given rows (headliner sets and lineup), for saveCatalogFor.
export function actNamesOf(rows: TourRow[]): string[] {
  return rows.flatMap((r) => [...r.headlinerSets.flat(), ...r.lineupActs]);
}

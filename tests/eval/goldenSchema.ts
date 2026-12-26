import { normalizeName, seriesSlugFor } from '../../src/server/lineup/text.ts';
import { cleanSeriesName } from '../../src/server/lineup/seriesResolve.ts';
import type { BlurbStore } from '../../src/server/events/blurb.ts';

export const ALL_BUCKETS = [
  'series_shorthand',
  'tour_venue',
  'afterparty_sibling',
  'club_underground',
  'ambiguous_negative',
] as const;

export type GoldenBucket = (typeof ALL_BUCKETS)[number];

export interface GoldenEvalCase {
  id: string;
  bucket: GoldenBucket;
  mode: 'warm' | 'cold';
  rawBlurb: string;
  inputHints?: {
    year?: number;
    city?: string;
  };
  looExclude?: {
    eventId?: string;
    editionId?: string;
  };
  expected: {
    artistName?: string | null;
    headlinerName?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    venue?: string | null;
    city?: string | null;
    region?: string | null;
    format?: string | null;
    seriesName?: string | null;
    allowAutoApply: boolean;
  };
  mockUpstream?: {
    structured?: Array<{
      sourceType: 'ticketmaster' | 'setlistfm' | 'clashfinder';
      sourceUrl: string;
      name?: string;
      tourName?: string;
      startDate?: string;
      endDate?: string;
      venue?: string;
      city?: string;
      region?: string;
      country?: string;
      performers?: string[];
      eventTypeHints?: string[];
      billSize?: number;
      chooseOnly?: boolean;
    }>;
    brave?: Array<{
      url: string;
      title: string;
      description: string;
    }>;
    geminiPages?: Record<
      string,
      {
        text?: string;
        dateQuote?: string;
        venue?: string;
        city?: string;
        region?: string | null;
        country?: string;
        placeQuote?: string;
      }
    >;
  };
}

export interface SnapshotArtist {
  key: string;
  name: string;
}

export interface SnapshotArtistAlias {
  aliasNormalized: string;
  artistKey: string;
}

export interface SnapshotVenue {
  id: string;
  name: string;
  city?: string;
  region?: string;
  country?: string;
  defaultFormat?: string;
}

export interface SnapshotVenueAlias {
  aliasNormalized: string;
  venueId: string;
}

export interface SnapshotSeries {
  slug: string;
  name: string;
  kind?: string;
  aliases?: string[];
  city?: string;
  region?: string;
}

export interface SnapshotEdition {
  id: string;
  name: string;
  year: number;
  startDate?: string;
  endDate?: string;
  venue?: string;
  venueId?: string;
  city?: string;
  region?: string;
  seriesSlug?: string;
  seriesName?: string;
  status?: string;
}

export interface SnapshotEventSummary {
  id: string;
  name: string;
  year?: number;
  startDate?: string;
  endDate?: string;
  venue?: string;
  city?: string;
  region?: string;
  seen?: Array<{ key: string; name: string; from: 'you' | 'lineup' }>;
}

export interface CatalogSnapshot {
  exportedAt: string;
  source: 'supabase' | 'starter_seed';
  canonical_artists: SnapshotArtist[];
  artist_aliases: SnapshotArtistAlias[];
  canonical_venues: SnapshotVenue[];
  venue_aliases: SnapshotVenueAlias[];
  event_series: SnapshotSeries[];
  event_editions: SnapshotEdition[];
  eventSummaries: SnapshotEventSummary[];
}

export const FORBIDDEN_PII_KEYS = new Set([
  'user_id',
  'userId',
  'email',
  'notes',
  'private_notes',
  'privateNotes',
  'rating',
  'companions',
  'companionIds',
  'personIds',
  'raw_body',
  'rawBody',
  'ticket_price',
  'ticketPrice',
  'price',
  'password',
  'token',
  'secret',
]);

export function findForbiddenPiiKeys(value: unknown, currentPath = '$'): string[] {
  const hits: string[] = [];
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      hits.push(...findForbiddenPiiKeys(value[i], `${currentPath}[${i}]`));
    }
    return hits;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const nextPath = `${currentPath}.${key}`;
      if (FORBIDDEN_PII_KEYS.has(key)) {
        hits.push(nextPath);
      }
      hits.push(...findForbiddenPiiKeys(child, nextPath));
    }
  }
  return hits;
}

// Strict Leave-One-Out (LOO) isolation: removes the target event's own summary row and edition row
// while keeping unrelated sibling events (e.g., parent Red Rocks night) intact.
// In 'cold' mode, also strips case-specific artist and venue rows.
export function maskCatalogForCase(snapshot: CatalogSnapshot, evalCase: GoldenEvalCase): CatalogSnapshot {
  const excludeEventId = evalCase.looExclude?.eventId;
  const excludeEditionId = evalCase.looExclude?.editionId;
  const cold = evalCase.mode === 'cold';
  const targetArtistNorm = cold && evalCase.expected.artistName ? normalizeName(evalCase.expected.artistName) : '';
  const targetVenueNorm = cold && evalCase.expected.venue ? normalizeName(evalCase.expected.venue) : '';

  const removedArtistKeys = new Set<string>();
  const canonical_artists = snapshot.canonical_artists.filter((a) => {
    if (targetArtistNorm && (normalizeName(a.name) === targetArtistNorm || normalizeName(a.key) === targetArtistNorm)) {
      removedArtistKeys.add(a.key);
      return false;
    }
    return true;
  });

  const artist_aliases = snapshot.artist_aliases.filter((al) => {
    if (removedArtistKeys.has(al.artistKey)) return false;
    if (targetArtistNorm && al.aliasNormalized === targetArtistNorm) return false;
    return true;
  });

  const removedVenueIds = new Set<string>();
  const canonical_venues = snapshot.canonical_venues.filter((v) => {
    if (targetVenueNorm && normalizeName(v.name) === targetVenueNorm) {
      removedVenueIds.add(v.id);
      return false;
    }
    return true;
  });

  const venue_aliases = snapshot.venue_aliases.filter((va) => {
    if (removedVenueIds.has(va.venueId)) return false;
    if (targetVenueNorm && va.aliasNormalized === targetVenueNorm) return false;
    return true;
  });

  const event_editions = snapshot.event_editions.filter((ed) => {
    if (excludeEditionId && ed.id === excludeEditionId) return false;
    return true;
  });

  const eventSummaries = snapshot.eventSummaries.filter((ev) => {
    if (excludeEventId && ev.id === excludeEventId) return false;
    return true;
  });

  return {
    ...snapshot,
    canonical_artists,
    artist_aliases,
    canonical_venues,
    venue_aliases,
    event_editions,
    eventSummaries,
  };
}

export function createInMemoryBlurbStore(snapshot: CatalogSnapshot): BlurbStore {
  const artistsByKey = new Map(snapshot.canonical_artists.map((a) => [a.key, a]));
  const artistKeyByNorm = new Map<string, string>();
  for (const a of snapshot.canonical_artists) {
    artistKeyByNorm.set(normalizeName(a.key), a.key);
    artistKeyByNorm.set(normalizeName(a.name), a.key);
  }
  for (const al of snapshot.artist_aliases) {
    if (!artistKeyByNorm.has(al.aliasNormalized)) {
      artistKeyByNorm.set(al.aliasNormalized, al.artistKey);
    }
  }

  const venuesById = new Map(snapshot.canonical_venues.map((v) => [v.id, v]));
  const venueIdsByAlias = new Map<string, Set<string>>();
  const addAlias = (alias: string, venueId: string) => {
    if (!alias || !venueId) return;
    let set = venueIdsByAlias.get(alias);
    if (!set) {
      set = new Set();
      venueIdsByAlias.set(alias, set);
    }
    set.add(venueId);
  };
  for (const v of snapshot.canonical_venues) {
    addAlias(normalizeName(v.name), v.id);
  }
  for (const va of snapshot.venue_aliases) {
    addAlias(va.aliasNormalized, va.venueId);
  }

  return {
    async resolveArtistKey(normalized: string) {
      return artistKeyByNorm.get(normalized) ?? null;
    },
    async resolveArtistKeys(normalizedNames: string[]) {
      const out = new Map<string, string>();
      for (const n of normalizedNames) {
        const key = artistKeyByNorm.get(n);
        if (key) out.set(n, key);
      }
      return out;
    },
    async getArtist(key: string) {
      return artistsByKey.get(key) ?? null;
    },
    async listVenuesByAliases(aliasesNormalized: string[]) {
      const out = new Map<string, Array<{ id: string; name: string; city?: string; region?: string; defaultFormat?: string }>>();
      for (const alias of new Set(aliasesNormalized.filter(Boolean))) {
        const ids = venueIdsByAlias.get(alias);
        if (!ids?.size) continue;
        const rows: Array<{ id: string; name: string; city?: string; region?: string; defaultFormat?: string }> = [];
        for (const id of ids) {
          const v = venuesById.get(id);
          if (v) rows.push({ id: v.id, name: v.name, city: v.city, region: v.region, ...(v.defaultFormat ? { defaultFormat: v.defaultFormat } : {}) });
        }
        if (rows.length) out.set(alias, rows);
      }
      return out;
    },
    async findVenuesByAliases(aliasesNormalized: string[]) {
      const out = new Map<string, { id: string; name: string; city?: string; region?: string; defaultFormat?: string }>();
      for (const alias of new Set(aliasesNormalized.filter(Boolean))) {
        const ids = venueIdsByAlias.get(alias);
        if (ids?.size !== 1) continue;
        const id = [...ids][0];
        const v = venuesById.get(id);
        if (v) out.set(alias, { id: v.id, name: v.name, city: v.city, region: v.region, ...(v.defaultFormat ? { defaultFormat: v.defaultFormat } : {}) });
      }
      return out;
    },
    async findSeriesByAliases(phrases: string[]) {
      const uniquePhrases = [...new Set(phrases.map((p) => p.trim()).filter((p) => p.length >= 2))];
      if (!uniquePhrases.length) return [];
      const slugs = new Set(uniquePhrases.flatMap((p) => [seriesSlugFor(cleanSeriesName(p)), seriesSlugFor(p)]).filter(Boolean));
      const normPhrases = new Set(uniquePhrases.map((p) => normalizeName(cleanSeriesName(p))).filter(Boolean));
      return snapshot.event_series.filter((s) => {
        if (slugs.has(s.slug)) return true;
        return [s.name, ...(s.aliases ?? [])].some((n) => normPhrases.has(normalizeName(cleanSeriesName(n))));
      });
    },
    async listEditionsBySeriesSlugs(slugs: string[]) {
      const want = new Set(slugs.filter(Boolean));
      return snapshot.event_editions
        .filter((ed) => ed.seriesSlug && want.has(ed.seriesSlug))
        .map((ed) => ({
          id: ed.id,
          name: ed.name,
          year: ed.year,
          startDate: ed.startDate,
          endDate: ed.endDate,
          venue: ed.venue,
          city: ed.city,
          region: ed.region,
          status: ed.status,
        }));
    },
    async listEventSummaries() {
      return snapshot.eventSummaries;
    },
    async listEditionsByVenueIds(venueIds: string[]) {
      const want = new Set(venueIds);
      return snapshot.event_editions
        .filter((ed) => ed.venueId && want.has(ed.venueId))
        .map((ed) => ({
          id: ed.id,
          name: ed.name,
          year: ed.year,
          startDate: ed.startDate,
          venue: ed.venue,
          venueId: ed.venueId!,
        }));
    },
    async listEditionsByArtistKey(artistKey: string) {
      const needle = normalizeName(artistKey);
      return snapshot.event_editions
        .filter((ed) => normalizeName(ed.name).includes(needle))
        .map((ed) => ({
          id: ed.id,
          name: ed.name,
          year: ed.year,
          startDate: ed.startDate,
          venue: ed.venue,
        }));
    },
  };
}

export interface EvalCaseResult {
  id: string;
  bucket: GoldenBucket;
  mode: 'warm' | 'cold';
  autoApplied: boolean;
  allowAutoApply: boolean;
  falseAutoApply: boolean;
  metrics: {
    artistParsed: boolean | null;
    headliner: boolean | null;
    anchorInferred: boolean | null;
    autoDate: boolean | null;
    cand3Date: boolean | null;
    autoVenue: boolean | null;
    cand3Venue: boolean | null;
    autoRegion: boolean | null;
    cand3Region: boolean | null;
    format: boolean | null;
    series: boolean | null;
  };
}

export interface BucketScore {
  bucket: GoldenBucket | 'OVERALL';
  total: number;
  artistParsed: { hits: number; denom: number; rate: number | null };
  headliner: { hits: number; denom: number; rate: number | null };
  anchorInferred: { hits: number; denom: number; rate: number | null };
  autoDate: { hits: number; denom: number; rate: number | null };
  cand3Date: { hits: number; denom: number; rate: number | null };
  autoVenue: { hits: number; denom: number; rate: number | null };
  cand3Venue: { hits: number; denom: number; rate: number | null };
  autoRegion: { hits: number; denom: number; rate: number | null };
  cand3Region: { hits: number; denom: number; rate: number | null };
  format: { hits: number; denom: number; rate: number | null };
  series: { hits: number; denom: number; rate: number | null };
  falseAutoApplyCount: number;
  falseAutoApplyRate: number;
}

export interface EvalScorecard {
  buckets: BucketScore[];
  overall: BucketScore;
}

function tally(results: EvalCaseResult[], key: keyof EvalCaseResult['metrics']) {
  let hits = 0;
  let denom = 0;
  for (const r of results) {
    const v = r.metrics[key];
    if (v === null) continue;
    denom += 1;
    if (v) hits += 1;
  }
  return { hits, denom, rate: denom > 0 ? hits / denom : null };
}

function scoreGroup(bucket: GoldenBucket | 'OVERALL', results: EvalCaseResult[]): BucketScore {
  const falseAutoApplyCount = results.filter((r) => r.falseAutoApply).length;
  return {
    bucket,
    total: results.length,
    artistParsed: tally(results, 'artistParsed'),
    headliner: tally(results, 'headliner'),
    anchorInferred: tally(results, 'anchorInferred'),
    autoDate: tally(results, 'autoDate'),
    cand3Date: tally(results, 'cand3Date'),
    autoVenue: tally(results, 'autoVenue'),
    cand3Venue: tally(results, 'cand3Venue'),
    autoRegion: tally(results, 'autoRegion'),
    cand3Region: tally(results, 'cand3Region'),
    format: tally(results, 'format'),
    series: tally(results, 'series'),
    falseAutoApplyCount,
    falseAutoApplyRate: results.length > 0 ? falseAutoApplyCount / results.length : 0,
  };
}

export function scoreEvalResults(results: EvalCaseResult[]): EvalScorecard {
  const buckets = ALL_BUCKETS.map((b) => scoreGroup(b, results.filter((r) => r.bucket === b))).filter((s) => s.total > 0);
  const overall = scoreGroup('OVERALL', results);
  return { buckets, overall };
}

function fmtCell(m: { hits: number; denom: number; rate: number | null }): string {
  if (m.denom === 0 || m.rate === null) return '  n/a  ';
  return `${Math.round(m.rate * 100)}% (${m.hits}/${m.denom})`;
}

export function formatScorecardTable(scorecard: EvalScorecard): string {
  const header = [
    'Bucket'.padEnd(18),
    'N'.padStart(2),
    'Artist'.padStart(11),
    'Headliner'.padStart(11),
    'Anchor'.padStart(10),
    'AutoDate'.padStart(11),
    'Cand@3Date'.padStart(11),
    'AutoVenue'.padStart(11),
    'Cand@3Venue'.padStart(11),
    'AutoReg'.padStart(11),
    'Cand@3Reg'.padStart(11),
    'Format'.padStart(11),
    'Series'.padStart(11),
    'FalseAuto'.padStart(9),
  ].join(' | ');
  const sep = '-'.repeat(header.length);
  const row = (s: BucketScore) =>
    [
      s.bucket.padEnd(18),
      String(s.total).padStart(2),
      fmtCell(s.artistParsed).padStart(11),
      fmtCell(s.headliner).padStart(11),
      fmtCell(s.anchorInferred).padStart(10),
      fmtCell(s.autoDate).padStart(11),
      fmtCell(s.cand3Date).padStart(11),
      fmtCell(s.autoVenue).padStart(11),
      fmtCell(s.cand3Venue).padStart(11),
      fmtCell(s.autoRegion).padStart(11),
      fmtCell(s.cand3Region).padStart(11),
      fmtCell(s.format).padStart(11),
      fmtCell(s.series).padStart(11),
      String(s.falseAutoApplyCount).padStart(9),
    ].join(' | ');
  return [header, sep, ...scorecard.buckets.map(row), sep, row(scorecard.overall)].join('\n');
}

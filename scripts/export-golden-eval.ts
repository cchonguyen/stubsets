import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { normalizeName } from '../src/server/lineup/text.ts';
import {
  ALL_BUCKETS,
  findForbiddenPiiKeys,
  type CatalogSnapshot,
  type GoldenBucket,
  type GoldenEvalCase,
  type SnapshotEdition,
  type SnapshotEventSummary,
  type SnapshotVenue,
} from '../tests/eval/goldenSchema.ts';

dotenv.config();

const OUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../tests/eval/fixtures');
const EVENTS_OUT = path.join(OUT_DIR, 'goldenEvents.json');
const CATALOG_OUT = path.join(OUT_DIR, 'catalogSnapshot.json');

const AFTERPARTY_RE = /\b(after\s*party|afterparty|pre\s*party|preparty)\b/i;
const CLUB_KEYWORDS = /\b(club|nightclub|bar|lounge|warehouse|underground|rave|loft|basement|hall)\b/i;
const SHORTHAND_RE = /\b(\d{2}|20\d{2})\b|\bwknd\b|\bw[1-9]\b/i;
const DESCRIPTOR_STOPWORDS = new Set([
  'after',
  'party',
  'afterparty',
  'pre',
  'preparty',
  'official',
  'live',
  'tour',
  'presents',
  'show',
  'concert',
  'night',
  'day',
  'at',
  'the',
  'in',
  'with',
  'and',
  'festival',
  'weekender',
]);

function parseArgs(argv: string[]) {
  const dryRun = argv.includes('--dry-run');
  const limitArg = argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Math.max(10, Math.min(50, Number(limitArg.split('=')[1]) || 40)) : 40;
  return { dryRun, limit };
}

function classifyBucket(rawBlurb: string, ev: any, ed: any): GoldenBucket {
  if (AFTERPARTY_RE.test(rawBlurb) || AFTERPARTY_RE.test(ev.name ?? '')) {
    return 'afterparty_sibling';
  }
  const hasSeries = Boolean(ed?.series_slug || ev.series);
  const shorthandDiff = normalizeName(rawBlurb) !== normalizeName(ed?.name ?? ev.name ?? '') || SHORTHAND_RE.test(rawBlurb);
  if (hasSeries && shorthandDiff) {
    return 'series_shorthand';
  }
  const venueText = String(ed?.venue ?? ev.venue ?? '');
  if (CLUB_KEYWORDS.test(venueText) || CLUB_KEYWORDS.test(rawBlurb)) {
    return 'club_underground';
  }
  return 'tour_venue';
}

function makeAmbiguousNegatives(startIndex: number): GoldenEvalCase[] {
  const samples: Array<Omit<GoldenEvalCase, 'id' | 'bucket' | 'mode'>> = [
    {
      rawBlurb: 'Seven Lions 2024',
      inputHints: { year: 2024 },
      expected: { artistName: 'Seven Lions', allowAutoApply: false },
    },
    {
      rawBlurb: 'Porter Robinson Los Angeles 2024',
      inputHints: { year: 2024, city: 'Los Angeles' },
      expected: { artistName: 'Porter Robinson', city: 'Los Angeles', allowAutoApply: false },
    },
    {
      rawBlurb: 'Zedd Las Vegas 2024',
      inputHints: { year: 2024, city: 'Las Vegas' },
      expected: { artistName: 'Zedd', city: 'Las Vegas', allowAutoApply: false },
    },
    {
      rawBlurb: 'Illenium Red Rocks 2023',
      inputHints: { year: 2023 },
      expected: { artistName: 'Illenium', allowAutoApply: false },
    },
    {
      rawBlurb: 'Warehouse party downtown',
      inputHints: { year: 2024 },
      expected: { allowAutoApply: false },
    },
    {
      rawBlurb: 'Secret DJ set afterparty 2024',
      inputHints: { year: 2024 },
      expected: { allowAutoApply: false },
    },
  ];
  return samples.map((s, i) => ({
    id: `case-${String(startIndex + i).padStart(3, '0')}`,
    bucket: 'ambiguous_negative',
    mode: 'warm',
    ...s,
  }));
}

async function main() {
  const { dryRun, limit } = parseArgs(process.argv.slice(2));
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for scripts/export-golden-eval.ts');
  }

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  // Strictly allowlisted public/catalog columns — NEVER select user_id, email, notes, companions, rating, price, etc.
  const [eventsRes, editionsRes, seriesRes, artistsRes, artistAliasesRes, venuesRes, venueAliasesRes] = await Promise.all([
    db
      .from('logged_events')
      .select('id, name, year, start_date, end_date, venue, city, region, format, series, edition_id, captured')
      .is('deleted_at', null)
      .order('updated_at', { ascending: false })
      .limit(400),
    db
      .from('event_editions')
      .select('id, name, year, start_date, end_date, venue, venue_id, city, region, series_slug, format, status')
      .limit(600),
    db.from('event_series').select('slug, name, kind, aliases, city, region, artist_keys').limit(300),
    db.from('canonical_artists').select('key, name').limit(1500),
    db.from('artist_aliases').select('alias_normalized, canonical_name').limit(2000),
    db.from('canonical_venues').select('id, name, city, region, country, default_format').limit(1000),
    db.from('venue_aliases').select('alias_normalized, venue_id').limit(2000),
  ]);

  for (const [label, res] of [
    ['logged_events', eventsRes],
    ['event_editions', editionsRes],
    ['event_series', seriesRes],
    ['canonical_artists', artistsRes],
    ['artist_aliases', artistAliasesRes],
    ['canonical_venues', venuesRes],
    ['venue_aliases', venueAliasesRes],
  ] as const) {
    if (res.error) throw new Error(`Supabase read failed on ${label}: ${res.error.message}`);
  }

  const rawEvents = (eventsRes.data ?? []) as any[];
  const rawEditions = (editionsRes.data ?? []) as any[];
  const rawSeries = (seriesRes.data ?? []) as any[];
  const rawArtists = (artistsRes.data ?? []) as any[];
  const rawArtistAliases = (artistAliasesRes.data ?? []) as any[];
  const rawVenues = (venuesRes.data ?? []) as any[];
  const rawVenueAliases = (venueAliasesRes.data ?? []) as any[];

  const seriesBySlug = new Map(rawSeries.map((s) => [s.slug as string, s]));
  const editionByRealId = new Map(rawEditions.map((ed) => [ed.id as string, ed]));
  const venueByRealId = new Map(rawVenues.map((v) => [v.id as string, v]));
  const venueByNormName = new Map<string, any>();
  for (const v of rawVenues) {
    const vn = normalizeName(String(v.name ?? ''));
    if (vn && !venueByNormName.has(vn)) venueByNormName.set(vn, v);
  }
  const venueByAlias = new Map<string, any>();
  for (const va of rawVenueAliases) {
    const v = venueByRealId.get(va.venue_id);
    if (v && va.alias_normalized && !venueByAlias.has(String(va.alias_normalized))) {
      venueByAlias.set(String(va.alias_normalized), v);
    }
  }
  const artistByKey = new Map(rawArtists.map((a) => [String(a.key), String(a.name ?? a.key)]));
  const artistKeyByNorm = new Map<string, string>();
  for (const a of rawArtists) {
    const k = String(a.key);
    const kn = normalizeName(k);
    const nn = normalizeName(String(a.name ?? k));
    if (kn && !artistKeyByNorm.has(kn)) artistKeyByNorm.set(kn, k);
    if (nn && !artistKeyByNorm.has(nn)) artistKeyByNorm.set(nn, k);
  }
  const aliasesByArtistNorm = new Map<string, Set<string>>();
  for (const al of rawArtistAliases) {
    const cn = normalizeName(String(al.canonical_name ?? ''));
    const aliasNorm = String(al.alias_normalized ?? '').trim();
    if (!cn || !aliasNorm) continue;
    let set = aliasesByArtistNorm.get(cn);
    if (!set) {
      set = new Set();
      aliasesByArtistNorm.set(cn, set);
    }
    set.add(aliasNorm);
    const key = artistKeyByNorm.get(cn);
    if (key && !artistKeyByNorm.has(aliasNorm)) artistKeyByNorm.set(aliasNorm, key);
  }

  // Anonymize all event, edition, and venue IDs consistently across both JSON files.
  const eventIdMap = new Map<string, string>();
  const anonEventId = (realId: string) => {
    let id = eventIdMap.get(realId);
    if (!id) {
      id = `evt-${String(eventIdMap.size + 1).padStart(3, '0')}`;
      eventIdMap.set(realId, id);
    }
    return id;
  };
  const editionIdMap = new Map<string, string>();
  const anonEditionId = (realId: string) => {
    let id = editionIdMap.get(realId);
    if (!id) {
      id = `ed-${String(editionIdMap.size + 1).padStart(3, '0')}`;
      editionIdMap.set(realId, id);
    }
    return id;
  };
  const venueIdMap = new Map<string, string>();
  const anonVenueId = (realId: string) => {
    let id = venueIdMap.get(realId);
    if (!id) {
      id = `ven-${String(venueIdMap.size + 1).padStart(3, '0')}`;
      venueIdMap.set(realId, id);
    }
    return id;
  };

  // Prioritize rows with a raw captured.name that is shorter than or differs from the resolved title.
  const eligible = rawEvents
    .filter((ev) => {
      const capturedName = typeof ev.captured?.name === 'string' ? ev.captured.name.trim() : '';
      return capturedName.length >= 3 && Boolean(ev.start_date || ev.venue || ev.city);
    })
    .sort((a, b) => {
      const aEd = a.edition_id ? editionByRealId.get(a.edition_id) : undefined;
      const bEd = b.edition_id ? editionByRealId.get(b.edition_id) : undefined;
      const aCap = String(a.captured?.name ?? '').trim();
      const bCap = String(b.captured?.name ?? '').trim();
      const aTarget = String(aEd?.name ?? a.name ?? '').trim();
      const bTarget = String(bEd?.name ?? b.name ?? '').trim();
      const aDiff = normalizeName(aCap) !== normalizeName(aTarget) ? 1 : 0;
      const bDiff = normalizeName(bCap) !== normalizeName(bTarget) ? 1 : 0;
      if (bDiff !== aDiff) return bDiff - aDiff;
      return (aTarget.length - aCap.length) > (bTarget.length - bCap.length) ? -1 : 1;
    });

  const targetPerBucket = Math.max(6, Math.floor((limit - 6) / 4));
  const pickedByBucket = new Map<GoldenBucket, any[]>();
  for (const b of ALL_BUCKETS) pickedByBucket.set(b, []);

  for (const ev of eligible) {
    const rawBlurb = String(ev.captured.name).trim();
    const ed = ev.edition_id ? editionByRealId.get(ev.edition_id) : undefined;
    const bucket = classifyBucket(rawBlurb, ev, ed);
    const list = pickedByBucket.get(bucket)!;
    if (list.length >= targetPerBucket) continue;
    list.push({ ev, ed, rawBlurb });
  }

  const cases: GoldenEvalCase[] = [];
  const referencedVenueIds = new Set<string>();
  const referencedArtistKeys = new Set<string>();
  const includedRealEventIds = new Set<string>();
  const includedRealEditionIds = new Set<string>();

  // Fetch allowlisted performances (edition billing) & logged_event_sets (event billing) for selected cases only.
  const selectedRealEventIds: string[] = [];
  const selectedRealEditionIds: string[] = [];
  for (const bucket of ['series_shorthand', 'tour_venue', 'afterparty_sibling', 'club_underground'] as const) {
    for (const item of pickedByBucket.get(bucket) ?? []) {
      selectedRealEventIds.push(item.ev.id);
      if (item.ed?.id) selectedRealEditionIds.push(item.ed.id);
    }
  }
  const perfsByEdition = new Map<string, Array<{ artist_key: string; name: string; billing?: string | null }>>();
  if (selectedRealEditionIds.length > 0) {
    const perfRes = await db
      .from('performances')
      .select('edition_id, artist_key, name, billing')
      .in('edition_id', [...new Set(selectedRealEditionIds)])
      .limit(1500);
    if (perfRes.error) throw new Error(`Supabase read failed on performances: ${perfRes.error.message}`);
    for (const p of (perfRes.data ?? []) as any[]) {
      const list = perfsByEdition.get(p.edition_id) ?? [];
      list.push({ artist_key: String(p.artist_key ?? ''), name: String(p.name ?? ''), billing: p.billing ?? null });
      perfsByEdition.set(p.edition_id, list);
    }
  }
  const setsByEvent = new Map<string, Array<{ artist_key: string; role?: string | null }>>();
  if (selectedRealEventIds.length > 0) {
    const setsRes = await db
      .from('logged_event_sets')
      .select('logged_event_id, artist_key, role')
      .in('logged_event_id', [...new Set(selectedRealEventIds)])
      .limit(1000);
    if (setsRes.error) throw new Error(`Supabase read failed on logged_event_sets: ${setsRes.error.message}`);
    for (const s of (setsRes.data ?? []) as any[]) {
      const list = setsByEvent.get(s.logged_event_id) ?? [];
      list.push({ artist_key: String(s.artist_key ?? ''), role: s.role ?? null });
      setsByEvent.set(s.logged_event_id, list);
    }
  }

  for (const bucket of ['series_shorthand', 'tour_venue', 'afterparty_sibling', 'club_underground'] as const) {
    const list = pickedByBucket.get(bucket) ?? [];
    for (const item of list) {
      const { ev, ed, rawBlurb } = item;
      includedRealEventIds.add(ev.id);
      if (ed?.id) includedRealEditionIds.add(ed.id);
      if (ed?.venue_id) referencedVenueIds.add(ed.venue_id);
      const series = ed?.series_slug ? seriesBySlug.get(ed.series_slug) : undefined;
      const resolvedVenue = ev.venue ?? ed?.venue ?? null;
      const venueNorm = resolvedVenue ? normalizeName(String(resolvedVenue)) : '';
      const venueRow =
        (ed?.venue_id ? venueByRealId.get(ed.venue_id) : undefined) ??
        (venueNorm ? (venueByNormName.get(venueNorm) ?? venueByAlias.get(venueNorm)) : undefined);
      if (venueRow?.id) referencedVenueIds.add(venueRow.id);
      const blurbNorm = normalizeName(rawBlurb);
      const blurbClean = normalizeName(rawBlurb.replace(AFTERPARTY_RE, ' '));
      const isFestival = series?.kind === 'festival';

      const appearsInBlurb = (artistName?: string | null, artistKey?: string | null): boolean => {
        if (!blurbClean) return false;
        const candidates = new Set<string>();
        if (artistName) candidates.add(normalizeName(artistName));
        if (artistKey) candidates.add(normalizeName(artistKey));
        for (const base of [...candidates]) {
          const aliases = aliasesByArtistNorm.get(base);
          if (aliases) {
            for (const a of aliases) candidates.add(a);
          }
        }
        const hay = ` ${blurbClean} `;
        for (const c of candidates) {
          if (c.length < 2 || DESCRIPTOR_STOPWORDS.has(c)) continue;
          if (hay.includes(` ${c} `)) return true;
        }
        return false;
      };

      // Canonical headliner ground truth precedence:
      // 1. Edition performances (headliner matching blurb -> non-festival headliner / sole act)
      // 2. Series artist_keys[0]
      // 3. Event sets (headliner matching blurb -> non-festival headliner -> act matching blurb)
      // 4. Leading canonical_artists prefix in rawBlurb
      let resolvedArtistKey: string | null = null;
      let resolvedHeadlinerName: string | null = null;
      const edPerfs = ed?.id ? perfsByEdition.get(ed.id) ?? [] : [];
      if (edPerfs.length > 0) {
        const headliners = edPerfs.filter((p) => p.billing === 'headliner');
        const hitInBlurb = (p: { name: string; artist_key: string }) => {
          const pn = normalizeName(p.name || p.artist_key);
          return pn.length >= 2 && !DESCRIPTOR_STOPWORDS.has(pn) && (` ${blurbClean} `.includes(` ${pn} `) || blurbNorm.startsWith(`${pn} `));
        };
        const chosen =
          headliners.find(hitInBlurb) ??
          (!isFestival ? headliners[0] : undefined) ??
          (edPerfs.length === 1 ? edPerfs[0] : undefined) ??
          edPerfs.find(hitInBlurb);
        if (chosen) {
          resolvedArtistKey = chosen.artist_key || null;
          resolvedHeadlinerName = chosen.name || (resolvedArtistKey ? artistByKey.get(resolvedArtistKey) ?? null : null);
        }
      }
      if (!resolvedHeadlinerName && Array.isArray(series?.artist_keys) && series.artist_keys.length > 0) {
        const sk = String(series.artist_keys[0]);
        resolvedArtistKey = sk;
        resolvedHeadlinerName = artistByKey.get(sk) ?? sk;
      }
      if (!resolvedHeadlinerName) {
        const evSets = setsByEvent.get(ev.id) ?? [];
        const hitInBlurb = (s: { artist_key: string }) => {
          const name = artistByKey.get(s.artist_key) ?? s.artist_key;
          const sn = normalizeName(name);
          return sn.length >= 2 && !DESCRIPTOR_STOPWORDS.has(sn) && (` ${blurbClean} `.includes(` ${sn} `) || blurbNorm.startsWith(`${sn} `));
        };
        const headliners = evSets.filter((s) => s.role === 'headliner');
        const chosenSet =
          headliners.find(hitInBlurb) ??
          (!isFestival ? headliners[0] : undefined) ??
          (evSets.length === 1 ? evSets[0] : undefined) ??
          evSets.find(hitInBlurb);
        if (chosenSet?.artist_key) {
          resolvedArtistKey = chosenSet.artist_key;
          resolvedHeadlinerName = artistByKey.get(chosenSet.artist_key) ?? chosenSet.artist_key;
        }
      }
      if (!resolvedHeadlinerName) {
        const matchedArtist = rawArtists.find((a) => {
          const ak = normalizeName(a.name ?? a.key ?? '');
          return ak.length >= 3 && !DESCRIPTOR_STOPWORDS.has(ak) && (blurbClean === ak || blurbClean.startsWith(`${ak} `));
        });
        if (matchedArtist) {
          resolvedArtistKey = String(matchedArtist.key);
          resolvedHeadlinerName = String(matchedArtist.name ?? matchedArtist.key);
        }
      }
      if (resolvedHeadlinerName && DESCRIPTOR_STOPWORDS.has(normalizeName(resolvedHeadlinerName))) {
        resolvedArtistKey = null;
        resolvedHeadlinerName = null;
      }
      const matchedKey =
        (resolvedArtistKey && artistByKey.has(resolvedArtistKey) ? resolvedArtistKey : null) ??
        (resolvedHeadlinerName ? artistKeyByNorm.get(normalizeName(resolvedHeadlinerName)) ?? null : null);
      if (matchedKey) referencedArtistKeys.add(matchedKey);
      else if (resolvedArtistKey) referencedArtistKeys.add(resolvedArtistKey);
      const blurbArtistName =
        resolvedHeadlinerName && appearsInBlurb(resolvedHeadlinerName, matchedKey ?? resolvedArtistKey)
          ? resolvedHeadlinerName
          : null;

      const resolvedCity = ev.city ?? ed?.city ?? null;
      const resolvedRegion = ev.region ?? ed?.region ?? null;
      const resolvedFormat =
        (typeof ev.format === 'string' && ev.format.trim() ? ev.format.trim() : null) ??
        (typeof ed?.format === 'string' && ed.format.trim() ? ed.format.trim() : null) ??
        (typeof venueRow?.default_format === 'string' && venueRow.default_format.trim()
          ? venueRow.default_format.trim()
          : null) ??
        (isFestival ? 'Festival' : null);
      const resolvedYear = ev.year ?? ed?.year ?? (ev.start_date ? Number(String(ev.start_date).slice(0, 4)) : undefined);
      const hintCity = ev.captured?.city ? String(ev.captured.city).trim() : undefined;

      cases.push({
        id: `case-${String(cases.length + 1).padStart(3, '0')}`,
        bucket,
        mode: 'warm',
        rawBlurb,
        ...(resolvedYear || hintCity
          ? {
              inputHints: {
                ...(resolvedYear ? { year: resolvedYear } : {}),
                ...(hintCity ? { city: hintCity } : {}),
              },
            }
          : {}),
        looExclude: {
          eventId: anonEventId(ev.id),
          ...(ed?.id ? { editionId: anonEditionId(ed.id) } : {}),
        },
        expected: {
          artistName: blurbArtistName,
          headlinerName: resolvedHeadlinerName,
          startDate: ev.start_date ?? ed?.start_date ?? null,
          endDate: ev.end_date ?? ed?.end_date ?? null,
          venue: resolvedVenue,
          city: resolvedCity,
          region: resolvedRegion,
          format: resolvedFormat,
          seriesName: series?.name ?? ev.series ?? null,
          allowAutoApply: true,
        },
      });
    }
  }

  // Always include ambiguous/negative cases with allowAutoApply: false.
  cases.push(...makeAmbiguousNegatives(cases.length + 1));

  // Ensure every artist referenced by ANY exported case (including synthesized negatives) is in referencedArtistKeys.
  for (const c of cases) {
    for (const candidateName of [c.expected.artistName, c.expected.headlinerName]) {
      if (!candidateName) continue;
      const key = artistKeyByNorm.get(normalizeName(candidateName));
      if (key) referencedArtistKeys.add(key);
    }
  }

  // Carry over existing mockUpstream cassettes (brave, structured, geminiPages) by id or normalized rawBlurb.
  let preservedCassettes = 0;
  try {
    const existingRaw = await readFile(EVENTS_OUT, 'utf8');
    const existingCases = JSON.parse(existingRaw) as GoldenEvalCase[];
    const byId = new Map<string, GoldenEvalCase['mockUpstream']>();
    const byBlurb = new Map<string, GoldenEvalCase['mockUpstream']>();
    for (const ex of existingCases) {
      if (!ex.mockUpstream) continue;
      byId.set(ex.id, ex.mockUpstream);
      const nb = normalizeName(ex.rawBlurb);
      if (nb && !byBlurb.has(nb)) byBlurb.set(nb, ex.mockUpstream);
    }
    for (const c of cases) {
      const carried = byId.get(c.id) ?? byBlurb.get(normalizeName(c.rawBlurb));
      if (carried) {
        c.mockUpstream = carried;
        preservedCassettes += 1;
      }
    }
  } catch {
    // No existing goldenEvents.json yet.
  }

  // Include sibling anchor events/editions across ALL years present in the exported cases.
  const caseYears = new Set<number>();
  const afterpartyYears = new Set<number>();
  for (const c of cases) {
    const y = c.inputHints?.year ?? (c.expected.startDate ? Number(c.expected.startDate.slice(0, 4)) : undefined);
    if (y && Number.isFinite(y)) {
      caseYears.add(y);
      if (c.bucket === 'afterparty_sibling') afterpartyYears.add(y);
    }
  }
  const anchorEvents = rawEvents.filter(
    (ev) =>
      ev.start_date &&
      (ev.venue || ev.city) &&
      !AFTERPARTY_RE.test(String(ev.name ?? '')) &&
      (includedRealEventIds.has(ev.id) || (ev.year && caseYears.has(Number(ev.year)))),
  );
  const eventSummaries: SnapshotEventSummary[] = anchorEvents.slice(0, 250).map((ev) => ({
    id: anonEventId(ev.id),
    name: String(ev.name ?? ''),
    ...(ev.year ? { year: Number(ev.year) } : {}),
    ...(ev.start_date ? { startDate: String(ev.start_date) } : {}),
    ...(ev.end_date ? { endDate: String(ev.end_date) } : {}),
    ...(ev.venue ? { venue: String(ev.venue) } : {}),
    ...(ev.city ? { city: String(ev.city) } : {}),
    ...(ev.region ? { region: String(ev.region) } : {}),
  }));

  const selectedVenues = rawVenues.filter((v) => {
    if (referencedVenueIds.has(v.id)) return true;
    return /red rocks|gothic|gorge|kia forum|shrine|brooklyn mirage|academy|palladium/i.test(String(v.name ?? ''));
  });
  for (const v of selectedVenues) referencedVenueIds.add(v.id);

  const canonical_venues: SnapshotVenue[] = selectedVenues.map((v) => ({
    id: anonVenueId(v.id),
    name: String(v.name ?? ''),
    ...(v.city ? { city: String(v.city) } : {}),
    ...(v.region ? { region: String(v.region) } : {}),
    ...(v.country ? { country: String(v.country) } : {}),
    ...(v.default_format ? { defaultFormat: String(v.default_format) } : {}),
  }));

  const venue_aliases = rawVenueAliases
    .filter((va) => referencedVenueIds.has(va.venue_id))
    .map((va) => ({
      aliasNormalized: String(va.alias_normalized),
      venueId: anonVenueId(va.venue_id),
    }));

  const event_editions: SnapshotEdition[] = rawEditions
    .filter(
      (ed) =>
        includedRealEditionIds.has(ed.id) ||
        (ed.venue_id && referencedVenueIds.has(ed.venue_id)) ||
        (ed.year && afterpartyYears.has(Number(ed.year))),
    )
    .slice(0, 300)
    .map((ed) => {
      const series = ed.series_slug ? seriesBySlug.get(ed.series_slug) : undefined;
      return {
        id: anonEditionId(ed.id),
        name: String(ed.name ?? ''),
        year: Number(ed.year),
        ...(ed.start_date ? { startDate: String(ed.start_date) } : {}),
        ...(ed.end_date ? { endDate: String(ed.end_date) } : {}),
        ...(ed.venue ? { venue: String(ed.venue) } : {}),
        ...(ed.venue_id ? { venueId: anonVenueId(ed.venue_id) } : {}),
        ...(ed.city ? { city: String(ed.city) } : {}),
        ...(ed.region ? { region: String(ed.region) } : {}),
        ...(ed.series_slug ? { seriesSlug: String(ed.series_slug) } : {}),
        ...(series?.name ? { seriesName: String(series.name) } : {}),
        ...(ed.status ? { status: String(ed.status) } : {}),
      };
    });

  // Targeted fetch to avoid PostgREST's 1,000-row cap silently dropping referenced artists
  // (e.g. "Seven Lions", "ODESZA", "San Holo", "Oliver Smith", "Fred again..", "Agents of Time", "Jeff Mills", "Illenium").
  const wantedArtistKeys = new Set<string>(referencedArtistKeys);
  for (const c of cases) {
    for (const candidateName of [c.expected.artistName, c.expected.headlinerName]) {
      if (!candidateName) continue;
      const norm = normalizeName(candidateName);
      if (norm) wantedArtistKeys.add(norm);
    }
  }
  const haveArtistKeys = new Set(rawArtists.map((a) => String(a.key)));
  const missingArtistKeys = [...wantedArtistKeys].filter((k) => k && !haveArtistKeys.has(k));
  if (missingArtistKeys.length > 0) {
    const extraRes = await db
      .from('canonical_artists')
      .select('key, name')
      .in('key', missingArtistKeys)
      .limit(200);
    if (extraRes.error) throw new Error(`Supabase read failed on canonical_artists (referenced): ${extraRes.error.message}`);
    for (const a of (extraRes.data ?? []) as any[]) {
      const k = String(a.key);
      if (!haveArtistKeys.has(k)) {
        rawArtists.push(a);
        haveArtistKeys.add(k);
        const kn = normalizeName(k);
        const nn = normalizeName(String(a.name ?? k));
        if (kn && !artistKeyByNorm.has(kn)) artistKeyByNorm.set(kn, k);
        if (nn && !artistKeyByNorm.has(nn)) artistKeyByNorm.set(nn, k);
        referencedArtistKeys.add(k);
      }
    }
  }

  // Also fetch any missing artist_aliases for referenced artists.
  const referencedCanonicalNames = [...new Set(
    rawArtists
      .filter((a) => referencedArtistKeys.has(String(a.key)) || wantedArtistKeys.has(normalizeName(String(a.name ?? a.key))))
      .map((a) => String(a.name ?? a.key)),
  )];
  if (referencedCanonicalNames.length > 0) {
    const extraAliasRes = await db
      .from('artist_aliases')
      .select('alias_normalized, canonical_name')
      .in('canonical_name', referencedCanonicalNames)
      .limit(500);
    if (!extraAliasRes.error) {
      const seenAlias = new Set(rawArtistAliases.map((al) => `${al.alias_normalized}|${al.canonical_name}`));
      for (const al of (extraAliasRes.data ?? []) as any[]) {
        const sig = `${al.alias_normalized}|${al.canonical_name}`;
        if (!seenAlias.has(sig)) {
          rawArtistAliases.push(al);
          seenAlias.add(sig);
        }
      }
    }
  }

  // Include ALL referenced artists (never truncated behind the 250-row slice) + small top slice for breadth.
  const artistSet = new Set<string>([...referencedArtistKeys, ...wantedArtistKeys]);
  for (const a of rawArtists.slice(0, 250)) artistSet.add(a.key);
  const canonical_artists = rawArtists
    .filter((a) => artistSet.has(a.key) || artistSet.has(normalizeName(String(a.name ?? a.key))))
    .map((a) => ({ key: String(a.key), name: String(a.name ?? a.key) }));

  const includedArtistNorms = new Set<string>();
  for (const a of canonical_artists) {
    includedArtistNorms.add(normalizeName(a.key));
    includedArtistNorms.add(normalizeName(a.name));
  }
  const artist_aliases = rawArtistAliases
    .filter((al) => includedArtistNorms.has(normalizeName(String(al.canonical_name ?? ''))))
    .map((al) => {
      const cn = normalizeName(String(al.canonical_name ?? ''));
      return { aliasNormalized: String(al.alias_normalized), artistKey: artistKeyByNorm.get(cn) ?? cn };
    });

  const usedSeriesSlugs = new Set(event_editions.map((e) => e.seriesSlug).filter(Boolean) as string[]);
  const event_series = rawSeries
    .filter((s) => usedSeriesSlugs.has(s.slug))
    .map((s) => ({
      slug: String(s.slug),
      name: String(s.name ?? s.slug),
      ...(s.kind ? { kind: String(s.kind) } : {}),
      ...(Array.isArray(s.aliases) && s.aliases.length ? { aliases: s.aliases.map(String) } : {}),
      ...(s.city ? { city: String(s.city) } : {}),
      ...(s.region ? { region: String(s.region) } : {}),
    }));

  const snapshot: CatalogSnapshot = {
    exportedAt: new Date().toISOString(),
    source: 'supabase',
    canonical_artists,
    artist_aliases,
    canonical_venues,
    venue_aliases,
    event_series,
    event_editions,
    eventSummaries,
  };

  // Hard PII scan before writing anything to git-tracked fixtures.
  const piiHits = [...findForbiddenPiiKeys(cases, 'goldenEvents'), ...findForbiddenPiiKeys(snapshot, 'catalogSnapshot')];
  if (piiHits.length > 0) {
    throw new Error(`Aborted export — forbidden PII keys detected: ${piiHits.join(', ')}`);
  }

  const bucketCounts = Object.fromEntries(ALL_BUCKETS.map((b) => [b, cases.filter((c) => c.bucket === b).length]));
  if (dryRun) {
    console.log(JSON.stringify({ dryRun: true, totalCases: cases.length, bucketCounts, catalogCounts: {
      artists: canonical_artists.length,
      artistAliases: artist_aliases.length,
      venues: canonical_venues.length,
      venueAliases: venue_aliases.length,
      series: event_series.length,
      editions: event_editions.length,
      eventSummaries: eventSummaries.length,
    } }, null, 2));
    return;
  }

  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(EVENTS_OUT, `${JSON.stringify(cases, null, 2)}\n`, 'utf8');
  await writeFile(CATALOG_OUT, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ exported: true, totalCases: cases.length, preservedCassettes, bucketCounts }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

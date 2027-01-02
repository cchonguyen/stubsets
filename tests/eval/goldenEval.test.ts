import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decomposeBlurb } from '../../src/server/events/blurb.ts';
import { braveFinder, researchEvent, type DetailFinder } from '../../src/server/events/details.ts';
import { checkedCandidate } from '../../src/server/events/detailsGemini.ts';
import { newEvent } from '../../src/server/events/service.ts';
import { FORMATS } from '../../src/shared/formats.ts';
import { splitCity } from '../../src/server/events/regions.ts';
import { normalizeName } from '../../src/server/lineup/text.ts';
import type { Fetcher } from '../../src/server/lineup/types.ts';
import {
  checkBraveBudget,
  EVAL_BRAVE_MONTHLY_CAP,
} from '../../scripts/record-golden-cassettes.ts';
import {
  createInMemoryBlurbStore,
  findForbiddenPiiKeys,
  formatScorecardTable,
  maskCatalogForCase,
  scoreEvalResults,
  type CatalogSnapshot,
  type EvalCaseResult,
  type GoldenEvalCase,
} from './goldenSchema.ts';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-12-25T12:00:00Z');

type OfflineGeminiPage = NonNullable<NonNullable<GoldenEvalCase['mockUpstream']>['geminiPages']>[string] & {
  performers?: string[];
  eventTypeHints?: string[];
  expectRejected?: boolean;
};

let originalFetch: typeof globalThis.fetch;

before(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    throw new Error(`Unmocked network call blocked inside goldenEval.test.ts: ${String(input)}`);
  }) as typeof globalThis.fetch;
});

after(() => {
  globalThis.fetch = originalFetch;
});

const blockedFetcher: Fetcher = {
  async get(url: string) {
    throw new Error(`Unmocked Fetcher.get blocked inside goldenEval.test.ts: ${url}`);
  },
};

async function loadFixtures(): Promise<{ cases: GoldenEvalCase[]; snapshot: CatalogSnapshot }> {
  const [rawCases, rawSnapshot] = await Promise.all([
    readFile(path.join(DIR, 'fixtures/goldenEvents.json'), 'utf8'),
    readFile(path.join(DIR, 'fixtures/catalogSnapshot.json'), 'utf8'),
  ]);
  return {
    cases: JSON.parse(rawCases) as GoldenEvalCase[],
    snapshot: JSON.parse(rawSnapshot) as CatalogSnapshot,
  };
}

test('invariant: golden fixtures contain zero forbidden PII keys and preserve all 25 Brave cassettes', async () => {
  const { cases, snapshot } = await loadFixtures();
  assert.ok(cases.length >= 10, `expected at least 10 golden cases, got ${cases.length}`);
  const braveCount = cases.filter((c) => (c.mockUpstream?.brave?.length ?? 0) >= 1).length;
  assert.ok(braveCount >= 25, `expected at least 25 preserved Brave cassettes, got ${braveCount}`);
  const clashfinderCount = cases.filter((c) => (c.mockUpstream?.structured ?? []).some((s) => s.sourceType === 'clashfinder')).length;
  assert.ok(clashfinderCount >= 2, `expected at least 2 preserved Clashfinder cassettes, got ${clashfinderCount}`);
  assert.deepEqual(findForbiddenPiiKeys(cases, 'goldenEvents'), []);
  assert.deepEqual(findForbiddenPiiKeys(snapshot, 'catalogSnapshot'), []);
});

test('invariant: LOO masking hides target event/edition while keeping sibling anchor events queryable across years', async () => {
  const { snapshot } = await loadFixtures();
  const sampleCase: GoldenEvalCase = {
    id: 'loo-check',
    bucket: 'afterparty_sibling',
    mode: 'warm',
    rawBlurb: 'Seven Lions red rocks after party',
    looExclude: {
      eventId: snapshot.eventSummaries[0]?.id,
      editionId: snapshot.event_editions[0]?.id,
    },
    expected: { artistName: 'Seven Lions', venue: 'Gothic Theatre', allowAutoApply: false },
  };
  const masked = maskCatalogForCase(snapshot, sampleCase);
  if (sampleCase.looExclude?.eventId) {
    assert.ok(!masked.eventSummaries.some((e) => e.id === sampleCase.looExclude!.eventId));
  }
  if (sampleCase.looExclude?.editionId) {
    assert.ok(!masked.event_editions.some((e) => e.id === sampleCase.looExclude!.editionId));
  }
  if (snapshot.eventSummaries.length > 1) {
    assert.equal(masked.eventSummaries.length, snapshot.eventSummaries.length - 1);
  }
  const years = new Set(masked.eventSummaries.map((e) => e.year).filter(Boolean));
  assert.ok(years.size >= 2, `expected multi-year sibling anchors in snapshot, got years: ${[...years].join(', ')}`);

  // Cold mode also strips case-specific artist/venue rows.
  const firstArtist = snapshot.canonical_artists[0];
  if (firstArtist) {
    const coldMasked = maskCatalogForCase(snapshot, {
      ...sampleCase,
      mode: 'cold',
      expected: { artistName: firstArtist.name, allowAutoApply: false },
    });
    assert.ok(!coldMasked.canonical_artists.some((a) => a.key === firstArtist.key));
  }
});

test('invariant: automated Brave eval budget guard enforces 250/month hard cap', () => {
  assert.equal(EVAL_BRAVE_MONTHLY_CAP, 250);
  const ok = checkBraveBudget({ '2026-12': { used: 225, updatedAt: NOW.toISOString() } }, '2026-12', 25);
  assert.equal(ok.ok, true);
  assert.equal(ok.remaining, 0);

  const blocked = checkBraveBudget({ '2026-12': { used: 230, updatedAt: NOW.toISOString() } }, '2026-12', 25);
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /exceeded/i);

  const nextMonth = checkBraveBudget({ '2026-12': { used: 250, updatedAt: NOW.toISOString() } }, '2027-01', 25);
  assert.equal(nextMonth.ok, true);
  assert.equal(nextMonth.remaining, 225);
});

test('golden dataset offline replay: zero false auto-applies and baseline scorecard', async () => {
  const { cases, snapshot } = await loadFixtures();
  let pageFixturesExecuted = 0;
  let pageFixturesAccepted = 0;
  let pageFixturesRejected = 0;
  const unexpectedAccepts: string[] = [];
  const results: EvalCaseResult[] = [];
  const prevBraveKey = process.env.BRAVE_SEARCH_API_KEY;
  process.env.BRAVE_SEARCH_API_KEY = 'offline-cassette';
  try {
    for (const c of cases) {
      const masked = maskCatalogForCase(snapshot, c);
      const store = createInMemoryBlurbStore(masked);
      const blurb = await decomposeBlurb(
        {
          name: c.rawBlurb,
          year: c.inputHints?.year,
          city: c.inputHints?.city,
          eventId: c.looExclude?.eventId,
        },
        store,
      );

      const cassetteFinders: DetailFinder[] = [];
      const structured = c.mockUpstream?.structured ?? [];
      if (structured.length > 0) {
        const byProvider = new Map<'ticketmaster' | 'setlistfm' | 'clashfinder', typeof structured>();
        for (const s of structured) {
          const list = byProvider.get(s.sourceType) ?? [];
          list.push(s);
          byProvider.set(s.sourceType, list);
        }
        for (const [provider, rows] of byProvider.entries()) {
          cassetteFinders.push({
            id: provider,
            enabled: () => true,
            withoutYear: provider === 'setlistfm',
            async find() {
              return rows.map((s, idx) => ({
                id: `${c.id}-${provider}-${idx}`,
                name: s.name,
                ...(s.tourName ? { tourName: s.tourName } : {}),
                startDate: s.startDate,
                endDate: s.endDate,
                venue: s.venue,
                city: s.city,
                region: s.region,
                country: s.country,
                ...(s.performers?.length
                  ? { performers: s.performers.map((name) => ({ name, sourceType: s.sourceType, sourceUrl: s.sourceUrl })) }
                  : {}),
                ...(s.eventTypeHints?.length ? { eventTypeHints: s.eventTypeHints as any } : {}),
                ...(typeof s.billSize === 'number' && s.billSize > 0 ? { billSize: s.billSize } : {}),
                ...(s.chooseOnly ? { chooseOnly: true } : {}),
                sources: [{ sourceType: s.sourceType, sourceUrl: s.sourceUrl, fields: ['startDate', 'venue', 'city'] }],
              }));
            },
          });
        }
      }

      const braveResults = c.mockUpstream?.brave ?? [];
      const caseFetcher: Fetcher =
        braveResults.length > 0
          ? {
              async get(url: string) {
                if (url.startsWith('https://api.search.brave.com/')) {
                  return {
                    status: 200,
                    url,
                    headers: {},
                    body: JSON.stringify({ web: { results: braveResults } }),
                  };
                }
                // Never fetch external HTML during offline replay; return 404 so JSON-LD place enrichment skips cleanly.
                return { status: 404, url, headers: {}, body: '' };
              },
            }
          : blockedFetcher;
      if (braveResults.length > 0) {
        cassetteFinders.push(braveFinder);
      }

      const geminiPages = c.mockUpstream?.geminiPages;
      const reader =
        geminiPages && Object.keys(geminiPages).length > 0
          ? {
              async read(q: { name: string; year?: number }) {
                const out = [];
                for (const [url, p] of Object.entries(geminiPages) as Array<[string, OfflineGeminiPage]>) {
                  pageFixturesExecuted += 1;
                  const text = p.text ?? [p.dateQuote, p.placeQuote].filter(Boolean).join(' ');
                  const cand = checkedCandidate(q, url, text, p);
                  if (cand) {
                    pageFixturesAccepted += 1;
                    if (p.expectRejected) unexpectedAccepts.push(`${c.id}:${url}`);
                    out.push(cand);
                  } else {
                    pageFixturesRejected += 1;
                  }
                }
                return out;
              },
            }
          : undefined;

      const eventInput = [c.rawBlurb, c.inputHints?.year].filter(Boolean).join(' ');
      const ev = {
        ...newEvent(eventInput, NOW),
        ...(c.inputHints?.city ? { city: c.inputHints.city } : {}),
      };
      const resolved = await researchEvent(ev, cassetteFinders, caseFetcher, NOW, reader as any, undefined, { store });

      const autoApplied = resolved.details.status === 'matched';
      const falseAutoApply = !c.expected.allowAutoApply && autoApplied;

      const sameText = (a?: string | null, b?: string | null) =>
        Boolean(a && b && normalizeName(a) === normalizeName(b));
      const top3 = (resolved.details.candidates ?? []).slice(0, 3);
      const cand3DateHit = Boolean(
        c.expected.startDate &&
          (resolved.startDate === c.expected.startDate || top3.some((cand) => cand.startDate === c.expected.startDate)),
      );
      const cand3VenueHit = Boolean(
        c.expected.venue &&
          (sameText(resolved.venue, c.expected.venue) || top3.some((cand) => sameText(cand.venue, c.expected.venue))),
      );
      const cand3RegionHit = Boolean(
        c.expected.region &&
          (sameText(resolved.region, c.expected.region) ||
            top3.some((cand) => {
              const effectiveReg = cand.region ?? splitCity({ city: cand.city, region: cand.region }, true, false).region;
              return sameText(effectiveReg, c.expected.region);
            })),
      );
      const headlinerHit = Boolean(
        c.expected.headlinerName &&
          (sameText(blurb.artistName, c.expected.headlinerName) ||
            top3.some(
              (cand) =>
                (cand.performers ?? []).some((p) => sameText(p.name, c.expected.headlinerName)) ||
                (cand.stagedPerformers ?? []).some((p) => sameText(p.rawName, c.expected.headlinerName)),
            )),
      );

      const FORMAT_KEY_BY_LABEL = new Map<string, string>();
      for (const f of FORMATS) {
        FORMAT_KEY_BY_LABEL.set(normalizeName(f.key), f.key);
        FORMAT_KEY_BY_LABEL.set(normalizeName(f.label), f.key);
      }
      const normFormat = (v?: string | null): string | null => {
        if (!v) return null;
        const n = normalizeName(v);
        if (FORMAT_KEY_BY_LABEL.has(n)) return FORMAT_KEY_BY_LABEL.get(n)!;
        if (n === 'club') return 'club_night';
        if (n === 'preparty' || n === 'pre party') return 'pre_party';
        return n;
      };
      const expectedFmt = normFormat(c.expected.format);
      const predictedFmts = [blurb.inferredFormat?.format, ...top3.map((cand) => cand.inferredFormat?.format)]
        .map(normFormat)
        .filter((f): f is string => Boolean(f));
      const formatHit = Boolean(expectedFmt && predictedFmts.includes(expectedFmt));
      const seriesHit = Boolean(
        c.expected.seriesName &&
          (sameText(blurb.seriesName, c.expected.seriesName) ||
            top3.some((cand) => sameText(cand.seriesName, c.expected.seriesName))),
      );

      results.push({
        id: c.id,
        bucket: c.bucket,
        mode: c.mode,
        autoApplied,
        allowAutoApply: c.expected.allowAutoApply,
        falseAutoApply,
        metrics: {
          artistParsed: c.expected.artistName ? sameText(blurb.artistName, c.expected.artistName) : null,
          headliner: c.expected.headlinerName ? headlinerHit : null,
          anchorInferred: c.bucket === 'afterparty_sibling' ? blurb.anchorSource !== 'none' : null,
          autoDate: c.expected.startDate ? resolved.startDate === c.expected.startDate : null,
          cand3Date: c.expected.startDate ? cand3DateHit : null,
          autoVenue: c.expected.venue ? sameText(resolved.venue, c.expected.venue) : null,
          cand3Venue: c.expected.venue ? cand3VenueHit : null,
          autoRegion: c.expected.region ? sameText(resolved.region, c.expected.region) : null,
          cand3Region: c.expected.region ? cand3RegionHit : null,
          format: c.expected.format ? formatHit : null,
          series: c.expected.seriesName ? seriesHit : null,
        },
      });
    }
  } finally {
    if (prevBraveKey === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = prevBraveKey;
  }

  const scorecard = scoreEvalResults(results);
  console.log(`\nGolden Eval Baseline Scorecard (${snapshot.source}):\n${formatScorecardTable(scorecard)}\n`);
  console.log(
    `Offline geminiPages replay: executed=${pageFixturesExecuted}, accepted=${pageFixturesAccepted}, rejected=${pageFixturesRejected}\n`,
  );
  assert.ok(
    pageFixturesExecuted >= 6,
    `expected at least 6 offline geminiPages fixtures executed, got ${pageFixturesExecuted}`,
  );
  assert.ok(
    pageFixturesRejected >= 2,
    `expected at least 2 rejected adversarial/hallucination geminiPages fixtures, got ${pageFixturesRejected}`,
  );
  assert.deepEqual(
    unexpectedAccepts,
    [],
    `hallucinated/ungrounded geminiPages fixtures must be rejected by checkedCandidate/isVerbatim`,
  );
  const offenders = results.filter((r) => r.falseAutoApply);
  assert.equal(
    scorecard.overall.falseAutoApplyCount,
    0,
    `falseAutoApplyCount must be 0 across all golden cases; offenders: ${offenders.map((o) => o.id).join(', ')}`,
  );
});

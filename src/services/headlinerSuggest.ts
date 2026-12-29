// Browser-safe 1-tap headliner suggestion helper for EditionFactsForm and Stage 2 LineupReview.
// Pure code, zero Node imports, zero network calls. Mirrors headlinerFill's clean-match rules.
import { normalizeName } from '../server/lineup/normalizeName';

const NON_HEADLINER_TITLE_RE =
  /\b(?:tribute|emo\s+nite|emo\s+night|karaoke|sing[\s-]?along|cover\s+band|candlelight|themed?\s+night|dance\s+party|listening\s+party|music\s+of|night\s+of)\b/i;

const MIN_SUBSTRING_ACT_LEN = 3;

export interface HeadlinerCandidateEdition {
  name?: string | null;
  seriesKind?: 'festival' | 'tour' | 'concert';
  format?: string | null;
  seriesBrand?: string | null;
  seriesBrandId?: string | null;
  seriesArtistKeys?: readonly string[] | null;
  artistKeys?: readonly string[] | null;
  startDate?: string | null;
  endDate?: string | null;
}

export interface HeadlinerCandidateAct {
  artistKey?: string;
  name: string;
  billing?: 'headliner' | 'support' | '' | null;
  status?: 'billed' | 'performed' | 'cancelled';
}

export interface CleanHeadlinerSuggestion {
  artistKeys: string[];
  artistNames: string[];
  reason: string;
}

function matchTitle(editionName: string, actName: string): 'exact' | 'whole-word' | null {
  const normTitle = normalizeName(editionName);
  const normAct = normalizeName(actName);
  if (!normTitle || !normAct) return null;
  if (normTitle === normAct) return 'exact';
  if (normAct.length < MIN_SUBSTRING_ACT_LEN) return null;
  const titleTokens = normTitle.split(' ');
  const actTokens = normAct.split(' ');
  if (actTokens.length > titleTokens.length) return null;
  for (let i = 0; i <= titleTokens.length - actTokens.length; i++) {
    let ok = true;
    for (let j = 0; j < actTokens.length; j++) {
      if (titleTokens[i + j] !== actTokens[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return 'whole-word';
  }
  return null;
}

export function isEligibleStandaloneConcert(ed: HeadlinerCandidateEdition): boolean {
  if (ed.seriesKind === 'festival') return false;
  if (ed.format === 'festival' || ed.format === 'camping_festival') return false;
  if (ed.seriesBrandId || ed.seriesBrand) return false;
  if ((ed.seriesKind === 'tour' || ed.seriesKind === 'concert') && ed.seriesArtistKeys?.length) return false;
  if (ed.endDate && ed.startDate && ed.endDate !== ed.startDate) return false;
  return true;
}

/**
 * Returns a clean 1-tap headliner suggestion for standalone concerts missing edition.artistKeys.
 * Returns null on festivals, brand-precedence events, tours, tribute nights, or ambiguous bills.
 */
export function suggestEditionHeadlinersClient(
  edition: HeadlinerCandidateEdition,
  acts: readonly HeadlinerCandidateAct[],
  canonicalArtists?: ReadonlyArray<{ key: string; name: string }>,
): CleanHeadlinerSuggestion | null {
  if (edition.artistKeys?.length) return null;
  if (!isEligibleStandaloneConcert(edition)) return null;
  const rawTitle = (edition.name ?? '').trim();
  if (!normalizeName(rawTitle) || NON_HEADLINER_TITLE_RE.test(rawTitle)) return null;

  const live = acts.filter((a) => a.status !== 'cancelled' && a.name.trim().length > 0);
  const keyOf = (a: HeadlinerCandidateAct) => normalizeName(a.artistKey || a.name);

  // 1. Explicit headliners already on the bill (1-2 headliners).
  const explicitHeads = live.filter((a) => a.billing === 'headliner');
  if (explicitHeads.length >= 1 && explicitHeads.length <= 2) {
    const seen = new Set<string>();
    const artistKeys: string[] = [];
    const artistNames: string[] = [];
    for (const a of explicitHeads) {
      const k = keyOf(a);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      artistKeys.push(k);
      artistNames.push(a.name.trim());
    }
    if (artistKeys.length > 0) {
      return {
        artistKeys,
        artistNames,
        reason: artistKeys.length === 1 ? 'Explicit headliner on the lineup' : 'Explicit co-headliners on the lineup',
      };
    }
  }
  if (explicitHeads.length > 2) return null;

  // 2. Support-only bill: 1 unmarked act matching event title on whole-word boundary.
  if (live.length >= 2 && live.some((a) => a.billing === 'support')) {
    const unmarked = live.filter((a) => !a.billing);
    if (unmarked.length === 1 && matchTitle(rawTitle, unmarked[0].name)) {
      const k = keyOf(unmarked[0]);
      if (k) {
        return {
          artistKeys: [k],
          artistNames: [unmarked[0].name.trim()],
          reason: `Sole unmarked act matching event title (${live.length - 1} support)`,
        };
      }
    }
    return null;
  }

  // 3. Unmarked live act matching event title (exact first, then single whole-word hit).
  const unmarked = live.filter((a) => !a.billing);
  const exact = unmarked.filter((a) => matchTitle(rawTitle, a.name) === 'exact');
  if (exact.length === 1) {
    const k = keyOf(exact[0]);
    if (k) {
      return { artistKeys: [k], artistNames: [exact[0].name.trim()], reason: 'Event title matches act on lineup' };
    }
  }
  const wordHits = unmarked.filter((a) => matchTitle(rawTitle, a.name) !== null);
  const uniqueHits: Array<{ key: string; name: string }> = [];
  const seenKeys = new Set<string>();
  for (const h of wordHits) {
    const k = keyOf(h);
    if (!k || seenKeys.has(k)) continue;
    seenKeys.add(k);
    uniqueHits.push({ key: k, name: h.name.trim() });
  }
  if (uniqueHits.length === 1) {
    return {
      artistKeys: [uniqueHits[0].key],
      artistNames: [uniqueHits[0].name],
      reason: 'Event title names act on lineup',
    };
  }

  // 4. Stage-1-only (0 live acts): exact normalized title match in cached canonical artists.
  if (live.length === 0 && canonicalArtists?.length) {
    const titleKey = normalizeName(rawTitle);
    const hit = canonicalArtists.find((a) => normalizeName(a.key) === titleKey || normalizeName(a.name) === titleKey);
    if (hit) {
      const k = normalizeName(hit.key) || titleKey;
      return { artistKeys: [k], artistNames: [hit.name], reason: 'Event title matches canonical artist' };
    }
  }

  return null;
}

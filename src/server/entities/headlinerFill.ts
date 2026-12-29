// Chunked, undoable Fill Headliners tool for Manage > Tools.
// Operates strictly on shared event_editions via writeEdition(..., { headerOnly: true }) —
// never touches personal logged_events (edition_id IS NULL) or performances.billing.
import { writeEdition } from '../canon/editions';
import { CONCERT_MAX_ACTS } from '../events/scale';
import { currentBudget } from '../lineup/budget';
import { normalizeName } from '../lineup/normalizeName';
import type { LineupStore } from '../lineup/store/types';
import type { EditionHeader, EditionPerformance } from '../lineup/types';

// Tribute / theme-night titles should never promote a performer on the bill to headliner.
const NON_HEADLINER_TITLE_RE =
  /\b(?:tribute|emo\s+nite|emo\s+night|karaoke|sing[\s-]?along|cover\s+band|candlelight|themed?\s+night|dance\s+party|listening\s+party|music\s+of|night\s+of)\b/i;

const MIN_SUBSTRING_ACT_LEN = 3;

export type HeadlinerMatchTier = 'clean' | 'confirm';

export interface HeadlinerSuggestion {
  tier: HeadlinerMatchTier;
  artistKeys: string[];
  artistNames: string[];
  reason: string;
}

export interface HeadlinerFillItem {
  editionId: string;
  editionName: string;
  year: number;
  startDate?: string;
  venue?: string;
  tier: HeadlinerMatchTier;
  artistKeys: string[];
  artistNames: string[];
  reason: string;
}

export interface HeadlinerFillPreview {
  clean: HeadlinerFillItem[];
  confirm: HeadlinerFillItem[];
  scanned: number;
}

export interface HeadlinerFillApplyItem {
  editionId: string;
  artistKeys: string[];
}

export interface HeadlinerFillApplyResult {
  applied: number;
  skipped: number;
  left: number;
  remaining: HeadlinerFillApplyItem[];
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

export function isEligibleForEditionArtistKeys(
  ed: Pick<EditionHeader, 'seriesKind' | 'format' | 'seriesBrandId' | 'seriesBrand' | 'seriesArtistKeys' | 'endDate' | 'startDate'>,
): boolean {
  if (ed.seriesKind === 'festival') return false;
  if (ed.format === 'festival' || ed.format === 'camping_festival') return false;
  if (ed.seriesBrandId || ed.seriesBrand) return false;
  if (ed.seriesKind === 'tour' && ed.seriesArtistKeys?.length) return false;
  if (ed.endDate && ed.startDate && ed.endDate !== ed.startDate) return false;
  return true;
}

/**
 * Pure classifier for standalone concert headliner suggestions.
 * Shared by Fill Headliners (Manage > Tools), EditionFactsForm 1-tap suggestion, and Stage 2 LineupReview.
 */
export function suggestEditionHeadliners(
  edition: Pick<
    EditionHeader,
    'name' | 'seriesKind' | 'format' | 'seriesBrandId' | 'seriesBrand' | 'seriesArtistKeys' | 'artistKeys' | 'startDate' | 'endDate'
  >,
  performances: ReadonlyArray<Pick<EditionPerformance, 'artistKey' | 'name' | 'billing' | 'status'>>,
  artistsByKey?: ReadonlyMap<string, string>,
): HeadlinerSuggestion | null {
  if (edition.artistKeys?.length) return null;
  if (!isEligibleForEditionArtistKeys(edition)) return null;
  const rawTitle = (edition.name ?? '').trim();
  if (!normalizeName(rawTitle) || NON_HEADLINER_TITLE_RE.test(rawTitle)) return null;

  const live = performances.filter((p) => p.status !== 'cancelled');

  // 1. Explicit headliners already on the bill (1-2 headliners -> clean structural link).
  const explicitHeads = live.filter((p) => p.billing === 'headliner');
  if (explicitHeads.length >= 1 && explicitHeads.length <= 2) {
    const seen = new Set<string>();
    const keys: string[] = [];
    const names: string[] = [];
    for (const p of explicitHeads) {
      const k = normalizeName(p.artistKey);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      keys.push(k);
      names.push(p.name);
    }
    if (keys.length > 0) {
      return {
        tier: 'clean',
        artistKeys: keys,
        artistNames: names,
        reason: explicitHeads.length === 1 ? 'Explicit headliner on the lineup' : 'Explicit co-headliners on the lineup',
      };
    }
  }
  if (explicitHeads.length > 2) return null;

  // 2. Support-only bill: all other live acts are marked support and exactly 1 live act is unmarked.
  if (live.length >= 2 && live.some((p) => p.billing === 'support')) {
    const unmarked = live.filter((p) => !p.billing);
    if (unmarked.length === 1) {
      const cand = unmarked[0];
      const key = normalizeName(cand.artistKey);
      if (!key) return null;
      if (matchTitle(rawTitle, cand.name)) {
        return {
          tier: 'clean',
          artistKeys: [key],
          artistNames: [cand.name],
          reason: `Sole unmarked act matching event title (${live.length - 1} support)`,
        };
      }
      return {
        tier: 'confirm',
        artistKeys: [key],
        artistNames: [cand.name],
        reason: 'Sole unmarked act on support-only bill (does not match title — confirm)',
      };
    }
  }

  // 3. Unmarked live acts matching edition.name (exact first, then whole-word).
  const eligibleActs = live.filter((p) => !p.billing);
  const exactHits = eligibleActs.filter((p) => matchTitle(rawTitle, p.name) === 'exact');
  if (exactHits.length === 1) {
    const hit = exactHits[0];
    const key = normalizeName(hit.artistKey);
    if (key) {
      return {
        tier: 'clean',
        artistKeys: [key],
        artistNames: [hit.name],
        reason: 'Event title matches act on lineup',
      };
    }
  }

  const wordHits = eligibleActs.filter((p) => matchTitle(rawTitle, p.name) !== null);
  const dedupedWordHits: Array<{ key: string; name: string }> = [];
  const seenWordKeys = new Set<string>();
  for (const h of wordHits) {
    const k = normalizeName(h.artistKey);
    if (!k || seenWordKeys.has(k)) continue;
    seenWordKeys.add(k);
    dedupedWordHits.push({ key: k, name: h.name });
  }
  if (dedupedWordHits.length === 1) {
    return {
      tier: 'clean',
      artistKeys: [dedupedWordHits[0].key],
      artistNames: [dedupedWordHits[0].name],
      reason: 'Event title names act on lineup',
    };
  }
  if (dedupedWordHits.length >= 2 && dedupedWordHits.length <= 3) {
    return {
      tier: 'confirm',
      artistKeys: dedupedWordHits.map((h) => h.key),
      artistNames: dedupedWordHits.map((h) => h.name),
      reason: 'Multiple acts match event title — confirm co-headline',
    };
  }

  // 4. Stage-1-only edition (0 live performances): exact match against known canonical artists.
  if (live.length === 0 && artistsByKey) {
    const titleKey = normalizeName(rawTitle);
    const artistName = titleKey ? artistsByKey.get(titleKey) : undefined;
    if (titleKey && artistName) {
      return {
        tier: 'clean',
        artistKeys: [titleKey],
        artistNames: [artistName],
        reason: 'Event title matches canonical artist',
      };
    }
  }

  return null;
}

const budgetLeft = () => {
  const b = currentBudget();
  return b ? b.limit - b.reserve - (b.hold ?? 0) - b.used : Number.POSITIVE_INFINITY;
};

export async function previewHeadlinerFill(store: LineupStore): Promise<HeadlinerFillPreview> {
  const headers = await store.listEditionHeaders({ limit: 5000 });
  const candidates = headers.filter((h) => !h.artistKeys?.length && isEligibleForEditionArtistKeys(h));

  // One batched lineup-facts RPC filters out multi-act festivals (> CONCERT_MAX_ACTS or clashfinder)
  // BEFORE loading any performances, keeping preview CPU and egress tiny.
  const facts =
    candidates.length > 0 && store.editionLineupFacts
      ? await store.editionLineupFacts(candidates.map((h) => h.id))
      : {};
  const concertCandidates = candidates.filter((h) => {
    const f = facts[h.id];
    if (!f) return true;
    return !f.clashfinder && f.acts <= CONCERT_MAX_ACTS;
  });

  const withLineupIds = concertCandidates
    .filter((h) => (facts[h.id] ? facts[h.id].acts > 0 : h.hasLineup !== false))
    .map((h) => h.id);
  const fullById = new Map<string, EditionPerformance[]>();
  // Bound chunked getEditions reads to stay well under Workers Free 45-subrequest cap.
  for (let i = 0; i < withLineupIds.length; i += 100) {
    if (budgetLeft() < 6) break;
    const chunk = withLineupIds.slice(i, i + 100);
    const loaded = await store.getEditions(chunk);
    for (const ed of loaded) fullById.set(ed.id, ed.performances);
  }

  // For editions with 0 performances, do one targeted getArtists(keys) lookup by exact normalized title.
  const zeroActTitleKeys = [
    ...new Set(
      concertCandidates
        .filter((h) => (fullById.get(h.id)?.filter((p) => p.status !== 'cancelled').length ?? 0) === 0)
        .map((h) => normalizeName(h.name))
        .filter(Boolean),
    ),
  ];
  const artistsByKey = new Map<string, string>();
  if (zeroActTitleKeys.length > 0 && budgetLeft() >= 4) {
    const artists = await store.getArtists(zeroActTitleKeys);
    for (const a of artists) {
      const k = normalizeName(a.key);
      if (k) artistsByKey.set(k, a.name);
    }
  }

  const clean: HeadlinerFillItem[] = [];
  const confirm: HeadlinerFillItem[] = [];
  for (const h of concertCandidates) {
    const perfs = fullById.get(h.id) ?? [];
    const suggestion = suggestEditionHeadliners(h, perfs, artistsByKey);
    if (!suggestion) continue;
    const item: HeadlinerFillItem = {
      editionId: h.id,
      editionName: h.name,
      year: h.year,
      ...(h.startDate ? { startDate: h.startDate } : {}),
      ...(h.venue ? { venue: h.venue } : {}),
      tier: suggestion.tier,
      artistKeys: suggestion.artistKeys,
      artistNames: suggestion.artistNames,
      reason: suggestion.reason,
    };
    if (suggestion.tier === 'clean') clean.push(item);
    else confirm.push(item);
  }

  const byDateDesc = (a: HeadlinerFillItem, b: HeadlinerFillItem) =>
    (b.startDate ?? String(b.year)).localeCompare(a.startDate ?? String(a.year)) || a.editionName.localeCompare(b.editionName);
  clean.sort(byDateDesc);
  confirm.sort(byDateDesc);

  return { clean, confirm, scanned: candidates.length };
}

// Applies approved { editionId, artistKeys } items in budget-safe chunks using headerOnly: true.
// Returns remaining items when budget runs low so the UI loops until left === 0.
export async function applyHeadlinerFill(
  store: LineupStore,
  items: readonly HeadlinerFillApplyItem[],
  now = new Date().toISOString(),
): Promise<HeadlinerFillApplyResult> {
  const deduped: HeadlinerFillApplyItem[] = [];
  const seenIds = new Set<string>();
  for (const raw of items) {
    const id = typeof raw.editionId === 'string' ? raw.editionId.trim() : '';
    const keys = Array.isArray(raw.artistKeys)
      ? [...new Set(raw.artistKeys.map((k) => normalizeName(String(k))).filter(Boolean))]
      : [];
    if (!id || !keys.length || seenIds.has(id)) continue;
    seenIds.add(id);
    deduped.push({ editionId: id, artistKeys: keys });
  }
  if (!deduped.length) return { applied: 0, skipped: 0, left: 0, remaining: [] };

  const headers = await store.getEditionHeaders(deduped.map((i) => i.editionId));
  const byId = new Map(headers.map((h) => [h.id, h]));

  let applied = 0;
  let skipped = 0;
  const remaining: HeadlinerFillApplyItem[] = [];

  for (let i = 0; i < deduped.length; i++) {
    const item = deduped[i];
    if (budgetLeft() < 4) {
      remaining.push(...deduped.slice(i));
      break;
    }
    const header = byId.get(item.editionId);
    if (!header || !isEligibleForEditionArtistKeys(header)) {
      skipped += 1;
      continue;
    }
    const existingKeys = header.artistKeys ?? [];
    if (existingKeys.length === item.artistKeys.length && existingKeys.every((k, idx) => k === item.artistKeys[idx])) {
      skipped += 1;
      continue;
    }
    const res = await writeEdition(store, {
      edition: {
        ...header,
        performances: [],
        artistKeys: item.artistKeys,
        updatedAt: now,
      },
      before: header,
      headerOnly: true,
      actor: 'owner:headliner-fill',
      reason: 'Fill headliners from Manage > Tools',
    });
    if (res.changed) applied += 1;
    else skipped += 1;
  }

  return { applied, skipped, left: remaining.length, remaining };
}

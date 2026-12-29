import { createHash } from 'node:crypto';
import type { LineupStore } from '../lineup/store/types';
import type { SourceType } from '../lineup/types';
import { currentBudget, runReserved } from '../lineup/budget';
import { normalizeName } from '../lineup/text';
import { needsEntityRelink, putEventUnlinked } from '../entities/linkingStore';
import type { DetailCandidate, LoggedEvent } from './types';

// Minimum total subrequests needed for a full entity-linking save:
// 4 entity-table reads + up to 3 entity writes + 3 putEvents calls + headroom.
const RELINK_SAVE_MIN_BUDGET = 11;

export interface BackgroundCommitResult {
  outcome: 'written' | 'aborted_deleted' | 'aborted_stale';
  event: LoggedEvent | null;
  unlinked: boolean;
}

/**
 * Centralized background commit primitive for all Stage 1 queue consumers
 * (runQueuedResearch, backfillResearch, runReaderPage, runDeepSearch).
 *
 * Guarantees:
 * 1. Re-reads the latest event inside runReserved() right before committing.
 * 2. Aborts cleanly if deleted or if stillWanted(latest) is no longer true.
 * 3. Builds the next state from `latest`, preserving concurrent personal edits.
 * 4. Routes non-relink writes (or low-budget fallback) through putEventUnlinked
 *    inside runReserved(), skipping the 4-table entity scan.
 */
export async function commitBackgroundEventUpdate(
  store: Pick<LineupStore, 'getEvent' | 'putEvent'>,
  eventId: string,
  opts: {
    stillWanted: (latest: LoggedEvent) => boolean;
    buildNext: (latest: LoggedEvent) => LoggedEvent;
  },
): Promise<BackgroundCommitResult> {
  const latest = await runReserved(() => store.getEvent(eventId));
  if (!latest) return { outcome: 'aborted_deleted', event: null, unlinked: false };
  if (!opts.stillWanted(latest)) return { outcome: 'aborted_stale', event: null, unlinked: false };

  const next = opts.buildNext(latest);
  const relink = needsEntityRelink(latest, next);
  const b = currentBudget();
  const remaining = b ? b.limit - b.used : Number.POSITIVE_INFINITY;

  if (relink && remaining >= RELINK_SAVE_MIN_BUDGET) {
    await store.putEvent(next);
    return { outcome: 'written', event: next, unlinked: false };
  }

  await runReserved(() => putEventUnlinked(store, next));
  return { outcome: 'written', event: next, unlinked: true };
}

const STRUCTURED_API_SOURCES = new Set<SourceType>(['ticketmaster', 'setlistfm', 'clashfinder']);
const TRACKING_PARAM_RE = /^(?:utm_.*|fbclid|gclid|ref|mc_.*)$/i;

/**
 * Normalizes a candidate source URL for deterministic ID hashing:
 * - lowercases host and strips leading `www.` / `m.` prefixes
 * - drops `#fragment`
 * - strips only tracking query parameters (preserving event-identifying params like `?id=` or `?g=`)
 * - removes trailing slash on non-root paths
 */
export function canonicalizeCandidateUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase().replace(/^(?:www|m)\./, '');
    const pathname = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
    const kept: Array<[string, string]> = [];
    for (const [k, v] of u.searchParams.entries()) {
      if (TRACKING_PARAM_RE.test(k)) continue;
      kept.push([k, v]);
    }
    kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    const qs = kept.length ? `?${new URLSearchParams(kept).toString()}` : '';
    return `${host}${pathname}${qs}`;
  } catch {
    return trimmed.toLowerCase().replace(/#.*$/, '');
  }
}

export interface CandidateIdInput {
  editionId?: string;
  startDate?: string;
  venue?: string;
  name?: string;
  sources?: Array<{ sourceType: SourceType; sourceUrl?: string }>;
}

/**
 * Stable deterministic candidate ID (`cand:<16-hex>`).
 * Selects `primaryKey` by source priority (editionId > structured API URL > first URL >
 * venue/name fallback) so adding venue/city or merging a second URL does not mutate the ID.
 */
export function candidateId(input: CandidateIdInput): string {
  if (input.editionId?.trim()) {
    const hash = createHash('sha256').update(`edition:${input.editionId.trim()}`).digest('hex').slice(0, 16);
    return `cand:${hash}`;
  }
  const sources = input.sources ?? [];
  const structuredUrl = sources.find((s) => STRUCTURED_API_SOURCES.has(s.sourceType) && s.sourceUrl?.trim())?.sourceUrl;
  const anyUrl = structuredUrl ?? sources.find((s) => s.sourceUrl?.trim())?.sourceUrl;
  const primaryKey = anyUrl
    ? canonicalizeCandidateUrl(anyUrl)
    : normalizeName(input.venue ?? '') || normalizeName(input.name ?? '');
  const hash = createHash('sha256')
    .update(JSON.stringify([input.startDate ?? '', primaryKey]))
    .digest('hex')
    .slice(0, 16);
  return `cand:${hash}`;
}

/**
 * Deduplicates accidental ID collisions within a candidate list using deterministic `-2`, `-3` suffixes.
 */
export function dedupeCandidateIds(candidates: DetailCandidate[]): DetailCandidate[] {
  const seen = new Set<string>();
  return candidates.map((c) => {
    let id = c.id;
    if (seen.has(id)) {
      let n = 2;
      while (seen.has(`${c.id}-${n}`)) n += 1;
      id = `${c.id}-${n}`;
    }
    seen.add(id);
    return id === c.id ? c : { ...c, id };
  });
}

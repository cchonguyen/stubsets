// Counts for the Manage "Needs you" tab. Uses the lightweight count endpoint so opening Manage
// never downloads full canonical_artists, portraits, or entity tables just to read .length.
import { canonicalApi } from './lineupApi';

export interface NeedsYouCounts {
  inbox: number;
  lookups: number;
  sameArtist: number;
  health: number;
  total: number;
}

const ZERO: NeedsYouCounts = { inbox: 0, lookups: 0, sameArtist: 0, health: 0, total: 0 };
const length = (list: unknown[] | null | undefined): number => (Array.isArray(list) ? list.length : 0);

// Missing input counts as 0. Only lookups waiting for a look (status needs_review) count.
export function countNeedsYou(input: {
  inbox?: unknown[] | null;
  lookups?: Array<{ status?: string }> | null;
  sameArtist?: unknown[] | null;
  health?: { venuePlaces?: unknown[]; duplicates?: unknown[] } | null;
}): NeedsYouCounts {
  const inbox = length(input.inbox);
  const lookups = Array.isArray(input.lookups) ? input.lookups.filter((j) => j?.status === 'needs_review').length : 0;
  const sameArtist = length(input.sameArtist);
  const health = length(input.health?.venuePlaces) + length(input.health?.duplicates);
  return { inbox, lookups, sameArtist, health, total: inbox + lookups + sameArtist + health };
}

export async function loadNeedsYou(): Promise<NeedsYouCounts> {
  try {
    return await canonicalApi.needsYou();
  } catch {
    return ZERO;
  }
}

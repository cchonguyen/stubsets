import type { ResolutionOrigin } from '../server/events/activityLog';
import type { DetailCandidate } from '../server/events/types';

export type CandidateTier =
  | 'canon'
  | 'structured_api'
  | 'schema_ld'
  | 'ai_page'
  | 'snippet'
  | 'pasted';

export interface CandidateProvenance {
  tier: CandidateTier;
  label: string;
  resolutionOrigin: ResolutionOrigin;
}

const STRUCTURED_LABELS: Record<string, string> = {
  ticketmaster: 'From Ticketmaster',
  setlistfm: 'From Setlist.fm',
  clashfinder: 'From Clashfinder',
};

/**
 * Pure zero-Node-import provenance derivation shared by server and browser.
 * Single source of truth for CandidateTier, UI badge label, and ResolutionOrigin.
 *
 * Closing the schema_ld loophole: a candidate qualifies for `schema_ld` tier ONLY when
 * `startDate` itself is backed by a source with `readBy === 'schema_ld'` (never when
 * `startDate` came from an unverified Brave snippet and `addPlaces` only added `venue`).
 */
export function candidateProvenance(c: DetailCandidate): CandidateProvenance {
  if (c.origin === 'catalog_tier0' || Boolean(c.editionId)) {
    return { tier: 'canon', label: 'From catalog', resolutionOrigin: 'catalog_tier0' };
  }
  if (c.origin === 'pasted') {
    return { tier: 'pasted', label: 'From pasted text', resolutionOrigin: 'pasted' };
  }
  if (c.origin === 'snippet') {
    return { tier: 'snippet', label: 'From search preview', resolutionOrigin: 'snippet' };
  }
  const structured = c.sources.find((s) => s.sourceType in STRUCTURED_LABELS);
  if (structured) {
    return {
      tier: 'structured_api',
      label: STRUCTURED_LABELS[structured.sourceType],
      resolutionOrigin: c.chooseOnly ? 'fallback' : 'structured',
    };
  }
  if (c.sources.some((s) => s.readBy === 'gemini')) {
    return { tier: 'ai_page', label: 'From web page', resolutionOrigin: 'deep_page' };
  }
  const hasSchemaLdStartDate = c.sources.some(
    (s) => s.readBy === 'schema_ld' && s.fields.includes('startDate'),
  );
  if (hasSchemaLdStartDate) {
    return {
      tier: 'schema_ld',
      label: 'From web page',
      resolutionOrigin: c.chooseOnly ? 'fallback' : 'structured',
    };
  }
  return {
    tier: 'snippet',
    label: 'From web',
    resolutionOrigin: c.chooseOnly ? 'fallback' : 'structured',
  };
}

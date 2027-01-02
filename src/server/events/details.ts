// Backward-compatible barrel for the Stage-1 event details pipeline.
// Re-export diagnostics, finders, candidates, and catalog before runner so
// detailsGemini.ts (imported by runner.ts) sees initialized bindings.
export { resetClashfinderListMemo } from '../lineup/adapters/clashfinder';

export {
  type ResolutionOrigin,
  type LookupMissReason,
  type DetailsLookupDiagnostics,
  createEmptyDeepStats,
  classifyMissReason,
  type DetailsPasteDiagnostics,
  type DetailQueryStats,
  getQueryStats,
  type DetailQuery,
  type DetailFinder,
  type DetailReader,
} from './details/diagnostics';

export {
  searchWindow,
  ticketmasterFinder,
  setlistfmFinder,
  clashfinderFinder,
  webQuery,
  braveResults,
  braveFinder,
  defaultFinders,
} from './details/finders';

export {
  mergeCandidates,
  venueMatches,
  cityMatchesHint,
  rankCandidates,
  groupWeekendCandidates,
  type AddPlacesStats,
  addPlaces,
  inYourMetro,
  crowdedMetro,
  autoPick,
  type CandidateQuery,
  candidateScore,
  nearMatches,
  applyCandidate,
  leavesGap,
} from './details/candidates';

export {
  type ResearchCatalog,
  researchCatalogFor,
} from './details/catalog';

export {
  researchEvent,
  runQueuedResearch,
} from './details/runner';

export {
  dismissNearMatches,
  pickCandidate,
  type EditionFactsDetailsInput,
  type ResearchEditionOptions,
  type EditionDetailsResult,
  researchEditionFacts,
} from './details/editionAndPick';

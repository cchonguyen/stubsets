// Backward-compatible barrel for the browser API client.
export {
  setPeopleHooks,
  clearApiCache,
  setApiCacheUserScope,
  syncManageCaches,
  type ArtistPortrait,
  type ArtistPortraitView,
  type MemberPortraitsResponse,
  type PortraitHealthCounts,
  type PortraitSource,
  type PortraitStatus,
  type EditionSuggestion,
  type EditionWeekend,
  type CanonicalEditionSummary,
  type SeriesKind,
  type SeriesRecord,
  type SeriesSummary,
  type MergeSummary,
  type LookupJob,
  type Edition,
  type ConfirmRequest,
  type LoggedEvent,
  type LineupSummary,
  type DetailCandidate,
  type EventDetails,
  type EventField,
  type EventPatch,
  type EmailImport,
  type ArtistSuggestion,
  type LineupFacts,
  type PlaceGuess,
} from './api/http';

export * from './api/eventsApi';
export * from './api/canonicalApi';
export * from './api/genresApi';
export * from './api/lineupJobsApi';
export * from './api/accountAndMediaApi';

import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  ActivityPageQuery,
  ActivityPageResult,
  AiCallRow,
  CanonicalEditionPageOptions,
  CanonicalEditionStatusFilter,
  CanonicalHistoryPageOptions,
  EditionConflictInfo,
  GenreChangeQuery,
  GenreVocabChangeQuery,
  GenreVocabWriteMeta,
  GenreVocabWriteRow,
  GenreWriteMeta,
  GenreWriteRow,
  IngestTraceRow,
  LineupStore,
  MemberEventsBundle,
  SuggestEditionOptions,
  UserScope,
} from './types';
import { EditionOccurrenceConflictError } from './types';
import type {
  ArtistIdentity,
  ArtistPortrait,
  CanonicalVenue,
  Correction,
  Edition,
  EditionChange,
  EditionHeader,
  EditionInference,
  ExtractionExample,
  InferenceStatus,
  LookupJob,
  NewEditionInference,
  PerformerClaim,
  QuotaUsage,
  ReviewQueueKind,
  SeriesRecord,
  SourceDocument,
  SourceStat,
} from '../types';
import type { LoggedEvent } from '../../events/types';
import type { EmailImport } from '../../events/email/types';
import type { ArtistGenres } from '../../events/genres';
import type { ArtistOrbit, ArtistOrbitMeta } from '../../events/artistOrbits';
import type { ArtistCleanupRow } from '../../entities/artistCleanupCsv';
import type { SqlCanonicalEntry } from '../../entities/canonicalManage';
import type { ArtistEditionRow, Entity, EntityAlias, EntityKind, EntityLink, HistoryEntry } from '../../entities/types';
import type { ShareLink } from '../../share/types';
import type { CachedResponse } from '../responseCache';
import type { TourCommitBatch } from '../../tours/types';
import type { TourStopQuery } from '../../tours/match';
import {
  createSharedCache,
  mergeMigrationHint,
  SupabaseStoreContext,
  toEdition,
  type SupabaseSharedCache,
} from './supabase/shared';
import { SupabaseSeriesRepo } from './supabase/series';
import { SupabaseVenuesRepo } from './supabase/venues';
import { SupabaseArtistsRepo } from './supabase/artists';
import { SupabaseEditionsRepo } from './supabase/editions';
import { seenToSetRows, SupabaseEventsRepo, type LoggedEventSetRow } from './supabase/events';
import { SupabaseGenresRepo } from './supabase/genres';
import { SupabaseEntitiesRepo } from './supabase/entities';
import { SupabaseJobsRepo } from './supabase/jobs';
import { SupabaseToursAndTelemetryRepo } from './supabase/toursAndTelemetry';

// Postgres-backed store. Tables are defined in
// supabase/migrations/0002_source_first_lineups.sql, 0003_event_log.sql and
// 0004_email_imports.sql (optional: only email import needs it).
export { EditionOccurrenceConflictError, type EditionConflictInfo, mergeMigrationHint, seenToSetRows, type LoggedEventSetRow };

export class SupabaseLineupStore implements LineupStore {
  readonly kind = 'supabase' as const;
  private readonly ctx: SupabaseStoreContext;
  private readonly seriesRepo: SupabaseSeriesRepo;
  private readonly venuesRepo: SupabaseVenuesRepo;
  private readonly artistsRepo: SupabaseArtistsRepo;
  private readonly editionsRepo: SupabaseEditionsRepo;
  private readonly eventsRepo: SupabaseEventsRepo;
  private readonly genresRepo: SupabaseGenresRepo;
  private readonly entitiesRepo: SupabaseEntitiesRepo;
  private readonly jobsRepo: SupabaseJobsRepo;
  private readonly opsRepo: SupabaseToursAndTelemetryRepo;

  // Without a scope this is the single-owner store, or the system store the
  // queue, cron and share page use (service key). With one, every read of a
  // personal table (lookup_jobs, logged_events, email_imports, share_links,
  // user_settings) is filtered to scope.userId and every write carries it.
  // scope.db, when set, is a client holding the member's 60-second token, so
  // row level security is a second lock on those tables; shared tables still
  // go through the service client.
  constructor(
    private readonly db: SupabaseClient,
    private readonly scope?: UserScope,
    private readonly sharedCache: SupabaseSharedCache = createSharedCache(),
  ) {
    this.ctx = new SupabaseStoreContext(db, scope, sharedCache);
    this.seriesRepo = new SupabaseSeriesRepo(this.ctx);
    this.venuesRepo = new SupabaseVenuesRepo(this.ctx);
    this.entitiesRepo = new SupabaseEntitiesRepo(this.ctx);
    this.artistsRepo = new SupabaseArtistsRepo(this.ctx, {
      listEditionArtistRefs: (opts) => this.editionsRepo.listEditionArtistRefs(opts),
      getEntityHistory: (id) => this.entitiesRepo.getEntityHistory(id),
    });
    this.editionsRepo = new SupabaseEditionsRepo(this.ctx, {
      getSeries: (slug) => this.seriesRepo.getSeries(slug),
      upsertSeries: (s) => this.seriesRepo.upsertSeries(s),
      listSeries: (opts) => this.seriesRepo.listSeries(opts),
      ensureArtists: (list) => this.artistsRepo.ensureArtists(list),
    });
    this.eventsRepo = new SupabaseEventsRepo(this.ctx);
    this.genresRepo = new SupabaseGenresRepo(this.ctx);
    this.jobsRepo = new SupabaseJobsRepo(this.ctx);
    this.opsRepo = new SupabaseToursAndTelemetryRepo(this.ctx);
  }

  ownerUserId(): Promise<string | null> { return this.ctx.ownerUserId(); }
  forUser(scope: UserScope): LineupStore { return new SupabaseLineupStore(this.db, scope, this.sharedCache); }

  // Helpers retained for unit tests that exercise row mapping directly.
  private toEdition(row: any, perfs: any[]): Edition { return toEdition(row, perfs); }
  private eventToRow(event: LoggedEvent) { return this.eventsRepo.eventToRow(event); }
  private rowToEvent(r: any): LoggedEvent { return this.eventsRepo.rowToEvent(r); }

  // Jobs, documents, claims, quota, learning, cache & review queue --------
  createJob(job: LookupJob) { return this.jobsRepo.createJob(job); }
  getJob(id: string) { return this.jobsRepo.getJob(id); }
  updateJob(job: LookupJob) { return this.jobsRepo.updateJob(job); }
  closeStaleReviewJobs(editionId: string, editionKey: string, nowIso: string) { return this.jobsRepo.closeStaleReviewJobs(editionId, editionKey, nowIso); }
  listJobs(limit: number) { return this.jobsRepo.listJobs(limit); }
  findJobs(q: { kind: LookupJob['kind']; statuses?: LookupJob['status'][]; limit: number }) { return this.jobsRepo.findJobs(q); }
  listCanonicalJobs(limit: number) { return this.jobsRepo.listCanonicalJobs(limit); }
  getJobs(ids: string[]) { return this.jobsRepo.getJobs(ids); }
  getJobSummaries(ids: string[]) { return this.jobsRepo.getJobSummaries(ids); }
  dueJobs(now: Date, limit: number) { return this.jobsRepo.dueJobs(now, limit); }
  countNeedsReviewCanonicalJobs() { return this.jobsRepo.countNeedsReviewCanonicalJobs(); }
  findDocumentByHash(url: string, contentHash: string) { return this.jobsRepo.findDocumentByHash(url, contentHash); }
  getPendingR2Documents(limit: number) { return this.jobsRepo.getPendingR2Documents(limit); }
  markDocumentOffloaded(id: string, r2Key: string, byteSize: number) { return this.jobsRepo.markDocumentOffloaded(id, r2Key, byteSize); }
  putDocument(doc: SourceDocument) { return this.jobsRepo.putDocument(doc); }
  getDocument(id: string) { return this.jobsRepo.getDocument(id); }
  addPerformerClaims(claims: PerformerClaim[]) { return this.jobsRepo.addPerformerClaims(claims); }
  listPerformerClaims(jobId: string) { return this.jobsRepo.listPerformerClaims(jobId); }
  findExtractedClaims(q: { editionKey: string; documentId: string; extractor: string; extractorVersion: string; excludeJobId: string }) { return this.jobsRepo.findExtractedClaims(q); }
  getQuota(key: string) { return this.jobsRepo.getQuota(key); }
  setQuota(u: QuotaUsage) { return this.jobsRepo.setQuota(u); }
  getBlocklist(domains: string[]) { return this.jobsRepo.getBlocklist(domains); }
  bumpBlocklist(entries: Array<{ domain: string; normalized: string }>) { return this.jobsRepo.bumpBlocklist(entries); }
  getSourceStats() { return this.jobsRepo.getSourceStats(); }
  bumpSourceStats(deltas: SourceStat[]) { return this.jobsRepo.bumpSourceStats(deltas); }
  addCorrections(list: Correction[]) { return this.jobsRepo.addCorrections(list); }
  getExamples(domain: string) { return this.jobsRepo.getExamples(domain); }
  addExample(e: ExtractionExample) { return this.jobsRepo.addExample(e); }
  getCachedResponse(key: string, now: Date) { return this.jobsRepo.getCachedResponse(key, now); }
  putCachedResponse(e: CachedResponse) { return this.jobsRepo.putCachedResponse(e); }
  purgeCachedResponses(olderThan: string) { return this.jobsRepo.purgeCachedResponses(olderThan); }
  countOpenReviewItems() { return this.jobsRepo.countOpenReviewItems(); }
  addReviewItem(i: { kind: ReviewQueueKind; editionId?: string; eventId?: string; payload: Record<string, unknown> }) { return this.jobsRepo.addReviewItem(i); }
  enqueueReview(i: { kind: ReviewQueueKind; editionId?: string; eventId?: string; payload: Record<string, unknown> }) { return this.jobsRepo.enqueueReview(i); }
  listReviewItems(q: { status?: string; kind?: ReviewQueueKind } = {}) { return this.jobsRepo.listReviewItems(q); }
  getReviewItem(id: string) { return this.jobsRepo.getReviewItem(id); }
  resolveReviewItem(id: string, resolvedBy: string, status: string) { return this.jobsRepo.resolveReviewItem(id, resolvedBy, status); }

  // Series ----------------------------------------------------------------
  getSeries(slug: string) { return this.seriesRepo.getSeries(slug); }
  upsertSeries(s: SeriesRecord) { return this.seriesRepo.upsertSeries(s); }
  listSeries(opts: { query?: string; brand?: string; limit?: number } = {}) { return this.seriesRepo.listSeries(opts); }
  listSeriesByArtistKey(artistKey: string) { return this.seriesRepo.listSeriesByArtistKey(artistKey); }
  replaceTaxonomyArtistKey(fromKey: string, toKey: string) { return this.seriesRepo.replaceTaxonomyArtistKey(fromKey, toKey); }
  restoreTaxonomyArtistKeys(snapshot: import('./types').TaxonomyArtistKeySnapshot) { return this.seriesRepo.restoreTaxonomyArtistKeys(snapshot); }
  listFestivalSeries() { return this.seriesRepo.listFestivalSeries(); }
  mergeSeries(keepSlug: string, dropSlug: string) { return this.seriesRepo.mergeSeries(keepSlug, dropSlug); }
  findSeriesByAliases(phrases: string[]) { return this.seriesRepo.findSeriesByAliases(phrases); }
  findSeriesByNameOrAlias(phrases: string[]) { return this.seriesRepo.findSeriesByNameOrAlias(phrases); }
  listTourStopSiblings(seriesSlugs: string[]) { return this.seriesRepo.listTourStopSiblings(seriesSlugs); }
  listSeriesArtists(seriesSlug: string) { return this.seriesRepo.listSeriesArtists(seriesSlug); }
  seriesInUse(slug: string) { return this.seriesRepo.seriesInUse(slug); }
  deleteSeries(slug: string) { return this.seriesRepo.deleteSeries(slug); }

  // Editions, performances, changes & inferences --------------------------
  getEditions(ids: string[]) { return this.editionsRepo.getEditions(ids); }
  getEditionHeaders(ids: string[]) { return this.editionsRepo.getEditionHeaders(ids); }
  getEditionByKey(key: string) { return this.editionsRepo.getEditionByKey(key); }
  getEdition(id: string) { return this.editionsRepo.getEdition(id); }
  getEditionHeader(id: string) { return this.editionsRepo.getEditionHeader(id); }
  findEditionByOccurrence(startDate: string, venueId: string, subjectKey: string) { return this.editionsRepo.findEditionByOccurrence(startDate, venueId, subjectKey); }
  updateEditionHeader(e: EditionHeader) { return this.editionsRepo.updateEditionHeader(e); }
  upsertEdition(e: Edition) { return this.editionsRepo.upsertEdition(e); }
  editionLineupFacts(ids: string[]) { return this.editionsRepo.editionLineupFacts(ids); }
  listEditions(limit: number) { return this.editionsRepo.listEditions(limit); }
  listEditionHeaders(opts?: number | { limit?: number; startDate?: string; seriesSlug?: string; year?: number; status?: CanonicalEditionStatusFilter }) { return this.editionsRepo.listEditionHeaders(opts); }
  listActSets() { return this.editionsRepo.listActSets(); }
  listEditionArtistRefs(opts: { editionIds?: string[]; artistKey?: string; verifiedOnly?: boolean } = {}) { return this.editionsRepo.listEditionArtistRefs(opts); }
  listLoggedEditionWeekends() { return this.editionsRepo.listLoggedEditionWeekends(); }
  listPerformanceBills() { return this.editionsRepo.listPerformanceBills(); }
  suggestEditions(query: string, opts: SuggestEditionOptions) { return this.editionsRepo.suggestEditions(query, opts); }
  listCanonicalEditionsPage(options: CanonicalEditionPageOptions) { return this.editionsRepo.listCanonicalEditionsPage(options); }
  stampUnsetWeekend(editionId: string, weekend: number) { return this.editionsRepo.stampUnsetWeekend(editionId, weekend); }
  listEditionsByVenueIds(venueIds: string[]) { return this.editionsRepo.listEditionsByVenueIds(venueIds); }
  listEditionsByPlace(place: { city: string; region?: string; country?: string }) { return this.editionsRepo.listEditionsByPlace(place); }
  listEditionsByArtistKey(artistKey: string) { return this.editionsRepo.listEditionsByArtistKey(artistKey); }
  listEditionsBySeriesSlugs(slugs: string[]) { return this.editionsRepo.listEditionsBySeriesSlugs(slugs); }
  findEditionByExternalId(source: string, externalId: string) { return this.editionsRepo.findEditionByExternalId(source, externalId); }
  addEditionExternalId(editionId: string, source: string, externalId: string) { return this.editionsRepo.addEditionExternalId(editionId, source, externalId); }
  recordEditionChange(c: { editionId: string; actor: string; reason?: string; before?: Record<string, unknown>; after?: Record<string, unknown> }): Promise<EditionChange> { return this.editionsRepo.recordEditionChange(c); }
  listEditionChanges(editionId: string) { return this.editionsRepo.listEditionChanges(editionId); }
  markChangeUndone(changeId: string) { return this.editionsRepo.markChangeUndone(changeId); }
  addEditionInference(i: NewEditionInference): Promise<EditionInference> { return this.editionsRepo.addEditionInference(i); }
  listEditionInferences(editionId: string) { return this.editionsRepo.listEditionInferences(editionId); }
  listInferenceChildren(id: string) { return this.editionsRepo.listInferenceChildren(id); }
  resolveEditionInference(id: string, r: { status: Exclude<InferenceStatus, 'active'>; by: string; reason: string }) { return this.editionsRepo.resolveEditionInference(id, r); }
  getEditionInference(id: string) { return this.editionsRepo.getEditionInference(id); }
  reactivateEditionInference(id: string, r: { by: string; reason: string }) { return this.editionsRepo.reactivateEditionInference(id, r); }
  listActiveInferences() { return this.editionsRepo.listActiveInferences(); }
  addInferenceVote(inferenceId: string, memberId: string) { return this.editionsRepo.addInferenceVote(inferenceId, memberId); }
  listInferenceVotesFor(inferenceIds: string[]) { return this.editionsRepo.listInferenceVotesFor(inferenceIds); }
  listInferenceVotes(inferenceId: string) { return this.editionsRepo.listInferenceVotes(inferenceId); }
  editionInUse(id: string) { return this.editionsRepo.editionInUse(id); }
  deleteEdition(id: string) { return this.editionsRepo.deleteEdition(id); }
  mergeEditions(keepId: string, dropId: string, actor: string, reason?: string) { return this.editionsRepo.mergeEditions(keepId, dropId, actor, reason); }

  // Venues ----------------------------------------------------------------
  upsertVenue(v: { name: string; city?: string; region?: string; country?: string }) { return this.venuesRepo.upsertVenue(v); }
  listVenuesByAlias(aliasNormalized: string) { return this.venuesRepo.listVenuesByAlias(aliasNormalized); }
  venueIdsInUse(ids: string[]) { return this.venuesRepo.venueIdsInUse(ids); }
  listVenuesByAliases(aliasesNormalized: string[]) { return this.venuesRepo.listVenuesByAliases(aliasesNormalized); }
  listCanonicalVenues() { return this.venuesRepo.listCanonicalVenues(); }
  listCanonicalVenueNames() { return this.venuesRepo.listCanonicalVenueNames(); }
  getVenueFormatMap(ids: string[]) { return this.venuesRepo.getVenueFormatMap(ids); }
  updateVenueFormat(venueId: string, patch: { defaultFormat?: string | null; setting?: CanonicalVenue['setting'] | null; region?: string | null }) { return this.venuesRepo.updateVenueFormat(venueId, patch); }
  listCatalogPlacesAndVenues() { return this.venuesRepo.listCatalogPlacesAndVenues(); }
  listCatalogPlaceSummaries() { return this.venuesRepo.listCatalogPlaceSummaries(); }
  listCatalogVenueSummaries() { return this.venuesRepo.listCatalogVenueSummaries(); }
  findVenueByAlias(aliasNormalized: string) { return this.venuesRepo.findVenueByAlias(aliasNormalized); }
  findVenuesByAliases(aliasesNormalized: string[]) { return this.venuesRepo.findVenuesByAliases(aliasesNormalized); }
  addVenueAlias(venueId: string, aliasNormalized: string, source?: string, externalId?: string) { return this.venuesRepo.addVenueAlias(venueId, aliasNormalized, source, externalId); }
  listAllVenueAliases() { return this.venuesRepo.listAllVenueAliases(); }
  repointVenueAliases(fromVenueIds: string[], toVenueId: string) { return this.venuesRepo.repointVenueAliases(fromVenueIds, toVenueId); }

  // Artists & portraits ---------------------------------------------------
  getAliases() { return this.artistsRepo.getAliases(); }
  putAliases(aliases: Record<string, string>) { return this.artistsRepo.putAliases(aliases); }
  deleteAlias(alias: string) { return this.artistsRepo.deleteAlias(alias); }
  verifiedArtistEditionCounts() { return this.artistsRepo.verifiedArtistEditionCounts(); }
  getArtist(key: string) { return this.artistsRepo.getArtist(key); }
  resolveArtistKey(normalized: string) { return this.artistsRepo.resolveArtistKey(normalized); }
  resolveArtistKeys(normalizedNames: string[]) { return this.artistsRepo.resolveArtistKeys(normalizedNames); }
  getArtists(keys: string[]) { return this.artistsRepo.getArtists(keys); }
  ensureArtists(list: ArtistIdentity[]) { return this.artistsRepo.ensureArtists(list); }
  upsertArtist(a: ArtistIdentity) { return this.artistsRepo.upsertArtist(a); }
  communityCounts() { return this.artistsRepo.communityCounts(); }
  listArtists() { return this.artistsRepo.listArtists(); }
  listArtistNames() { return this.artistsRepo.listArtistNames(); }
  listCanonicalArtistNames() { return this.artistsRepo.listCanonicalArtistNames(); }
  countArtistIdCollisions() { return this.artistsRepo.countArtistIdCollisions(); }
  listArtistIdCollisions() { return this.artistsRepo.listArtistIdCollisions(); }
  recordArtistIdCollision(artistKey: string, mbid: string) { return this.artistsRepo.recordArtistIdCollision(artistKey, mbid); }
  listArtistNotSame() { return this.artistsRepo.listArtistNotSame(); }
  addArtistNotSame(pairs: [string, string][]) { return this.artistsRepo.addArtistNotSame(pairs); }
  deleteArtists(keys: string[]) { return this.artistsRepo.deleteArtists(keys); }
  getArtistPortrait(artistKey: string) { return this.artistsRepo.getArtistPortrait(artistKey); }
  getArtistPortraits(artistKeys: string[]) { return this.artistsRepo.getArtistPortraits(artistKeys); }
  listArtistPortraits() { return this.artistsRepo.listArtistPortraits(); }
  upsertArtistPortrait(portrait: ArtistPortrait) { return this.artistsRepo.upsertArtistPortrait(portrait); }
  upsertArtistPortraits(portraits: ArtistPortrait[]) { return this.artistsRepo.upsertArtistPortraits(portraits); }
  deleteArtistPortrait(artistKey: string) { return this.artistsRepo.deleteArtistPortrait(artistKey); }
  listPortraitsNeedingLarge(limit: number) { return this.artistsRepo.listPortraitsNeedingLarge(limit); }
  listArtistsNeedingPortraits(limit: number, now: Date = new Date()) { return this.artistsRepo.listArtistsNeedingPortraits(limit, now); }
  portraitHealthCounts() { return this.artistsRepo.portraitHealthCounts(); }
  artistPerformances(keys: string[]) { return this.artistsRepo.artistPerformances(keys); }
  guestPerformances(keys: string[]) { return this.artistsRepo.guestPerformances(keys); }
  canonicalArtistFingerprint(entry: SqlCanonicalEntry) { return this.artistsRepo.canonicalArtistFingerprint(entry); }
  applyCanonicalArtistChange(entry: SqlCanonicalEntry, fingerprint: string) { return this.artistsRepo.applyCanonicalArtistChange(entry, fingerprint); }
  undoCanonicalArtistChange(historyId: string) { return this.artistsRepo.undoCanonicalArtistChange(historyId); }
  putArtistPerformances(rows: ArtistEditionRow[]) { return this.artistsRepo.putArtistPerformances(rows); }
  deleteArtistPerformances(rows: Array<{ editionId: string; artistKey: string }>) { return this.artistsRepo.deleteArtistPerformances(rows); }
  listUnresolvedArtists(limit: number) { return this.artistsRepo.listUnresolvedArtists(limit); }
  runArtistCleanup(rows: ArtistCleanupRow[], opts: { dryRun: boolean; actor: string; reason: string }) { return this.artistsRepo.runArtistCleanup(rows, opts); }

  // Personal events, activity, imports, settings & share links ------------
  putEvent(e: LoggedEvent) { return this.eventsRepo.putEvent(e); }
  putEvents(list: LoggedEvent[]) { return this.eventsRepo.putEvents(list); }
  getEvent(id: string) { return this.eventsRepo.getEvent(id); }
  listEvents() { return this.eventsRepo.listEvents(); }
  getMemberEventsBundle(): Promise<MemberEventsBundle | null> { return this.eventsRepo.getMemberEventsBundle(); }
  listEventSummaries() { return this.eventsRepo.listEventSummaries(); }
  latestAutoLinkWatermark() { return this.eventsRepo.latestAutoLinkWatermark(); }
  listAllActiveEventsByUser() { return this.eventsRepo.listAllActiveEventsByUser(); }
  listPendingResearchEvents(limit = 50) { return this.eventsRepo.listPendingResearchEvents(limit); }
  listSeenArtistNames() { return this.eventsRepo.listSeenArtistNames(); }
  deleteEvent(id: string) { return this.eventsRepo.deleteEvent(id); }
  restoreEvent(id: string) { return this.eventsRepo.restoreEvent(id); }
  eraseDeletedEvent(id: string) { return this.eventsRepo.eraseDeletedEvent(id); }
  emptyTrash() { return this.eventsRepo.emptyTrash(); }
  listDeletedEvents() { return this.eventsRepo.listDeletedEvents(); }
  purgeDeletedEvents(olderThan: string) { return this.eventsRepo.purgeDeletedEvents(olderThan); }
  listActivity(limit: number) { return this.eventsRepo.listActivity(limit); }
  listActivityPage(query: ActivityPageQuery): Promise<ActivityPageResult> { return this.eventsRepo.listActivityPage(query); }
  purgeActivity(olderThan: string) { return this.eventsRepo.purgeActivity(olderThan); }
  listImports() { return this.eventsRepo.listImports(); }
  listImportsByEvent(eventId: string) { return this.eventsRepo.listImportsByEvent(eventId); }
  putImports(rows: EmailImport[]) { return this.eventsRepo.putImports(rows); }
  getSetting<T>(key: string) { return this.eventsRepo.getSetting<T>(key); }
  putSetting<T>(key: string, data: T) { return this.eventsRepo.putSetting<T>(key, data); }
  listUserSettingsByKeys(keys: string[]) { return this.eventsRepo.listUserSettingsByKeys(keys); }
  listPendingResearchUserIds() { return this.eventsRepo.listPendingResearchUserIds(); }
  listShareLinks() { return this.eventsRepo.listShareLinks(); }
  getShareLinkByHash(codeHash: string) { return this.eventsRepo.getShareLinkByHash(codeHash); }
  putShareLink(l: ShareLink) { return this.eventsRepo.putShareLink(l); }
  listShareEvents() { return this.eventsRepo.listShareEvents(); }

  // Genres, vocabulary & orbits -------------------------------------------
  listArtistGenres() { return this.genresRepo.listArtistGenres(); }
  listArtistGenresByKeys(keys: string[]) { return this.genresRepo.listArtistGenresByKeys(keys); }
  putArtistGenres(rows: ArtistGenres[]) { return this.genresRepo.putArtistGenres(rows); }
  deleteArtistGenres(key: string, source: ArtistGenres['source']) { return this.genresRepo.deleteArtistGenres(key, source); }
  writeArtistGenres(rows: GenreWriteRow[], meta: GenreWriteMeta) { return this.genresRepo.writeArtistGenres(rows, meta); }
  listGenreChanges(q: GenreChangeQuery) { return this.genresRepo.listGenreChanges(q); }
  markGenreChangesUndone(ids: string[], at: string) { return this.genresRepo.markGenreChangesUndone(ids, at); }
  listSeenActNames() { return this.genresRepo.listSeenActNames(); }
  getGenreVocabulary() { return this.genresRepo.getGenreVocabulary(); }
  writeGenreVocabulary(after: GenreVocabWriteRow[], meta: GenreVocabWriteMeta) { return this.genresRepo.writeGenreVocabulary(after, meta); }
  listGenreVocabChanges(q: GenreVocabChangeQuery) { return this.genresRepo.listGenreVocabChanges(q); }
  markGenreVocabChangesUndone(ids: string[], at: string) { return this.genresRepo.markGenreVocabChangesUndone(ids, at); }
  listArtistOrbits() { return this.genresRepo.listArtistOrbits(); }
  writeArtistOrbits(next: ArtistOrbit[], replaceIds: string[], meta: ArtistOrbitMeta) { return this.genresRepo.writeArtistOrbits(next, replaceIds, meta); }
  listOrbitChanges(q: { limit: number }) { return this.genresRepo.listOrbitChanges(q); }
  undoOrbitChange(id: string, actor: string) { return this.genresRepo.undoOrbitChange(id, actor); }

  // Entities & canonical history ------------------------------------------
  listEntities(opts: { kind?: EntityKind } = {}) { return this.entitiesRepo.listEntities(opts); }
  addEntities(list: Entity[]) { return this.entitiesRepo.addEntities(list); }
  listEntityAliases(opts: { kind?: EntityKind } = {}) { return this.entitiesRepo.listEntityAliases(opts); }
  addEntityAliases(list: EntityAlias[]) { return this.entitiesRepo.addEntityAliases(list); }
  listEntityLinks() { return this.entitiesRepo.listEntityLinks(); }
  addEntityLinks(list: EntityLink[]) { return this.entitiesRepo.addEntityLinks(list); }
  putEntities(list: Entity[]) { return this.entitiesRepo.putEntities(list); }
  replaceEntityAliases(entityIds: string[], aliases: EntityAlias[]) { return this.entitiesRepo.replaceEntityAliases(entityIds, aliases); }
  replaceEntityLinks(entityIds: string[], links: EntityLink[]) { return this.entitiesRepo.replaceEntityLinks(entityIds, links); }
  deleteEntities(ids: string[]) { return this.entitiesRepo.deleteEntities(ids); }
  deleteEntityHistory(ids: string[]) { return this.entitiesRepo.deleteEntityHistory(ids); }
  putEntityHistory(h: HistoryEntry) { return this.entitiesRepo.putEntityHistory(h); }
  getEntityHistory(id: string) { return this.entitiesRepo.getEntityHistory(id); }
  listEntityHistory(limit: number) { return this.entitiesRepo.listEntityHistory(limit); }
  listCanonicalHistoryPage(options: CanonicalHistoryPageOptions = {}) { return this.entitiesRepo.listCanonicalHistoryPage(options); }

  // Tours, reader refresh & telemetry -------------------------------------
  commitTourBatch(batch: TourCommitBatch) { return this.opsRepo.commitTourBatch(batch); }
  listTourLinks(seriesSlug: string) { return this.opsRepo.listTourLinks(seriesSlug); }
  linkTourPlaceholder(linkId: string, editionId: string) { return this.opsRepo.linkTourPlaceholder(linkId, editionId); }
  tourSuggest(q: TourStopQuery) { return this.opsRepo.tourSuggest(q); }
  readerRefreshSources() { return this.opsRepo.readerRefreshSources(); }
  addAiCall(r: AiCallRow) { return this.opsRepo.addAiCall(r); }
  readerPreflight(args: Record<string, unknown>) { return this.opsRepo.readerPreflight(args); }
  readerSettle(args: Record<string, unknown>) { return this.opsRepo.readerSettle(args); }
  listAiCalls(limit: number) { return this.opsRepo.listAiCalls(limit); }
  addIngestTrace(r: IngestTraceRow) { return this.opsRepo.addIngestTrace(r); }
  listIngestTraces(limit: number) { return this.opsRepo.listIngestTraces(limit); }
  deleteAiCallsBefore(cutoff: Date) { return this.opsRepo.deleteAiCallsBefore(cutoff); }
}

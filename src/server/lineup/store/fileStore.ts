import type {
  ActivityPageQuery,
  AiCallRow,
  CanonicalEditionPageOptions,
  CanonicalEditionStatusFilter,
  CanonicalHistoryPageOptions,
  GenreChangeQuery,
  GenreVocabChangeQuery,
  GenreVocabWriteMeta,
  GenreVocabWriteRow,
  GenreWriteMeta,
  GenreWriteRow,
  IngestTraceRow,
  LineupStore,
  SuggestEditionOptions,
  TaxonomyArtistKeySnapshot,
  UserScope,
} from './types';
import type {
  ArtistIdentity,
  ArtistPortrait,
  CanonicalVenue,
  Correction,
  Edition,
  EditionHeader,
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
import { FileStoreContext, scopedFileStore, type ScopedFileStoreBase } from './file/shared';
import { FileCatalogRepo } from './file/catalog';
import { FileEventsRepo } from './file/events';
import { FileGenresRepo } from './file/genres';
import { FileEntitiesRepo } from './file/entities';
import { FileJobsAndOpsRepo } from './file/jobsAndOps';

// JSON-file store for local development. Document bodies live in separate
// files so the main state file stays small.
export class FileLineupStore implements ScopedFileStoreBase {
  readonly kind = 'file' as const;
  private readonly ctx: FileStoreContext;
  private readonly catalogRepo: FileCatalogRepo;
  private readonly eventsRepo: FileEventsRepo;
  private readonly genresRepo: FileGenresRepo;
  private readonly entitiesRepo: FileEntitiesRepo;
  private readonly opsRepo: FileJobsAndOpsRepo;

  constructor(dir: string) {
    this.ctx = new FileStoreContext(dir);
    this.catalogRepo = new FileCatalogRepo(this.ctx);
    this.eventsRepo = new FileEventsRepo(this.ctx);
    this.genresRepo = new FileGenresRepo(this.ctx);
    this.entitiesRepo = new FileEntitiesRepo(this.ctx);
    this.opsRepo = new FileJobsAndOpsRepo(this.ctx);
  }

  forUser(scope: UserScope): LineupStore { return scopedFileStore(this, scope); }

  // For scopedFileStore and test helpers.
  ownersState() { return this.ctx.ownersState(); }
  saveOwners() { return this.ctx.saveOwners(); }
  private get state() { return this.ctx.state; }
  private set state(value) { this.ctx.state = value; }
  private load() { return this.ctx.load(); }
  private save() { return this.ctx.save(); }

  // Jobs, documents, claims, quota, learning, cache, review queue & ops ---
  createJob(job: LookupJob) { return this.opsRepo.createJob(job); }
  getJob(id: string) { return this.opsRepo.getJob(id); }
  updateJob(job: LookupJob) { return this.opsRepo.updateJob(job); }
  closeStaleReviewJobs(editionId: string, editionKey: string, nowIso: string) { return this.opsRepo.closeStaleReviewJobs(editionId, editionKey, nowIso); }
  readerRefreshSources() { return this.opsRepo.readerRefreshSources(); }
  listJobs(limit: number) { return this.opsRepo.listJobs(limit); }
  findJobs(q: { kind: LookupJob['kind']; statuses?: LookupJob['status'][]; limit: number }) { return this.opsRepo.findJobs(q); }
  listCanonicalJobs(limit: number) { return this.opsRepo.listCanonicalJobs(limit); }
  getJobs(ids: string[]) { return this.opsRepo.getJobs(ids); }
  dueJobs(now: Date, limit: number) { return this.opsRepo.dueJobs(now, limit); }
  putDocument(doc: SourceDocument) { return this.opsRepo.putDocument(doc); }
  getDocument(id: string) { return this.opsRepo.getDocument(id); }
  addPerformerClaims(claims: PerformerClaim[]) { return this.opsRepo.addPerformerClaims(claims); }
  listPerformerClaims(jobId: string) { return this.opsRepo.listPerformerClaims(jobId); }
  findExtractedClaims(q: { editionKey: string; documentId: string; extractor: string; extractorVersion: string; excludeJobId: string }) { return this.opsRepo.findExtractedClaims(q); }
  getQuota(key: string) { return this.opsRepo.getQuota(key); }
  setQuota(usage: QuotaUsage) { return this.opsRepo.setQuota(usage); }
  getBlocklist(domains: string[]) { return this.opsRepo.getBlocklist(domains); }
  bumpBlocklist(entries: Array<{ domain: string; normalized: string }>) { return this.opsRepo.bumpBlocklist(entries); }
  getSourceStats() { return this.opsRepo.getSourceStats(); }
  bumpSourceStats(deltas: SourceStat[]) { return this.opsRepo.bumpSourceStats(deltas); }
  addCorrections(corrections: Correction[]) { return this.opsRepo.addCorrections(corrections); }
  getExamples(domain: string) { return this.opsRepo.getExamples(domain); }
  addExample(example: ExtractionExample) { return this.opsRepo.addExample(example); }
  getCachedResponse(key: string, now: Date) { return this.opsRepo.getCachedResponse(key, now); }
  putCachedResponse(entry: CachedResponse) { return this.opsRepo.putCachedResponse(entry); }
  purgeCachedResponses(olderThan: string) { return this.opsRepo.purgeCachedResponses(olderThan); }
  addReviewItem(i: { kind: ReviewQueueKind; editionId?: string; eventId?: string; payload: Record<string, unknown> }) { return this.opsRepo.addReviewItem(i); }
  enqueueReview(i: { kind: ReviewQueueKind; editionId?: string; eventId?: string; payload: Record<string, unknown> }) { return this.opsRepo.enqueueReview(i); }
  getReviewItem(id: string) { return this.opsRepo.getReviewItem(id); }
  listReviewItems(q: { status?: string; kind?: ReviewQueueKind } = {}) { return this.opsRepo.listReviewItems(q); }
  resolveReviewItem(id: string, resolvedBy: string, status: string) { return this.opsRepo.resolveReviewItem(id, resolvedBy, status); }
  commitTourBatch(batch: TourCommitBatch) { return this.opsRepo.commitTourBatch(batch); }
  listTourLinks(seriesSlug: string) { return this.opsRepo.listTourLinks(seriesSlug); }
  linkTourPlaceholder(linkId: string, editionId: string) { return this.opsRepo.linkTourPlaceholder(linkId, editionId); }
  tourSuggest(q: TourStopQuery) { return this.opsRepo.tourSuggest(q); }
  addAiCall(row: AiCallRow) { return this.opsRepo.addAiCall(row); }
  listAiCalls(limit: number) { return this.opsRepo.listAiCalls(limit); }
  addIngestTrace(row: IngestTraceRow) { return this.opsRepo.addIngestTrace(row); }
  listIngestTraces(limit: number) { return this.opsRepo.listIngestTraces(limit); }
  deleteAiCallsBefore(cutoff: Date) { return this.opsRepo.deleteAiCallsBefore(cutoff); }

  // Catalog: series, editions, artists, portraits & venues ----------------
  getSeries(slug: string) { return this.catalogRepo.getSeries(slug); }
  findSeriesByNameOrAlias(phrases: string[]) { return this.catalogRepo.findSeriesByNameOrAlias(phrases); }
  upsertSeries(series: SeriesRecord) { return this.catalogRepo.upsertSeries(series); }
  listSeriesByArtistKey(artistKey: string) { return this.catalogRepo.listSeriesByArtistKey(artistKey); }
  replaceTaxonomyArtistKey(fromKey: string, toKey: string) { return this.catalogRepo.replaceTaxonomyArtistKey(fromKey, toKey); }
  restoreTaxonomyArtistKeys(snapshot: TaxonomyArtistKeySnapshot) { return this.catalogRepo.restoreTaxonomyArtistKeys(snapshot); }
  listSeries(opts: { query?: string; brand?: string; limit?: number } = {}) { return this.catalogRepo.listSeries(opts); }
  listFestivalSeries() { return this.catalogRepo.listFestivalSeries(); }
  mergeSeries(keepSlug: string, dropSlug: string) { return this.catalogRepo.mergeSeries(keepSlug, dropSlug); }
  listSeriesArtists(seriesSlug: string) { return this.catalogRepo.listSeriesArtists(seriesSlug); }
  listTourStopSiblings(seriesSlugs: string[]) { return this.catalogRepo.listTourStopSiblings(seriesSlugs); }
  seriesInUse(slug: string) { return this.catalogRepo.seriesInUse(slug); }
  deleteSeries(slug: string) { return this.catalogRepo.deleteSeries(slug); }
  getEditionByKey(key: string) { return this.catalogRepo.getEditionByKey(key); }
  getEdition(id: string) { return this.catalogRepo.getEdition(id); }
  getEditions(ids: string[]) { return this.catalogRepo.getEditions(ids); }
  getEditionHeaders(ids: string[]) { return this.catalogRepo.getEditionHeaders(ids); }
  findEditionByOccurrence(startDate: string, venueId: string, subjectKey: string) { return this.catalogRepo.findEditionByOccurrence(startDate, venueId, subjectKey); }
  upsertEdition(edition: Edition) { return this.catalogRepo.upsertEdition(edition); }
  editionLineupFacts(ids: string[]) { return this.catalogRepo.editionLineupFacts(ids); }
  listEditions(limit: number) { return this.catalogRepo.listEditions(limit); }
  listEditionHeaders(opts?: number | { limit?: number; startDate?: string; seriesSlug?: string; year?: number; status?: CanonicalEditionStatusFilter }): Promise<EditionHeader[]> { return this.catalogRepo.listEditionHeaders(opts); }
  listEditionArtistRefs(opts: { editionIds?: string[]; artistKey?: string; verifiedOnly?: boolean } = {}) { return this.catalogRepo.listEditionArtistRefs(opts); }
  listActSets() { return this.catalogRepo.listActSets(); }
  suggestEditions(query: string, opts: SuggestEditionOptions) { return this.catalogRepo.suggestEditions(query, opts); }
  listCanonicalEditionsPage(options: CanonicalEditionPageOptions) { return this.catalogRepo.listCanonicalEditionsPage(options); }
  stampUnsetWeekend(editionId: string, weekend: number) { return this.catalogRepo.stampUnsetWeekend(editionId, weekend); }
  listEditionsByVenueIds(venueIds: string[]) { return this.catalogRepo.listEditionsByVenueIds(venueIds); }
  listEditionsByPlace(place: { city: string; region?: string; country?: string }) { return this.catalogRepo.listEditionsByPlace(place); }
  listEditionsByArtistKey(artistKey: string) { return this.catalogRepo.listEditionsByArtistKey(artistKey); }
  listEditionsBySeriesSlugs(slugs: string[]) { return this.catalogRepo.listEditionsBySeriesSlugs(slugs); }
  findEditionByExternalId(source: string, externalId: string) { return this.catalogRepo.findEditionByExternalId(source, externalId); }
  addEditionExternalId(editionId: string, source: string, externalId: string) { return this.catalogRepo.addEditionExternalId(editionId, source, externalId); }
  recordEditionChange(c: { editionId: string; actor: string; reason?: string; before?: Record<string, unknown>; after?: Record<string, unknown> }) { return this.catalogRepo.recordEditionChange(c); }
  listEditionChanges(editionId: string) { return this.catalogRepo.listEditionChanges(editionId); }
  markChangeUndone(changeId: string) { return this.catalogRepo.markChangeUndone(changeId); }
  addEditionInference(i: NewEditionInference) { return this.catalogRepo.addEditionInference(i); }
  listEditionInferences(editionId: string) { return this.catalogRepo.listEditionInferences(editionId); }
  listInferenceChildren(id: string) { return this.catalogRepo.listInferenceChildren(id); }
  resolveEditionInference(id: string, r: { status: Exclude<InferenceStatus, 'active'>; by: string; reason: string }) { return this.catalogRepo.resolveEditionInference(id, r); }
  getEditionInference(id: string) { return this.catalogRepo.getEditionInference(id); }
  reactivateEditionInference(id: string, r: { by: string; reason: string }) { return this.catalogRepo.reactivateEditionInference(id, r); }
  listActiveInferences() { return this.catalogRepo.listActiveInferences(); }
  addInferenceVote(inferenceId: string, memberId: string) { return this.catalogRepo.addInferenceVote(inferenceId, memberId); }
  listInferenceVotesFor(inferenceIds: string[]) { return this.catalogRepo.listInferenceVotesFor(inferenceIds); }
  listInferenceVotes(inferenceId: string) { return this.catalogRepo.listInferenceVotes(inferenceId); }
  editionInUse(id: string) { return this.catalogRepo.editionInUse(id); }
  deleteEdition(id: string) { return this.catalogRepo.deleteEdition(id); }
  mergeEditions(keepId: string, dropId: string, actor: string, reason?: string) { return this.catalogRepo.mergeEditions(keepId, dropId, actor, reason); }
  getAliases() { return this.catalogRepo.getAliases(); }
  putAliases(aliases: Record<string, string>) { return this.catalogRepo.putAliases(aliases); }
  deleteAlias(alias: string) { return this.catalogRepo.deleteAlias(alias); }
  resolveArtistKey(normalized: string) { return this.catalogRepo.resolveArtistKey(normalized); }
  getArtist(key: string) { return this.catalogRepo.getArtist(key); }
  getArtists(keys: string[]) { return this.catalogRepo.getArtists(keys); }
  upsertArtist(artist: ArtistIdentity) { return this.catalogRepo.upsertArtist(artist); }
  ensureArtists(artists: ArtistIdentity[]) { return this.catalogRepo.ensureArtists(artists); }
  listArtists() { return this.catalogRepo.listArtists(); }
  listCanonicalArtistNames() { return this.catalogRepo.listCanonicalArtistNames(); }
  listArtistIdCollisions() { return this.catalogRepo.listArtistIdCollisions(); }
  recordArtistIdCollision(artistKey: string, mbid: string) { return this.catalogRepo.recordArtistIdCollision(artistKey, mbid); }
  listArtistNotSame() { return this.catalogRepo.listArtistNotSame(); }
  addArtistNotSame(pairs: [string, string][]) { return this.catalogRepo.addArtistNotSame(pairs); }
  deleteArtists(keys: string[]) { return this.catalogRepo.deleteArtists(keys); }
  getArtistPortrait(artistKey: string) { return this.catalogRepo.getArtistPortrait(artistKey); }
  getArtistPortraits(artistKeys: string[]) { return this.catalogRepo.getArtistPortraits(artistKeys); }
  listArtistPortraits() { return this.catalogRepo.listArtistPortraits(); }
  upsertArtistPortrait(portrait: ArtistPortrait) { return this.catalogRepo.upsertArtistPortrait(portrait); }
  upsertArtistPortraits(portraits: ArtistPortrait[]) { return this.catalogRepo.upsertArtistPortraits(portraits); }
  deleteArtistPortrait(artistKey: string) { return this.catalogRepo.deleteArtistPortrait(artistKey); }
  listPortraitsNeedingLarge(limit: number) { return this.catalogRepo.listPortraitsNeedingLarge(limit); }
  listArtistsNeedingPortraits(limit: number, now: Date = new Date()) { return this.catalogRepo.listArtistsNeedingPortraits(limit, now); }
  portraitHealthCounts() { return this.catalogRepo.portraitHealthCounts(); }
  artistPerformances(keys: string[]) { return this.catalogRepo.artistPerformances(keys); }
  guestPerformances(keys: string[]) { return this.catalogRepo.guestPerformances(keys); }
  putArtistPerformances(rows: ArtistEditionRow[]) { return this.catalogRepo.putArtistPerformances(rows); }
  deleteArtistPerformances(rows: Array<{ editionId: string; artistKey: string }>) { return this.catalogRepo.deleteArtistPerformances(rows); }
  communityCounts() { return this.catalogRepo.communityCounts(); }
  listUnresolvedArtists(limit: number) { return this.catalogRepo.listUnresolvedArtists(limit); }
  upsertVenue(v: { name: string; city?: string; region?: string; country?: string }) { return this.catalogRepo.upsertVenue(v); }
  findVenueByAlias(aliasNormalized: string) { return this.catalogRepo.findVenueByAlias(aliasNormalized); }
  async findVenuesByAliases(aliasesNormalized: string[]) {
    const out = new Map<string, CanonicalVenue>();
    for (const alias of new Set(aliasesNormalized)) {
      const venue = await this.findVenueByAlias(alias);
      if (venue) out.set(alias, venue);
    }
    return out;
  }
  listVenuesByAlias(aliasNormalized: string) { return this.catalogRepo.listVenuesByAlias(aliasNormalized); }
  venueIdsInUse(ids: string[]) { return this.catalogRepo.venueIdsInUse(ids); }
  listVenuesByAliases(aliasesNormalized: string[]) { return this.catalogRepo.listVenuesByAliases(aliasesNormalized); }
  listCanonicalVenues() { return this.catalogRepo.listCanonicalVenues(); }
  getVenueFormatMap(ids: string[]) { return this.catalogRepo.getVenueFormatMap(ids); }
  updateVenueFormat(venueId: string, patch: { defaultFormat?: string | null; setting?: CanonicalVenue['setting'] | null; region?: string | null }) { return this.catalogRepo.updateVenueFormat(venueId, patch); }
  listCatalogPlaceSummaries() { return this.catalogRepo.listCatalogPlaceSummaries(); }
  listCatalogVenueSummaries() { return this.catalogRepo.listCatalogVenueSummaries(); }
  addVenueAlias(venueId: string, aliasNormalized: string, source?: string, externalId?: string) { return this.catalogRepo.addVenueAlias(venueId, aliasNormalized, source, externalId); }
  listAllVenueAliases() { return this.catalogRepo.listAllVenueAliases(); }
  repointVenueAliases(fromVenueIds: string[], toVenueId: string) { return this.catalogRepo.repointVenueAliases(fromVenueIds, toVenueId); }

  // Personal events, activity, imports, settings & share links ------------
  putEvent(event: LoggedEvent) { return this.eventsRepo.putEvent(event); }
  putEvents(events: LoggedEvent[]) { return this.eventsRepo.putEvents(events); }
  putEventsFor(uid: string | undefined, events: LoggedEvent[]) { return this.eventsRepo.putEventsFor(uid, events); }
  getEvent(id: string) { return this.eventsRepo.getEvent(id); }
  listEvents() { return this.eventsRepo.listEvents(); }
  listSeenArtistNames() { return this.eventsRepo.listSeenArtistNames(); }
  deleteEvent(id: string) { return this.eventsRepo.deleteEvent(id); }
  restoreEvent(id: string) { return this.eventsRepo.restoreEvent(id); }
  eraseDeletedEvent(id: string) { return this.eventsRepo.eraseDeletedEvent(id); }
  emptyTrash() { return this.eventsRepo.emptyTrash(); }
  listActivity(limit: number) { return this.eventsRepo.listActivity(limit); }
  listActivityPage(query: ActivityPageQuery) { return this.eventsRepo.listActivityPage(query); }
  deleteEventFor(uid: string | undefined, id: string) { return this.eventsRepo.deleteEventFor(uid, id); }
  restoreEventFor(uid: string | undefined, id: string) { return this.eventsRepo.restoreEventFor(uid, id); }
  listDeletedEvents() { return this.eventsRepo.listDeletedEvents(); }
  eraseDeletedEventFor(uid: string | undefined, id: string) { return this.eventsRepo.eraseDeletedEventFor(uid, id); }
  purgeDeletedEvents(olderThan: string) { return this.eventsRepo.purgeDeletedEvents(olderThan); }
  purgeActivity(olderThan: string) { return this.eventsRepo.purgeActivity(olderThan); }
  listActivityFor(uid: string | undefined, limit: number) { return this.eventsRepo.listActivityFor(uid, limit); }
  listActivityPageFor(uid: string | undefined, query: ActivityPageQuery) { return this.eventsRepo.listActivityPageFor(uid, query); }
  listImports() { return this.eventsRepo.listImports(); }
  putImports(rows: EmailImport[]) { return this.eventsRepo.putImports(rows); }
  getSetting<T>(key: string) { return this.eventsRepo.getSetting<T>(key); }
  putSetting<T>(key: string, data: T) { return this.eventsRepo.putSetting<T>(key, data); }
  listPendingResearchUserIds() { return this.eventsRepo.listPendingResearchUserIds(); }
  listShareLinks() { return this.eventsRepo.listShareLinks(); }
  getShareLinkByHash(codeHash: string) { return this.eventsRepo.getShareLinkByHash(codeHash); }
  putShareLink(link: ShareLink) { return this.eventsRepo.putShareLink(link); }
  listShareEvents() { return this.eventsRepo.listShareEvents(); }

  // Genres, vocabulary & orbits -------------------------------------------
  memberGenres(uid: string) { return this.genresRepo.memberGenres(uid); }
  saveMemberGenres() { return this.genresRepo.saveMemberGenres(); }
  listArtistGenres() { return this.genresRepo.listArtistGenres(); }
  listArtistGenresByKeys(keys: string[]) { return this.genresRepo.listArtistGenresByKeys(keys); }
  putArtistGenres(rows: ArtistGenres[]) { return this.genresRepo.putArtistGenres(rows); }
  deleteArtistGenres(key: string, source: ArtistGenres['source']) { return this.genresRepo.deleteArtistGenres(key, source); }
  writeArtistGenres(rows: GenreWriteRow[], meta: GenreWriteMeta) { return this.genresRepo.writeArtistGenres(rows, meta); }
  listGenreChanges(q: GenreChangeQuery) { return this.genresRepo.listGenreChanges(q); }
  markGenreChangesUndone(ids: string[], at: string) { return this.genresRepo.markGenreChangesUndone(ids, at); }
  getGenreVocabulary() { return this.genresRepo.getGenreVocabulary(); }
  writeGenreVocabulary(after: GenreVocabWriteRow[], meta: GenreVocabWriteMeta) { return this.genresRepo.writeGenreVocabulary(after, meta); }
  listGenreVocabChanges(q: GenreVocabChangeQuery) { return this.genresRepo.listGenreVocabChanges(q); }
  markGenreVocabChangesUndone(ids: string[], at: string) { return this.genresRepo.markGenreVocabChangesUndone(ids, at); }
  listArtistOrbits() { return this.genresRepo.listArtistOrbits(); }
  writeArtistOrbits(next: ArtistOrbit[], replaceIds: string[], meta: ArtistOrbitMeta) { return this.genresRepo.writeArtistOrbits(next, replaceIds, meta); }
  listOrbitChanges(q: { limit: number }) { return this.genresRepo.listOrbitChanges(q); }
  undoOrbitChange(id: string, actor: string) { return this.genresRepo.undoOrbitChange(id, actor); }
  listSeenActNames() { return this.genresRepo.listSeenActNames(); }

  // Entities, canonical atomic changes & cleanup --------------------------
  canonicalArtistFingerprint(entry: SqlCanonicalEntry) { return this.entitiesRepo.canonicalArtistFingerprint(entry); }
  applyCanonicalArtistChange(entry: SqlCanonicalEntry, fingerprint: string) { return this.entitiesRepo.applyCanonicalArtistChange(entry, fingerprint); }
  undoCanonicalArtistChange(historyId: string) { return this.entitiesRepo.undoCanonicalArtistChange(historyId); }
  runArtistCleanup(rows: ArtistCleanupRow[], opts: { dryRun: boolean; actor: string; reason: string }, ownerUserId?: string) { return this.entitiesRepo.runArtistCleanup(rows, opts, ownerUserId); }
  listEntitiesFor(uid: string | undefined) { return this.entitiesRepo.listEntitiesFor(uid); }
  addEntitiesFor(uid: string | undefined, entities: Entity[]) { return this.entitiesRepo.addEntitiesFor(uid, entities); }
  listEntityAliasesFor(uid: string | undefined) { return this.entitiesRepo.listEntityAliasesFor(uid); }
  addEntityAliasesFor(uid: string | undefined, aliases: EntityAlias[]) { return this.entitiesRepo.addEntityAliasesFor(uid, aliases); }
  listEntityLinksFor(uid: string | undefined) { return this.entitiesRepo.listEntityLinksFor(uid); }
  addEntityLinksFor(uid: string | undefined, links: EntityLink[]) { return this.entitiesRepo.addEntityLinksFor(uid, links); }
  putEntitiesFor(uid: string | undefined, entities: Entity[]) { return this.entitiesRepo.putEntitiesFor(uid, entities); }
  replaceEntityAliasesFor(uid: string | undefined, entityIds: string[], aliases: EntityAlias[]) { return this.entitiesRepo.replaceEntityAliasesFor(uid, entityIds, aliases); }
  replaceEntityLinksFor(uid: string | undefined, entityIds: string[], links: EntityLink[]) { return this.entitiesRepo.replaceEntityLinksFor(uid, entityIds, links); }
  deleteEntitiesFor(uid: string | undefined, ids: string[]) { return this.entitiesRepo.deleteEntitiesFor(uid, ids); }
  deleteEntityHistoryFor(uid: string | undefined, ids: string[]) { return this.entitiesRepo.deleteEntityHistoryFor(uid, ids); }
  putEntityHistoryFor(uid: string | undefined, entry: HistoryEntry) { return this.entitiesRepo.putEntityHistoryFor(uid, entry); }
  getEntityHistoryFor(uid: string | undefined, id: string) { return this.entitiesRepo.getEntityHistoryFor(uid, id); }
  listEntityHistoryFor(uid: string | undefined, limit: number) { return this.entitiesRepo.listEntityHistoryFor(uid, limit); }
  listCanonicalHistoryPage(options: CanonicalHistoryPageOptions = {}) { return this.entitiesRepo.listCanonicalHistoryPage(options); }
  listEntities(opts: { kind?: EntityKind } = {}) { return this.entitiesRepo.listEntities(opts); }
  addEntities(entities: Entity[]) { return this.entitiesRepo.addEntities(entities); }
  listEntityAliases(opts: { kind?: EntityKind } = {}) { return this.entitiesRepo.listEntityAliases(opts); }
  addEntityAliases(aliases: EntityAlias[]) { return this.entitiesRepo.addEntityAliases(aliases); }
  listEntityLinks() { return this.entitiesRepo.listEntityLinks(); }
  addEntityLinks(links: EntityLink[]) { return this.entitiesRepo.addEntityLinks(links); }
  putEntities(entities: Entity[]) { return this.entitiesRepo.putEntities(entities); }
  replaceEntityAliases(entityIds: string[], aliases: EntityAlias[]) { return this.entitiesRepo.replaceEntityAliases(entityIds, aliases); }
  replaceEntityLinks(entityIds: string[], links: EntityLink[]) { return this.entitiesRepo.replaceEntityLinks(entityIds, links); }
  deleteEntities(ids: string[]) { return this.entitiesRepo.deleteEntities(ids); }
  deleteEntityHistory(ids: string[]) { return this.entitiesRepo.deleteEntityHistory(ids); }
  putEntityHistory(entry: HistoryEntry) { return this.entitiesRepo.putEntityHistory(entry); }
  getEntityHistory(id: string) { return this.entitiesRepo.getEntityHistory(id); }
  listEntityHistory(limit: number) { return this.entitiesRepo.listEntityHistory(limit); }
}

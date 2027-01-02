import { randomUUID } from 'node:crypto';
import type { ReaderRefreshSources } from '../readerRefresh';
import { SupabaseClient } from '@supabase/supabase-js';
import type { ActSetRow, AiCallRow, GenreChangeQuery, GenreVocabChangeQuery, GenreVocabWriteMeta, GenreVocabWriteRow, GenreWriteMeta, GenreWriteRow, IngestTraceRow, MergeSummary, TaxonomyArtistKeySnapshot } from './types';
import type { CanonicalVenue, EditionChange, EditionInference, InferenceStatus, InferenceVote, NewEditionInference, ReviewQueueItem, ReviewQueueKind, VenueFormatInfo } from '../types';
import { assertNoPersonalFields } from './types';
import {
  ArtistIdentity,
  ArtistPortrait,
  BlocklistEntry,
  Correction,
  Edition,
  EditionArtistRef,
  EditionHeader,
  ExtractionExample,
  LookupJob,
  PerformerClaim,
  PortraitHealthCounts,
  QuotaUsage,
  SeriesRecord,
  SeriesSummary,
  SourceDocument,
  SourceStat,
  SourceType,
} from '../types';
import { LoggedEvent, type SeenAct } from '../../events/types';
import { diffEvent, type ActivityDraft, type ActivityEntry } from '../../events/activityLog';
import { isCiphertext } from '../../auth/vault';
import { normalizeCountryDisplay, splitEventCity } from '../../events/regions';
import { LineupFacts } from '../../events/scale';
import { EmailImport } from '../../events/email/types';
import type { ArtistGenres, GenreChange } from '../../events/genres';
import type { GenreLevel, GenreRelation, GenreTier, GenreVocabChange, GenreVocabulary, VocabGenre } from '../../events/genreTypes';
import { ArtistOrbitError, type ArtistOrbit, type ArtistOrbitChange, type ArtistOrbitMeta } from '../../events/artistOrbits';
import {
  ArtistPerformanceRow,
  CanonicalApplyResult,
  CanonicalHistoryEntry,
  CanonicalHistoryPage,
  CanonicalHistoryPageOptions,
  CanonicalUndoResult,
  decodeCanonicalHistoryCursor,
  encodeCanonicalHistoryCursor,
  isCanonicalOperation,
  LineupStore,
  MAX_EXAMPLES_PER_DOMAIN,
  normalizeCanonicalHistoryLimit,
  roundRobin,
  STALE_RUN_MS,
  EditionOccurrenceConflictError,
  type EditionConflictInfo,
  type CanonicalEditionPageOptions,
  type CanonicalEditionStatusFilter,
  type SuggestEditionOptions,
  type UserScope,
} from './types';
import { runReserved, dbError } from '../budget';
import type { SqlCanonicalEntry } from '../../entities/canonicalManage';
import type { ArtistCleanupReport, ArtistCleanupRow } from '../../entities/artistCleanupCsv';
import { ArtistEditionRow, CANONICAL_OPERATIONS, Entity, EntityAlias, EntityKind, EntityLink, HistoryEntry } from '../../entities/types';
import { checkLinks } from '../../entities/integrity';
import type { PreflightReply } from '../../reader/guard';
import { SHARE_EVENT_COLUMNS, type ShareLink } from '../../share/types';
import type { CachedResponse } from '../responseCache';
import type { SeriesArtistRow, TourCommitBatch, TourCommitCounts, TourLinkRow } from '../../tours/types';
import type { TourStopCandidate, TourStopQuery } from '../../tours/match';
import {
  cmp,
  createSharedCache,
  isMissingRelation,
  mergeMigrationHint,
  SupabaseStoreContext,
  toEdition,
  toEditionHeader,
  type SupabaseSharedCache,
} from './supabase/shared';
import { SupabaseSeriesRepo } from './supabase/series';
import { SupabaseVenuesRepo } from './supabase/venues';
import { SupabaseArtistsRepo } from './supabase/artists';
import { SupabaseEditionsRepo } from './supabase/editions';

// Postgres-backed store. Tables are defined in
// supabase/migrations/0002_source_first_lineups.sql, 0003_event_log.sql and
// 0004_email_imports.sql (optional: only email import needs it).
export { EditionOccurrenceConflictError, type EditionConflictInfo, mergeMigrationHint };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanSetText(v: string | null | undefined): string {
  return (v ?? '').replace(/\u00a0/g, ' ').trim();
}

export interface LoggedEventSetRow {
  id: string;
  logged_event_id: string;
  artist_id: string | null;
  artist_key: string;
  custom_artist_name: string;
  billed_alias: string | null;
  set_qualifier: string | null;
  role: 'headliner' | 'support' | null;
  role_source: 'you' | 'lineup' | null;
  favourite: boolean;
  solo: boolean;
  solo_set: string | null;
  source: 'you' | 'lineup';
  slot_id: string | null;
  b2b: string[];
  guests: unknown[];
  position: number;
}

// Convert a LoggedEvent's seen[] into normalized logged_event_sets rows,
// deduplicating deterministically against the two partial unique indexes
// (slot_id IS NULL vs slot_id IS NOT NULL) so dual-write inserts never hit 23505.
export function seenToSetRows(eventId: string, seen: SeenAct[]): LoggedEventSetRow[] {
  if (!Array.isArray(seen) || !seen.length) return [];
  const parsed: Array<LoggedEventSetRow & { pos: number; b2bSorted: string }> = [];
  for (let i = 0; i < seen.length; i++) {
    const a = seen[i];
    if (!a || typeof a !== 'object') continue;
    const key = cleanSetText(a.key);
    const name = cleanSetText(a.name);
    if (!key || !name) continue;
    const slotId = cleanSetText(a.slotId) || null;
    const b2b = Array.isArray(a.b2b) ? a.b2b.map((x) => cleanSetText(x)).filter(Boolean) : [];
    const role = a.role === 'headliner' || a.role === 'support' ? a.role : null;
    const roleSource = a.roleFrom === 'you' || a.roleFrom === 'lineup' ? a.roleFrom : null;
    const source = a.from === 'lineup' ? 'lineup' : 'you';
    parsed.push({
      id: typeof a.id === 'string' && UUID_RE.test(a.id) ? a.id : randomUUID(),
      logged_event_id: eventId,
      artist_id: typeof a.artistId === 'string' && UUID_RE.test(a.artistId) ? a.artistId : null,
      artist_key: key,
      custom_artist_name: name,
      billed_alias: cleanSetText(a.alias) || null,
      set_qualifier: cleanSetText(a.set) || null,
      role,
      role_source: roleSource,
      favourite: Boolean(a.favourite),
      solo: Boolean(a.solo),
      solo_set: cleanSetText(a.soloSet) || null,
      source,
      slot_id: slotId,
      b2b,
      guests: Array.isArray(a.guests) ? a.guests : [],
      position: i,
      pos: i,
      b2bSorted: [...b2b].sort().join('\u0000'),
    });
  }

  // Drop orphan slot_id IS NULL B2B duplicates when the same artist already has a slotted B2B with identical partners.
  const slottedB2bKeys = new Set(
    parsed.filter((r) => r.slot_id && r.b2b.length > 0).map((r) => `${r.artist_key}\u0000${r.b2bSorted}`),
  );
  const filtered = parsed.filter(
    (r) => !(!r.slot_id && r.b2b.length > 0 && slottedB2bKeys.has(`${r.artist_key}\u0000${r.b2bSorted}`)),
  );

  // Deduplicate on the two partial unique keys while merging boolean flags and keeping best spelling/source.
  const groups = new Map<string, LoggedEventSetRow & { pos: number }>();
  const rank = (r: LoggedEventSetRow & { pos: number }) => ({
    mixedCase: r.custom_artist_name !== r.custom_artist_name.toUpperCase() ? 1 : 0,
    fromYou: r.source === 'you' ? 1 : 0,
  });
  for (const { b2bSorted: _b2bSorted, ...r } of filtered) {
    const uniqKey = r.slot_id
      ? `S:${r.slot_id}\u0000${r.artist_key}`
      : `0:${r.artist_key}\u0000${(r.set_qualifier ?? '').toLowerCase()}`;
    const existing = groups.get(uniqKey);
    if (!existing) {
      groups.set(uniqKey, { ...r });
      continue;
    }
    const rRank = rank(r);
    const eRank = rank(existing);
    const rWins =
      rRank.mixedCase > eRank.mixedCase ||
      (rRank.mixedCase === eRank.mixedCase && rRank.fromYou > eRank.fromYou) ||
      (rRank.mixedCase === eRank.mixedCase && rRank.fromYou === eRank.fromYou && r.pos < existing.pos);
    const winner = rWins ? r : existing;
    const loser = rWins ? existing : r;
    groups.set(uniqKey, {
      ...winner,
      artist_id: winner.artist_id ?? loser.artist_id,
      billed_alias: winner.billed_alias ?? loser.billed_alias,
      set_qualifier: winner.set_qualifier ?? loser.set_qualifier,
      role: winner.role ?? loser.role,
      role_source: winner.role_source ?? loser.role_source,
      favourite: winner.favourite || loser.favourite,
      solo: winner.solo || loser.solo,
      solo_set: winner.solo_set ?? loser.solo_set,
      b2b: winner.b2b.length ? winner.b2b : loser.b2b,
      guests: winner.guests.length ? winner.guests : loser.guests,
      pos: Math.min(winner.pos, loser.pos),
    });
  }

  const usedIds = new Set<string>();
  return [...groups.values()]
    .sort((a, b) => a.pos - b.pos || a.artist_key.localeCompare(b.artist_key) || a.id.localeCompare(b.id))
    .map(({ pos: _pos, ...row }, idx) => {
      let id = row.id;
      while (usedIds.has(id)) id = randomUUID();
      usedIds.add(id);
      return { ...row, id, position: idx };
    });
}

export class SupabaseLineupStore implements LineupStore {
  readonly kind = 'supabase' as const;
  private readonly ctx: SupabaseStoreContext;
  private readonly seriesRepo: SupabaseSeriesRepo;
  private readonly venuesRepo: SupabaseVenuesRepo;
  private readonly artistsRepo: SupabaseArtistsRepo;
  private readonly editionsRepo: SupabaseEditionsRepo;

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
    this.artistsRepo = new SupabaseArtistsRepo(this.ctx, {
      listEditionArtistRefs: (opts) => this.editionsRepo.listEditionArtistRefs(opts),
      getEntityHistory: (id) => this.getEntityHistory(id),
    });
    this.editionsRepo = new SupabaseEditionsRepo(this.ctx, {
      getSeries: (slug) => this.seriesRepo.getSeries(slug),
      upsertSeries: (s) => this.seriesRepo.upsertSeries(s),
      listSeries: (opts) => this.seriesRepo.listSeries(opts),
      ensureArtists: (list) => this.artistsRepo.ensureArtists(list),
    });
  }

  // The owner's user id from the members table (0017), read once per isolate and
  // shared across forUser() scopes. Only the finished value is kept: a promise
  // shared with a later request can never settle once that request has ended.
  ownerUserId(): Promise<string | null> {
    return this.ctx.ownerUserId();
  }

  forUser(scope: UserScope): LineupStore {
    return new SupabaseLineupStore(this.db, scope, this.sharedCache);
  }

  private own(table: string) {
    return this.ctx.own(table);
  }

  private mine<Q>(q: Q): Q {
    return this.ctx.mine(q);
  }

  private stamp<R extends object>(row: R): R {
    return this.ctx.stamp(row);
  }

  private check<T>(result: { data: T; error: { message: string } | null }, what: string): T {
    return this.ctx.check(result, what);
  }

  private paginate<T = any>(
    fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string; message: string } | null }>,
    what: string,
    maxPages?: number,
  ): Promise<T[]> {
    return this.ctx.paginate(fetchPage, what, maxPages);
  }

  // Jobs ------------------------------------------------------------------

  private jobToRow(job: LookupJob) {
    return {
      id: job.id,
      kind: job.kind,
      edition_key: job.editionKey,
      status: job.status,
      stage: job.stage,
      input: job.input,
      attempts: job.attempts,
      next_attempt_at: job.nextAttemptAt ?? null,
      waiting_reason: job.waitingReason ?? null,
      last_error: job.lastError ?? null,
      pending_extraction: job.pendingExtraction,
      discovery_done: job.discoveryDone,
      facts: job.facts,
      candidate: job.candidate ?? null,
      edition_id: job.editionId ?? null,
      event_id: job.eventId ?? null,
      log: job.log,
      created_at: job.createdAt,
      updated_at: job.updatedAt,
      // Left out when unknown, so an update never clears the owner of a row.
      ...(job.userId ? { user_id: job.userId } : {}),
    };
  }

  private rowToJob(row: any): LookupJob {
    return {
      id: row.id,
      kind: row.kind,
      editionKey: row.edition_key,
      status: row.status,
      stage: row.stage,
      input: row.input,
      attempts: row.attempts,
      nextAttemptAt: row.next_attempt_at ?? undefined,
      waitingReason: row.waiting_reason ?? undefined,
      lastError: row.last_error ?? undefined,
      pendingExtraction: row.pending_extraction ?? [],
      discoveryDone: row.discovery_done,
      facts: row.facts ?? {},
      candidate: row.candidate ?? undefined,
      editionId: row.edition_id ?? undefined,
      eventId: row.event_id ?? undefined,
      log: row.log ?? [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      userId: row.user_id ?? undefined,
    };
  }

  async createJob(job: LookupJob) {
    this.check(await this.own('lookup_jobs').insert(this.stamp(this.jobToRow(job))), 'createJob');
  }

  async getJob(id: string) {
    const data = this.check(await this.mine(this.own('lookup_jobs').select('*').eq('id', id)).maybeSingle(), 'getJob');
    return data ? this.rowToJob(data) : null;
  }

  async updateJob(job: LookupJob) {
    this.check(await this.own('lookup_jobs').upsert(this.stamp(this.jobToRow(job))), 'updateJob');
  }

  // Slim column projections for lookup_jobs so bulk/cron reads never transfer the multi-MB candidate JSONB.
  private static readonly JOB_DUE_COLUMNS =
    'id, kind, edition_key, status, stage, attempts, next_attempt_at, waiting_reason, last_error, discovery_done, edition_id, event_id, user_id, created_at, updated_at';
  private static readonly JOB_NO_CANDIDATE_COLUMNS =
    'id, kind, edition_key, status, stage, input, attempts, next_attempt_at, waiting_reason, last_error, pending_extraction, discovery_done, facts, edition_id, event_id, log, created_at, updated_at, user_id';

  async closeStaleReviewJobs(editionId: string, editionKey: string, nowIso: string): Promise<number> {
    if (this.scope) return 0;
    const orFilter = `edition_id.eq.${editionId},edition_key.eq.${editionKey}`;
    const { data, error } = await this.db
      .from('lookup_jobs')
      .update({ status: 'confirmed', stage: 'done', edition_id: editionId, candidate: null, updated_at: nowIso })
      .eq('status', 'needs_review')
      .is('event_id', null)
      .or(orFilter)
      .select('id');
    if (error) throw dbError(error, `Supabase closeStaleReviewJobs failed: ${error.message}`);
    return (data ?? []).length;
  }

  // Owner tool, service client. About 8 reads: claims (pages of 1000), their jobs (chunks of 80), empty editions,
  // queued refresh jobs, past Deep searches and their names.
  async readerRefreshSources(): Promise<ReaderRefreshSources> {
    const claims: Array<{ job_id: string; document_id: string }> = [];
    for (let from = 0; from < 20000; from += 1000) {
      const page = this.check(
        await this.db.from('performer_claims').select('job_id, document_id').like('extractor', 'gemini:%').order('id').range(from, from + 999),
        'readerRefreshSources claims',
      ) as Array<{ job_id: string; document_id: string }>;
      claims.push(...(page ?? []));
      if (!page || page.length < 1000) break;
    }
    const jobIds = [...new Set(claims.map((c) => c.job_id))];
    const jobs: ReaderRefreshSources['jobs'] = [];
    for (let i = 0; i < jobIds.length; i += 80) {
      const rows = this.check(
        await this.db.from('lookup_jobs').select('id, edition_key, input, created_at').in('id', jobIds.slice(i, i + 80)),
        'readerRefreshSources jobs',
      ) as any[];
      for (const r of rows ?? []) jobs.push({ id: r.id, editionKey: r.edition_key, input: r.input, createdAt: r.created_at });
    }
    const empty = await this.paginate<any>(
      (from, to) =>
        this.db
          .from('event_editions')
          .select('id, key, name, year, start_date, end_date, venue, city, country')
          .or('has_lineup.is.null,has_lineup.eq.false')
          .order('id')
          .range(from, to),
      'readerRefreshSources editions',
    );
    const refresh = await this.paginate<any>(
      (from, to) =>
        this.db
          .from('lookup_jobs')
          .select('id, edition_key, status, mode:input->>readerRefresh')
          .not('input->>readerRefresh', 'is', null)
          .order('id')
          .range(from, to),
      'readerRefreshSources refresh jobs',
    );
    const deep = await this.paginate<{ event_id: string }>(
      (from, to) =>
        this.db
          .from('ai_calls')
          .select('event_id')
          .eq('feature', 'details_extract')
          .not('event_id', 'is', null)
          .order('id')
          .range(from, to),
      'readerRefreshSources deep searches',
    );
    const deepIds = [...new Set(deep.map((d) => d.event_id))].slice(0, 200);
    const deepEditions = deepIds.length
      ? ((this.check(await this.db.from('event_editions').select('id, name').in('id', deepIds).limit(200), 'readerRefreshSources deep editions') as any[]) ?? [])
      : [];
    const deepEvents = deepIds.length
      ? ((this.check(await this.db.from('logged_events').select('id, name').in('id', deepIds).is('deleted_at', null).limit(200), 'readerRefreshSources deep events') as any[]) ?? [])
      : [];
    const opt = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    return {
      readerClaims: claims.map((c) => ({ jobId: c.job_id, documentId: c.document_id })),
      jobs,
      emptyEditions: (empty ?? []).map((e) => ({
        id: e.id, key: e.key, name: e.name ?? '', year: Number(e.year),
        startDate: opt(e.start_date), endDate: opt(e.end_date), venue: opt(e.venue), city: opt(e.city), country: opt(e.country),
      })),
      refreshJobs: (refresh ?? []).filter((r) => r.mode === 'reread' || r.mode === 'empty').map((r) => ({ id: r.id, editionKey: r.edition_key, status: r.status, mode: r.mode })),
      deepSearches: [
        ...deepEditions.map((e) => ({ kind: 'edition' as const, id: e.id, name: e.name ?? '' })),
        ...deepEvents.map((e) => ({ kind: 'event' as const, id: e.id, name: e.name ?? '' })),
      ],
    };
  }

  async listJobs(limit: number) {
    const data = this.check(
      await this.mine(this.own('lookup_jobs').select('*')).order('created_at', { ascending: false }).limit(limit),
      'listJobs',
    );
    return (data ?? []).map((r) => this.rowToJob(r));
  }

  async findJobs(q: { kind: LookupJob['kind']; statuses?: LookupJob['status'][]; limit: number }) {
    const cols = q.kind === 'lineup' ? '*' : SupabaseLineupStore.JOB_NO_CANDIDATE_COLUMNS;
    let query = this.own('lookup_jobs').select(cols).eq('kind', q.kind);
    if (q.statuses?.length) query = query.in('status', q.statuses);
    const data = this.check(await this.mine(query).order('created_at', { ascending: false }).limit(q.limit), 'findJobs');
    return (data ?? []).map((r) => this.rowToJob(r));
  }

  async listCanonicalJobs(limit: number) {
    const data = this.check(
      await this.mine(
        this.own('lookup_jobs')
          .select(SupabaseLineupStore.JOB_NO_CANDIDATE_COLUMNS)
          .eq('kind', 'lineup')
          .is('event_id', null)
          .neq('status', 'dismissed'),
      )
        .order('created_at', { ascending: false })
        .limit(limit),
      'listCanonicalJobs',
    );
    return (data ?? []).map((r) => this.rowToJob(r));
  }

  async getJobs(ids: string[]) {
    if (!ids.length) return [];
    const out: LookupJob[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const data = this.check(
        await this.mine(this.own('lookup_jobs').select('*').in('id', chunk).limit(100)),
        'getJobs',
      );
      for (const r of data ?? []) out.push(this.rowToJob(r));
    }
    return out;
  }

  async getJobSummaries(ids: string[]) {
    if (!ids.length) return [];
    const rows: Array<{ id: string; event_id?: string | null; status: LookupJob['status']; waiting_reason?: string | null; next_attempt_at?: string | null }> = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const page = this.check(
        await this.mine(this.own('lookup_jobs').select('id, event_id, status, waiting_reason, next_attempt_at').in('id', chunk)),
        'getJobSummaries',
      ) as typeof rows;
      rows.push(...(page ?? []));
    }
    const reviewIds = rows.filter((r) => r.status === 'needs_review').map((r) => r.id);
    const counts = new Map<string, number>();
    for (let i = 0; i < reviewIds.length; i += 100) {
      const chunk = reviewIds.slice(i, i + 100);
      const page = this.check(
        await this.mine(this.own('lookup_jobs').select('id, candidate').in('id', chunk)),
        'getJobSummaries candidates',
      ) as Array<{ id: string; candidate?: { performers?: unknown[] } | null }>;
      for (const r of page ?? []) counts.set(r.id, Array.isArray(r.candidate?.performers) ? r.candidate!.performers.length : 0);
    }
    return rows.map((r) => ({
      id: r.id,
      ...(r.event_id ? { eventId: r.event_id } : {}),
      status: r.status,
      ...(r.waiting_reason ? { waitingReason: r.waiting_reason } : {}),
      ...(r.next_attempt_at ? { nextAttemptAt: r.next_attempt_at } : {}),
      actCount: counts.get(r.id) ?? 0,
    }));
  }

  async dueJobs(now: Date, limit: number) {
    const iso = now.toISOString();
    const staleIso = new Date(now.getTime() - STALE_RUN_MS).toISOString();
    const data = this.check(
      await this.db
        .from('lookup_jobs')
        .select(SupabaseLineupStore.JOB_DUE_COLUMNS)
        // Due queued or paused jobs, and runs that were cut off (isStaleRun).
        .or(
          `and(status.in.(queued,waiting_quota),or(next_attempt_at.is.null,next_attempt_at.lte.${iso})),` +
            `and(status.eq.running,updated_at.lte.${staleIso})`,
        )
        .order('created_at', { ascending: true })
        // More than asked for, so the turn-taking below has every member's oldest.
        .limit(limit * 20),
      'dueJobs',
    );
    return roundRobin((data ?? []).map((r) => this.rowToJob(r)), limit);
  }

  // Evidence --------------------------------------------------------------

  private mapDocumentRow(row: any, bodyOverride?: string): SourceDocument {
    return {
      id: row.id,
      url: row.url,
      sourceType: row.source_type,
      fetchedAt: row.fetched_at,
      contentHash: row.content_hash,
      contentType: row.content_type,
      body: bodyOverride ?? row.body ?? '',
      ...(row.r2_key ? { r2Key: row.r2_key } : {}),
      ...(row.byte_size != null ? { byteSize: row.byte_size } : {}),
    };
  }

  async findDocumentByHash(url: string, contentHash: string): Promise<SourceDocument | null> {
    const res = await this.db
      .from('source_documents')
      .select('id, url, source_type, fetched_at, content_hash, content_type, r2_key, byte_size')
      .eq('url', url)
      .eq('content_hash', contentHash)
      .maybeSingle();
    if (res.error) {
      throw dbError(res.error, `Supabase findDocumentByHash failed: ${res.error.message}`);
    }
    return res.data ? this.mapDocumentRow(res.data) : null;
  }

  async getPendingR2Documents(_limit: number): Promise<SourceDocument[]> {
    // Migration 0100 dropped source_documents.body after all rows drained to R2.
    return [];
  }

  async markDocumentOffloaded(id: string, r2Key: string, byteSize: number): Promise<void> {
    const res = await this.db
      .from('source_documents')
      .update({ r2_key: r2Key, byte_size: byteSize })
      .eq('id', id);
    if (res.error) {
      throw dbError(res.error, `Supabase markDocumentOffloaded failed: ${res.error.message}`);
    }
  }

  async putDocument(doc: SourceDocument) {
    const existing = await this.findDocumentByHash(doc.url, doc.contentHash);
    if (existing) {
      return { ...existing, body: doc.body };
    }
    this.check(
      await this.db.from('source_documents').insert({
        id: doc.id,
        url: doc.url,
        source_type: doc.sourceType,
        fetched_at: doc.fetchedAt,
        content_hash: doc.contentHash,
        content_type: doc.contentType,
        r2_key: doc.r2Key ?? null,
        byte_size: doc.byteSize ?? null,
      }),
      'putDocument',
    );
    return doc;
  }

  async getDocument(id: string) {
    const res = await this.db
      .from('source_documents')
      .select('id, url, source_type, fetched_at, content_hash, content_type, r2_key, byte_size')
      .eq('id', id)
      .maybeSingle();
    if (res.error) {
      throw dbError(res.error, `Supabase getDocument failed: ${res.error.message}`);
    }
    return res.data ? this.mapDocumentRow(res.data) : null;
  }

  async addPerformerClaims(claims: PerformerClaim[]) {
    if (claims.length === 0) return;
    this.check(
      await this.db.from('performer_claims').insert(
        claims.map((c) => ({
          id: c.id,
          job_id: c.jobId,
          document_id: c.documentId,
          source_type: c.sourceType,
          source_url: c.sourceUrl,
          name: c.name,
          quoted_span: c.quotedSpan,
          evidence: c.evidence,
          day: c.day ?? null,
          stage: c.stage ?? null,
          start_time: c.startTime ?? null,
          end_time: c.endTime ?? null,
          mbid: c.mbid ?? null,
          billing: c.billing ?? null,
          extractor: c.extractor,
          extractor_version: c.extractorVersion,
          created_at: c.createdAt,
        })),
      ),
      'addPerformerClaims',
    );
  }

  async listPerformerClaims(jobId: string) {
    const data = await this.paginate<any>(
      (from, to) => this.db.from('performer_claims').select('*').eq('job_id', jobId).order('id').range(from, to),
      'listPerformerClaims',
    );
    return data.map(rowToClaim);
  }

  async findExtractedClaims(q: { editionKey: string; documentId: string; extractor: string; extractorVersion: string; excludeJobId: string }) {
    const jobs = this.check(
      await this.db
        .from('lookup_jobs')
        .select('id')
        .eq('edition_key', q.editionKey)
        .neq('id', q.excludeJobId)
        .order('created_at', { ascending: false })
        .limit(20),
      'findExtractedClaims jobs',
    );
    const jobIds = (jobs ?? []).map((j: { id: string }) => j.id);
    if (!jobIds.length) return [];
    const data = await this.paginate<any>(
      (from, to) =>
        this.db
          .from('performer_claims')
          .select('*')
          .in('job_id', jobIds)
          .eq('document_id', q.documentId)
          .eq('extractor', q.extractor)
          .eq('extractor_version', q.extractorVersion)
          .order('id')
          .range(from, to),
      'findExtractedClaims',
    );
    const claims = data.map(rowToClaim);
    // One earlier job's claims, so two cached runs are not added together.
    const first = claims[0]?.jobId;
    return claims.filter((c) => c.jobId === first);
  }

  // Canonical -------------------------------------------------------------

  getSeries(slug: string) {
    return this.seriesRepo.getSeries(slug);
  }

  upsertSeries(s: SeriesRecord) {
    return this.seriesRepo.upsertSeries(s);
  }

  listSeries(opts: { query?: string; brand?: string; limit?: number } = {}): Promise<SeriesSummary[]> {
    return this.seriesRepo.listSeries(opts);
  }

  listSeriesByArtistKey(artistKey: string): Promise<SeriesRecord[]> {
    return this.seriesRepo.listSeriesByArtistKey(artistKey);
  }

  replaceTaxonomyArtistKey(fromKey: string, toKey: string): Promise<TaxonomyArtistKeySnapshot> {
    return this.seriesRepo.replaceTaxonomyArtistKey(fromKey, toKey);
  }

  restoreTaxonomyArtistKeys(snapshot: TaxonomyArtistKeySnapshot): Promise<void> {
    return this.seriesRepo.restoreTaxonomyArtistKeys(snapshot);
  }

  listFestivalSeries(): Promise<SeriesRecord[]> {
    return this.seriesRepo.listFestivalSeries();
  }

  mergeSeries(keepSlug: string, dropSlug: string): Promise<MergeSummary> {
    return this.seriesRepo.mergeSeries(keepSlug, dropSlug);
  }

  private toEdition(row: any, perfs: any[]): Edition {
    return toEdition(row, perfs);
  }

  getEditions(ids: string[]) {
    return this.editionsRepo.getEditions(ids);
  }

  getEditionHeaders(ids: string[]): Promise<EditionHeader[]> {
    return this.editionsRepo.getEditionHeaders(ids);
  }

  getEditionByKey(key: string) {
    return this.editionsRepo.getEditionByKey(key);
  }

  getEdition(id: string) {
    return this.editionsRepo.getEdition(id);
  }

  getEditionHeader(id: string): Promise<EditionHeader | null> {
    return this.editionsRepo.getEditionHeader(id);
  }

  findEditionByOccurrence(startDate: string, venueId: string, subjectKey: string): Promise<Edition | null> {
    return this.editionsRepo.findEditionByOccurrence(startDate, venueId, subjectKey);
  }

  updateEditionHeader(e: EditionHeader) {
    return this.editionsRepo.updateEditionHeader(e);
  }

  upsertEdition(e: Edition) {
    return this.editionsRepo.upsertEdition(e);
  }

  editionLineupFacts(ids: string[]) {
    return this.editionsRepo.editionLineupFacts(ids);
  }

  listEditions(limit: number) {
    return this.editionsRepo.listEditions(limit);
  }

  listEditionHeaders(
    opts?: number | { limit?: number; startDate?: string; seriesSlug?: string; year?: number; status?: CanonicalEditionStatusFilter },
  ): Promise<EditionHeader[]> {
    return this.editionsRepo.listEditionHeaders(opts);
  }

  listActSets(): Promise<ActSetRow[]> {
    return this.editionsRepo.listActSets();
  }

  listEditionArtistRefs(opts: { editionIds?: string[]; artistKey?: string; verifiedOnly?: boolean } = {}): Promise<EditionArtistRef[]> {
    return this.editionsRepo.listEditionArtistRefs(opts);
  }

  suggestEditions(query: string, opts: SuggestEditionOptions) {
    return this.editionsRepo.suggestEditions(query, opts);
  }

  listCanonicalEditionsPage(options: CanonicalEditionPageOptions) {
    return this.editionsRepo.listCanonicalEditionsPage(options);
  }

  stampUnsetWeekend(editionId: string, weekend: number): Promise<number> {
    return this.editionsRepo.stampUnsetWeekend(editionId, weekend);
  }

  // Quota -----------------------------------------------------------------

  async getQuota(key: string) {
    const r = this.check(await this.db.from('quota_ledger').select('*').eq('key', key).maybeSingle(), 'getQuota');
    return r ? { key: r.key, used: r.used, exhaustedUntil: r.exhausted_until ?? undefined } : null;
  }

  async setQuota(u: QuotaUsage) {
    this.check(
      await this.db.from('quota_ledger').upsert({ key: u.key, used: u.used, exhausted_until: u.exhaustedUntil ?? null }),
      'setQuota',
    );
  }

  // Learning --------------------------------------------------------------

  getAliases() {
    return this.artistsRepo.getAliases();
  }

  putAliases(aliases: Record<string, string>) {
    return this.artistsRepo.putAliases(aliases);
  }

  deleteAlias(alias: string) {
    return this.artistsRepo.deleteAlias(alias);
  }

  async getBlocklist(domains: string[]) {
    if (!domains.length) return [];
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db.from('extraction_blocklist').select('*').in('domain', domains).order('domain').order('normalized').range(from, to),
      'getBlocklist',
    );
    return rows.map((r: any): BlocklistEntry => ({ domain: r.domain, normalized: r.normalized, rejections: r.rejections }));
  }

  // One read and one write for the whole list.
  async bumpBlocklist(entries: Array<{ domain: string; normalized: string }>) {
    if (!entries.length) return;
    const counts = new Map<string, { domain: string; normalized: string; rejections: number }>();
    for (const { domain, normalized } of entries) {
      const k = `${domain}\u0000${normalized}`;
      const c = counts.get(k) ?? { domain, normalized, rejections: 0 };
      c.rejections += 1;
      counts.set(k, c);
    }
    const domains = [...new Set(entries.map((e) => e.domain))];
    const normalizedList = [...new Set(entries.map((e) => e.normalized))];
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db
          .from('extraction_blocklist')
          .select('*')
          .in('domain', domains)
          .in('normalized', normalizedList)
          .order('domain')
          .order('normalized')
          .range(from, to),
      'bumpBlocklist lookup',
    );
    for (const r of rows) {
      const c = counts.get(`${r.domain}\u0000${r.normalized}`);
      if (c) c.rejections += r.rejections;
    }
    this.check(await this.db.from('extraction_blocklist').upsert([...counts.values()]), 'bumpBlocklist');
  }

  async getSourceStats() {
    const rows = await this.paginate<any>(
      (from, to) => this.db.from('source_stats').select('*').order('source_type').order('scope').range(from, to),
      'getSourceStats',
    );
    return rows.map(
      (r: any): SourceStat => ({ sourceType: r.source_type, scope: r.scope, accepted: r.accepted, rejected: r.rejected }),
    );
  }

  // One read and one write for the whole list.
  async bumpSourceStats(deltas: SourceStat[]) {
    if (!deltas.length) return;
    const sums = new Map<string, { source_type: SourceType; scope: string; accepted: number; rejected: number }>();
    for (const d of deltas) {
      const k = `${d.sourceType}\u0000${d.scope}`;
      const s = sums.get(k) ?? { source_type: d.sourceType, scope: d.scope, accepted: 0, rejected: 0 };
      s.accepted += d.accepted;
      s.rejected += d.rejected;
      sums.set(k, s);
    }
    const sourceTypes = [...new Set(deltas.map((d) => d.sourceType))];
    const scopes = [...new Set(deltas.map((d) => d.scope))];
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db
          .from('source_stats')
          .select('*')
          .in('source_type', sourceTypes)
          .in('scope', scopes)
          .order('source_type')
          .order('scope')
          .range(from, to),
      'bumpSourceStats lookup',
    );
    for (const r of rows) {
      const s = sums.get(`${r.source_type}\u0000${r.scope}`);
      if (s) {
        s.accepted += r.accepted;
        s.rejected += r.rejected;
      }
    }
    this.check(await this.db.from('source_stats').upsert([...sums.values()]), 'bumpSourceStats');
  }

  async addCorrections(list: Correction[]) {
    if (!list.length) return;
    this.check(
      await this.db.from('corrections').insert(
        list.map((c) => ({
          id: c.id,
          edition_key: c.editionKey,
          kind: c.kind,
          original: c.original ?? null,
          corrected: c.corrected ?? null,
          source_types: c.sourceTypes,
          source_urls: c.sourceUrls,
          created_at: c.createdAt,
        })),
      ),
      'addCorrections',
    );
  }

  async getExamples(domain: string) {
    const rows = this.check(
      await this.db
        .from('extraction_examples')
        .select('*')
        .eq('domain', domain)
        .order('created_at', { ascending: false })
        .limit(MAX_EXAMPLES_PER_DOMAIN),
      'getExamples',
    );
    return (rows ?? []).map(
      (r: any): ExtractionExample => ({ domain: r.domain, excerpt: r.excerpt, names: r.names, createdAt: r.created_at }),
    );
  }

  async addExample(e: ExtractionExample) {
    this.check(
      await this.db
        .from('extraction_examples')
        .insert({ domain: e.domain, excerpt: e.excerpt, names: e.names, created_at: e.createdAt }),
      'addExample',
    );
  }

  // Personal --------------------------------------------------------------

  private eventToRow(event: LoggedEvent) {
    const e = splitEventCity(event);
    return {
      id: e.id,
      input: e.input,
      name: e.name,
      year: e.year ?? null,
      month: e.month ?? null,
      start_date: e.startDate ?? null,
      end_date: e.endDate ?? null,
      venue: e.venue ?? null,
      city: e.city ?? null,
      region: e.region ?? null,
      country: normalizeCountryDisplay(e.country) ?? null,
      sources: e.sources,
      details: e.details,
      lineup_job_id: e.lineupJobId ?? null,
      edition_id: e.editionId ?? null,
      kind: e.kind ?? null,
      format: e.format ?? null,
      series: e.series ?? null,
      series_slug: e.seriesSlug ?? null,
      weekend: e.weekend ?? null,
      attendance: e.attendance ?? null,
      weather: e.weather ?? null,
      days_attended: e.daysAttended,
      companions: e.companions,
      rating: e.rating ?? null,
      ticket_price: e.ticketPrice ?? null,
      // 0077: written only when the event carries the key (a price not in US
      // dollars, or one just set back to US dollars), so other saves work
      // before the migration.
      ...('ticketCurrency' in e ? { ticket_currency: e.ticketCurrency ?? null } : {}),
      notes: e.notes ?? null,
      // Only once linked (0014): an event saved without the entity tables
      // leaves these columns out, so it saves before the migration too.
      ...(e.personIds ? { person_ids: e.personIds } : {}),
      // 0041: written only when set, so a save works before the migration. The database keeps captured once set.
      ...(e.captured ? { captured: e.captured } : {}),
      ...(e.overrides ? { overrides: e.overrides } : {}),
      ...(e.refs
        ? {
            venue_id: e.refs.venueId,
            place_id: e.refs.placeId,
            series_id: e.refs.seriesId,
            companion_ids: e.refs.companionIds,
          }
        : {}),
      created_at: e.createdAt,
      updated_at: e.updatedAt,
    };
  }

  // Rows saved before the state had its own column still read "City, ST".
  private rowToEvent(r: any): LoggedEvent {
    return splitEventCity({
      id: r.id,
      input: r.input ?? '',
      name: r.name,
      year: r.year ?? undefined,
      month: r.month ?? undefined,
      startDate: r.start_date ?? undefined,
      endDate: r.end_date ?? undefined,
      venue: r.venue ?? undefined,
      city: r.city ?? undefined,
      region: r.region ?? undefined,
      country: r.country ?? undefined,
      sources: r.sources ?? {},
      details: r.details ?? { status: 'pending', candidates: [], notes: [] },
      lineupJobId: r.lineup_job_id ?? undefined,
      editionId: r.edition_id ?? undefined,
      seen: r.seen ?? [],
      kind: r.kind ?? undefined,
      format: r.format ?? undefined,
      series: r.series ?? undefined,
      ...(r.series_slug ? { seriesSlug: r.series_slug } : {}),
      weekend: r.weekend ?? undefined,
      attendance: r.attendance ?? undefined,
      weather: r.weather ?? undefined,
      daysAttended: r.days_attended ?? [],
      companions: r.companions ?? [],
      rating: r.rating ?? undefined,
      ticketPrice: r.ticket_price ?? undefined,
      ...(r.ticket_currency ? { ticketCurrency: r.ticket_currency } : {}),
      notes: r.notes ?? undefined,
      personIds: r.person_ids?.length ? r.person_ids : undefined,
      captured: r.captured ?? undefined,
      overrides: r.overrides && Object.keys(r.overrides).length ? r.overrides : undefined,
      refs:
        r.companion_ids != null
          ? { venueId: r.venue_id ?? null, placeId: r.place_id ?? null, seriesId: r.series_id ?? null, companionIds: r.companion_ids }
          : undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      deletedAt: r.deleted_at ?? undefined,
    });
  }

  // A save never touches deleted_at: only delete and restore change it.
  async putEvent(e: LoggedEvent) {
    await this.putEvents([e]);
  }

  async putEvents(list: LoggedEvent[]) {
    if (!list.length) return;
    const before = await this.priorEvents(list.map((e) => e.id));
    // A bulk upsert fills a column one row leaves out with null for that row, and some columns are written only
    // when set (overrides, captured, person_ids, refs). So rows go up in groups that share the same columns.
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const row of list.map((e) => this.stamp(this.eventToRow(e)) as Record<string, unknown>)) {
      const key = Object.keys(row).sort().join(',');
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const rows of groups.values()) this.check(await this.own('logged_events').upsert(rows), 'putEvents');
    // Dual-write normalized logged_event_sets (0093) only for events whose seen[] changed.
    // Metadata-only saves trigger zero logged_event_sets calls.
    const seenChanged = list.filter((e) => {
      const prev = before.get(e.id);
      return prev ? JSON.stringify(prev.seen ?? []) !== JSON.stringify(e.seen ?? []) : (e.seen?.length ?? 0) > 0;
    });
    if (seenChanged.length) await this.syncLoggedEventSets(seenChanged);
    const now = new Date().toISOString();
    await this.writeActivity(
      list.flatMap((e) => {
        const {
          seriesKind: _seriesKind,
          editionSubtitle: _editionSubtitle,
          tourStop: _tourStop,
          fromEmail: _fromEmail,
          dateConfirmed: _dateConfirmed,
          ...cleanAfter
        } = splitEventCity(e);
        return diffEvent(before.get(e.id) ?? null, cleanAfter, isCiphertext);
      }),
      now,
    );
  }

  async getEvent(id: string) {
    const r = this.check(
      await this.mine(this.own('logged_events_full').select('*').eq('id', id).is('deleted_at', null)).maybeSingle(),
      'getEvent',
    );
    return r ? this.rowToEvent(r) : null;
  }

  async listEvents() {
    const rows = await this.paginate<any>(
      (from, to) => this.mine(this.own('logged_events_full').select('*').is('deleted_at', null)).order('id').range(from, to),
      'listEvents',
    );
    return rows.map((r: any) => this.rowToEvent(r));
  }

  // Hybrid read RPC (0098) bundling slim events, grouped sets, edition headers (with series/brands),
  // venue formats, tour siblings, lineup facts, and job summaries (no candidate JSONB) in 1 subrequest.
  async getMemberEventsBundle(): Promise<import('./types').MemberEventsBundle | null> {
    const client = this.scope?.db ?? this.db;
    if (typeof (client as any).rpc !== 'function') return null;
    const res = await client.rpc('get_member_events_bundle', {
      p_user_id: this.scope?.userId ?? null,
    });
    if (res.error) {
      throw dbError(res.error, `Supabase getMemberEventsBundle failed: ${res.error.message}`);
    }
    const raw = res.data as any;
    if (!raw || typeof raw !== 'object') return null;
    const events: LoggedEvent[] = (Array.isArray(raw.events) ? raw.events : []).map((r: any) => ({
      ...this.rowToEvent(r),
      fromEmail: Boolean(r.from_email),
      dateConfirmed: Boolean(r.date_confirmed),
    }));
    const headers: EditionHeader[] = (Array.isArray(raw.headers) ? raw.headers : []).map((r: any) => toEditionHeader(r));
    const venueFormats = new Map<string, VenueFormatInfo>();
    for (const r of Array.isArray(raw.venueFormats) ? raw.venueFormats : []) {
      if (r.default_format || r.setting) {
        venueFormats.set(r.id, {
          id: r.id,
          ...(r.default_format ? { defaultFormat: r.default_format } : {}),
          ...(r.setting ? { setting: r.setting } : {}),
        });
      }
    }
    const tourSiblings = new Map<string, import('./types').TourStopSibling[]>();
    for (const r of Array.isArray(raw.tourSiblings) ? raw.tourSiblings : []) {
      const list = tourSiblings.get(r.series_slug) ?? [];
      list.push({
        id: r.id,
        seriesSlug: r.series_slug,
        ...(r.start_date ? { startDate: r.start_date } : {}),
        ...(r.city ? { city: r.city } : {}),
        ...(r.venue ? { venue: r.venue } : {}),
        ...(r.format ? { format: r.format } : {}),
        ...(r.cancelled === true ? { cancelled: true } : {}),
      });
      tourSiblings.set(r.series_slug, list);
    }
    const byEdition: Record<string, LineupFacts> = {};
    for (const h of headers) byEdition[h.id] = { acts: 0, clashfinder: false };
    for (const f of Array.isArray(raw.lineupFacts) ? raw.lineupFacts : []) {
      byEdition[f.edition_id] = { acts: Number(f.act_count ?? 0), clashfinder: Boolean(f.has_clashfinder) };
    }
    const jobSummaries = (Array.isArray(raw.jobs) ? raw.jobs : []).map((r: any) => ({
      id: r.id,
      ...(r.event_id ? { eventId: r.event_id } : {}),
      status: r.status as LookupJob['status'],
      ...(r.waiting_reason ? { waitingReason: r.waiting_reason } : {}),
      ...(r.next_attempt_at ? { nextAttemptAt: r.next_attempt_at } : {}),
      actCount: Number(r.act_count ?? 0),
    }));
    return { events, headers, venueFormats, tourSiblings, byEdition, jobSummaries };
  }

  // Slim list projection (0091) for GET /api/events. Omits sources/captured/input and trims resolved details.
  // Falls back to listEvents() during the brief deploy window before migration 0091 is applied.
  async listEventSummaries(): Promise<LoggedEvent[]> {
    const rows: any[] = [];
    for (let from = 0; ; from += 1000) {
      const res = await this.mine(this.own('logged_events_slim').select('*')).order('id').range(from, from + 999);
      if (res.error) {
        if (from === 0 && (res.error.code === '42P01' || res.error.code === 'PGRST205' || /logged_events_slim/i.test(res.error.message ?? ''))) {
          return this.listEvents();
        }
        throw dbError(res.error, `Supabase listEventSummaries failed: ${res.error.message}`);
      }
      const page = res.data ?? [];
      rows.push(...page);
      if (page.length < 1000) break;
    }
    return rows.map((r: any) => ({
      ...this.rowToEvent(r),
      fromEmail: Boolean(r.from_email),
      dateConfirmed: Boolean(r.date_confirmed),
    }));
  }

  async latestAutoLinkWatermark(): Promise<{ editionUpdatedAt: string | null; eventUpdatedAt: string | null }> {
    const [edRes, evRes] = await Promise.all([
      this.db.from('event_editions').select('updated_at').order('updated_at', { ascending: false }).limit(1).maybeSingle(),
      this.db.from('logged_events').select('updated_at').is('deleted_at', null).order('updated_at', { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (edRes.error) throw dbError(edRes.error, `Supabase latestAutoLinkWatermark editions failed: ${edRes.error.message}`);
    if (evRes.error) throw dbError(evRes.error, `Supabase latestAutoLinkWatermark events failed: ${evRes.error.message}`);
    return {
      editionUpdatedAt: (edRes.data as any)?.updated_at ?? null,
      eventUpdatedAt: (evRes.data as any)?.updated_at ?? null,
    };
  }

  async listAllActiveEventsByUser(): Promise<Map<string, LoggedEvent[]>> {
    if (this.scope) return new Map();
    const out = new Map<string, LoggedEvent[]>();
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const rows = this.check(
        await this.db
          .from('logged_events_full')
          .select('*')
          .is('deleted_at', null)
          .order('id', { ascending: true })
          .range(from, from + PAGE - 1),
        'listAllActiveEventsByUser',
      );
      for (const r of rows ?? []) {
        const uid = (r as any).user_id as string | null;
        if (!uid) continue;
        const list = out.get(uid) ?? [];
        list.push(this.rowToEvent(r));
        out.set(uid, list);
      }
      if (!rows || rows.length < PAGE) break;
    }
    return out;
  }

  async listPendingResearchEvents(limit = 50): Promise<LoggedEvent[]> {
    const rows = this.check(
      await this.mine(
        this.own('logged_events_full')
          .select('*')
          .is('deleted_at', null)
          .eq('details->>status', 'pending')
          .limit(limit),
      ),
      'listPendingResearchEvents',
    );
    return (rows ?? []).map((r: any) => this.rowToEvent(r));
  }

  // Batched dual-write into public.logged_event_sets (0093). Skips silently during the brief deploy window before 0093 applies.
  private async syncLoggedEventSets(events: LoggedEvent[]) {
    const ids = events.map((e) => e.id);
    const delRes = await this.mine(this.own('logged_event_sets').delete().in('logged_event_id', ids));
    if (delRes.error) {
      if (isMissingRelation(delRes.error, 'logged_event_sets')) return;
      throw dbError(delRes.error, `Supabase syncLoggedEventSets delete failed: ${delRes.error.message}`);
    }
    const usedIds = new Set<string>();
    const rows = events.flatMap((e) =>
      seenToSetRows(e.id, e.seen ?? []).map((r) => {
        let id = r.id;
        while (usedIds.has(id)) id = randomUUID();
        usedIds.add(id);
        return this.stamp(id === r.id ? r : { ...r, id });
      }),
    );
    if (rows.length) {
      this.check(await this.own('logged_event_sets').insert(rows), 'syncLoggedEventSets insert');
    }
  }

  async listSeenArtistNames(): Promise<string[]> {
    const names: string[] = [];
    let useLegacy = false;
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.mine(
        this.own('active_logged_event_sets').select('custom_artist_name').order('id', { ascending: true }),
      ).range(from, from + 999);
      if (error) {
        if (from === 0 && isMissingRelation(error, 'active_logged_event_sets')) {
          useLegacy = true;
          break;
        }
        throw dbError(error, `Supabase listSeenArtistNames failed: ${error.message}`);
      }
      const rows = data ?? [];
      for (const r of rows) {
        if (r && typeof (r as any).custom_artist_name === 'string' && (r as any).custom_artist_name.trim()) {
          names.push((r as any).custom_artist_name.trim());
        }
      }
      if (rows.length < 1000) break;
    }
    if (!useLegacy) return names;
    // Deploy-window fallback before migration 0093 creates active_logged_event_sets.
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.mine(
        this.own('logged_events')
          .select('seen')
          .is('deleted_at', null)
          .order('id', { ascending: true })
      ).range(from, from + 999);
      if (error) throw dbError(error, `Supabase listSeenArtistNames failed: ${error.message}`);
      const rows = data ?? [];
      for (const r of rows) {
        const seen = Array.isArray(r.seen) ? r.seen : [];
        for (const a of seen) {
          if (a && typeof a.name === 'string' && a.name.trim()) names.push(a.name.trim());
        }
      }
      if (rows.length < 1000) break;
    }
    return names;
  }

  // Delete moves the show to Recently deleted. The nightly job erases it after 90 days.
  async deleteEvent(id: string) {
    const now = new Date().toISOString();
    const r = this.check(await this.mine(this.own('logged_events').select('id').eq('id', id).is('deleted_at', null)).maybeSingle(), 'deleteEvent');
    if (!r) return;
    this.check(await this.mine(this.own('logged_events').update({ deleted_at: now }).eq('id', id)), 'deleteEvent');
    await this.writeActivity([{ eventId: id, action: 'delete', field: null, before: null, after: null, sensitive: false }], now);
  }

  async restoreEvent(id: string) {
    const now = new Date().toISOString();
    const r = this.check(await this.mine(this.own('logged_events').select('id').eq('id', id).not('deleted_at', 'is', null)).maybeSingle(), 'restoreEvent');
    if (!r) return false;
    this.check(await this.mine(this.own('logged_events').update({ deleted_at: null }).eq('id', id)), 'restoreEvent');
    await this.writeActivity([{ eventId: id, action: 'restore', field: null, before: null, after: null, sensitive: false }], now);
    return true;
  }

  async eraseDeletedEvent(id: string) {
    const rows = this.check(await this.mine(this.own('logged_events').delete().eq('id', id).not('deleted_at', 'is', null).select('id')), 'eraseDeletedEvent');
    return (rows ?? []).length > 0;
  }

  async emptyTrash() {
    const rows = this.check(await this.mine(this.own('logged_events').delete().not('deleted_at', 'is', null).select('id')), 'emptyTrash');
    return (rows ?? []).length;
  }

  async listDeletedEvents() {
    const rows = await this.paginate<any>(
      (from, to) => this.mine(this.own('logged_events_full').select('*').not('deleted_at', 'is', null)).order('id').range(from, to),
      'listDeletedEvents',
    );
    return rows.map((r: any) => this.rowToEvent(r));
  }

  // Erases Recently deleted shows older than the cutoff. Run by the nightly job, never from a member's scope.
  async purgeDeletedEvents(olderThan: string) {
    if (this.scope) return 0;
    const rows = this.check(await this.own('logged_events').delete().not('deleted_at', 'is', null).lt('deleted_at', olderThan).select('id'), 'purgeDeletedEvents');
    return (rows ?? []).length;
  }

  async listActivity(limit: number): Promise<ActivityEntry[]> {
    const rows = this.check(await this.mine(this.own('activity_log').select('id,event_id,action,field,before_value,after_value,sensitive,created_at').order('created_at', { ascending: false }).limit(limit)), 'listActivity');
    return (rows ?? []).map((r: any) => ({
      id: r.id,
      eventId: r.event_id ?? null,
      action: r.action,
      field: r.field ?? null,
      before: r.before_value ?? null,
      after: r.after_value ?? null,
      sensitive: Boolean(r.sensitive),
      at: r.created_at,
    }));
  }

  async listActivityPage(query: import('./types').ActivityPageQuery): Promise<import('./types').ActivityPageResult> {
    const offset = Math.max(0, query.offset ?? 0);
    const limit = Math.min(Math.max(query.limit || 25, 1), 200);
    const asc = query.sort === 'asc';
    let q = this.mine(
      this.own('activity_log').select('id,event_id,action,field,before_value,after_value,sensitive,created_at', { count: 'exact' }),
    );
    if (query.action) q = q.eq('action', query.action);
    if (query.eventId) q = q.eq('event_id', query.eventId);
    const fq = query.fieldQuery?.trim();
    const ids = (query.eventIds ?? []).filter(Boolean);
    if (fq || ids.length > 0) {
      const clauses: string[] = [];
      if (fq) {
        const safe = fq.replace(/[,()]/g, '');
        if (safe) clauses.push(`field.ilike.%${safe}%`);
      }
      if (ids.length > 0) {
        clauses.push(`event_id.in.(${ids.map((id) => `"${id.replace(/"/g, '')}"`).join(',')})`);
      }
      if (clauses.length > 0) q = q.or(clauses.join(','));
    }
    const res = await q.order('created_at', { ascending: asc }).range(offset, offset + limit - 1);
    const rows = this.check(res, 'listActivityPage') ?? [];
    const total = typeof res.count === 'number' ? res.count : offset + rows.length;
    return {
      activity: rows.map((r: any) => ({
        id: r.id,
        eventId: r.event_id ?? null,
        action: r.action,
        field: r.field ?? null,
        before: r.before_value ?? null,
        after: r.after_value ?? null,
        sensitive: Boolean(r.sensitive),
        at: r.created_at,
      })),
      total,
      hasMore: offset + rows.length < total,
    };
  }

  // Erases Log rows older than the cutoff. Run by the nightly job; a member's scope never erases the Log.
  async purgeActivity(olderThan: string) {
    if (this.scope) return 0;
    const rows = this.check(await this.own('activity_log').delete().lt('created_at', olderThan).select('id'), 'purgeActivity');
    return (rows ?? []).length;
  }

  private async priorEvents(ids: string[]) {
    const out = new Map<string, LoggedEvent>();
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const rows = this.check(
        await this.mine(this.own('logged_events_full').select('*').in('id', chunk).limit(200)),
        'priorEvents',
      );
      for (const r of rows ?? []) out.set((r as any).id as string, this.rowToEvent(r));
    }
    return out;
  }

  // The Log rows for one save or one delete. Field values for sensitive fields are already blank in the draft.
  private async writeActivity(drafts: ActivityDraft[], at: string) {
    if (!drafts.length) return;
    const rows = drafts.map((d) =>
      this.stamp({
        event_id: d.eventId,
        action: d.action,
        field: d.field,
        before_value: d.before ?? null,
        after_value: d.after ?? null,
        sensitive: d.sensitive,
        created_at: at,
      }),
    );
    this.check(await this.own('activity_log').insert(rows), 'activity log');
  }

  // email_imports (0004) is optional: the app starts without it and only
  // email import asks for the migration.
  async listImports() {
    const rows = await this.paginate<any>(
      (from, to) => this.mine(this.own('email_imports').select('data')).order('id').range(from, to),
      'listImports (apply 0004_email_imports.sql)',
    );
    return rows.map((r: any) => r.data as EmailImport);
  }

  async listImportsByEvent(eventId: string): Promise<EmailImport[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.mine(this.own('email_imports').select('data').eq('status', 'added').eq('data->>eventId', eventId)).order('id').range(from, to),
      'listImportsByEvent (apply 0004_email_imports.sql)',
    );
    return rows.map((r: any) => r.data as EmailImport);
  }

  async putImports(rows: EmailImport[]) {
    if (!rows.length) return;
    this.check(
      await this.own('email_imports').upsert(
        rows.map((r) => this.stamp({ id: r.id, key: r.key, status: r.status, start_date: r.startDate ?? null, data: r, updated_at: r.updatedAt })),
      ),
      'putImports (apply 0004_email_imports.sql)',
    );
  }

  // app_settings (0006) is optional too: only "Check email" needs it.
  async getSetting<T>(key: string) {
    if (this.scope) {
      const own = this.check(
        await this.own('user_settings').select('data').eq('user_id', this.scope.userId).eq('key', key).maybeSingle(),
        'getSetting (apply 0017_members_and_user_id.sql)',
      );
      if (own) return (own as any).data as T;
      // The owner's settings from before multi-user live in app_settings.
      if (this.scope.role !== 'owner') return null;
    }
    const row = this.check(
      await this.db.from('app_settings').select('data').eq('key', key).maybeSingle(),
      'getSetting (apply 0006_app_settings.sql)',
    );
    return row ? ((row as any).data as T) : null;
  }

  async putSetting<T>(key: string, data: T) {
    if (data === null || data === undefined) {
      if (this.scope) {
        this.check(
          await this.own('user_settings').delete().eq('user_id', this.scope.userId).eq('key', key),
          'putSetting (apply 0017_members_and_user_id.sql)',
        );
        return;
      }
      this.check(
        await this.db.from('app_settings').delete().eq('key', key),
        'putSetting (apply 0006_app_settings.sql)',
      );
      return;
    }
    if (this.scope) {
      this.check(
        await this.own('user_settings').upsert({ user_id: this.scope.userId, key, data, updated_at: new Date().toISOString() }),
        'putSetting (apply 0017_members_and_user_id.sql)',
      );
      return;
    }
    this.check(
      await this.db.from('app_settings').upsert({ key, data, updated_at: new Date().toISOString() }),
      'putSetting (apply 0006_app_settings.sql)',
    );
  }

  async listUserSettingsByKeys(keys: string[]): Promise<Array<{ userId: string; key: string; data: unknown }>> {
    if (!keys.length) return [];
    const out: Array<{ userId: string; key: string; data: unknown }> = [];
    for (let from = 0; ; from += 1000) {
      const page = this.check(
        await this.db.from('user_settings').select('user_id, key, data').in('key', keys).order('user_id').order('key').range(from, from + 999),
        'listUserSettingsByKeys (apply 0017_members_and_user_id.sql)',
      ) as any[] | null;
      for (const r of page ?? []) out.push({ userId: r.user_id, key: r.key, data: r.data });
      if ((page ?? []).length < 1000) break;
    }
    return out;
  }

  async listPendingResearchUserIds(): Promise<string[]> {
    const rows = this.check(
      await this.db
        .from('logged_events')
        .select('user_id')
        .is('deleted_at', null)
        .eq('details->>status', 'pending')
        .limit(500),
      'listPendingResearchUserIds',
    ) as any[] | null;
    return [...new Set((rows ?? []).map((r: any) => r.user_id).filter((id: unknown): id is string => typeof id === 'string' && id.length > 0))];
  }

  verifiedArtistEditionCounts(): Promise<Map<string, number>> {
    return this.artistsRepo.verifiedArtistEditionCounts();
  }

  getArtist(key: string) {
    return this.artistsRepo.getArtist(key);
  }

  resolveArtistKey(normalized: string): Promise<string | null> {
    return this.artistsRepo.resolveArtistKey(normalized);
  }

  resolveArtistKeys(normalizedNames: string[]): Promise<Map<string, string>> {
    return this.artistsRepo.resolveArtistKeys(normalizedNames);
  }

  getArtists(keys: string[]) {
    return this.artistsRepo.getArtists(keys);
  }

  ensureArtists(list: ArtistIdentity[]) {
    return this.artistsRepo.ensureArtists(list);
  }

  upsertArtist(a: ArtistIdentity) {
    return this.artistsRepo.upsertArtist(a);
  }

  communityCounts(): Promise<Map<string, number> | null> {
    return this.artistsRepo.communityCounts();
  }

  listArtists() {
    return this.artistsRepo.listArtists();
  }

  listArtistNames(): Promise<Array<{ key: string; name: string }>> {
    return this.artistsRepo.listArtistNames();
  }

  listLoggedEditionWeekends(): Promise<Array<{ editionId: string; weekend: number | null }>> {
    return this.editionsRepo.listLoggedEditionWeekends();
  }

  listPerformanceBills(): Promise<Array<{ editionId: string; artistKey: string; stages: string[]; status?: string; slotId?: string }>> {
    return this.editionsRepo.listPerformanceBills();
  }

  async countOpenReviewItems(): Promise<number> {
    const { count, error } = await this.db.from('review_queue').select('id', { count: 'exact', head: true }).eq('status', 'open');
    if (error) throw dbError(error, `Supabase countOpenReviewItems failed: ${error.message}`);
    return count ?? 0;
  }

  async countNeedsReviewCanonicalJobs(): Promise<number> {
    const { count, error } = await this.mine(
      this.own('lookup_jobs').select('id', { count: 'exact', head: true }).is('event_id', null).eq('status', 'needs_review'),
    );
    if (error) throw dbError(error, `Supabase countNeedsReviewCanonicalJobs failed: ${error.message}`);
    return count ?? 0;
  }

  countArtistIdCollisions(): Promise<number> {
    return this.artistsRepo.countArtistIdCollisions();
  }

  listArtistIdCollisions(): Promise<[string, string][]> {
    return this.artistsRepo.listArtistIdCollisions();
  }

  recordArtistIdCollision(artistKey: string, mbid: string) {
    return this.artistsRepo.recordArtistIdCollision(artistKey, mbid);
  }

  listArtistNotSame(): Promise<[string, string][]> {
    return this.artistsRepo.listArtistNotSame();
  }

  addArtistNotSame(pairs: [string, string][]) {
    return this.artistsRepo.addArtistNotSame(pairs);
  }

  deleteArtists(keys: string[]) {
    return this.artistsRepo.deleteArtists(keys);
  }

  getArtistPortrait(artistKey: string): Promise<ArtistPortrait | null> {
    return this.artistsRepo.getArtistPortrait(artistKey);
  }

  getArtistPortraits(artistKeys: string[]): Promise<ArtistPortrait[]> {
    return this.artistsRepo.getArtistPortraits(artistKeys);
  }

  listArtistPortraits(): Promise<ArtistPortrait[]> {
    return this.artistsRepo.listArtistPortraits();
  }

  upsertArtistPortrait(portrait: ArtistPortrait): Promise<void> {
    return this.artistsRepo.upsertArtistPortrait(portrait);
  }

  upsertArtistPortraits(portraits: ArtistPortrait[]): Promise<void> {
    return this.artistsRepo.upsertArtistPortraits(portraits);
  }

  deleteArtistPortrait(artistKey: string): Promise<void> {
    return this.artistsRepo.deleteArtistPortrait(artistKey);
  }

  listPortraitsNeedingLarge(limit: number): Promise<Array<{ artistKey: string; spotifyId: string }>> {
    return this.artistsRepo.listPortraitsNeedingLarge(limit);
  }

  listArtistsNeedingPortraits(limit: number, now: Date = new Date()): Promise<ArtistIdentity[]> {
    return this.artistsRepo.listArtistsNeedingPortraits(limit, now);
  }

  portraitHealthCounts(): Promise<PortraitHealthCounts> {
    return this.artistsRepo.portraitHealthCounts();
  }

  artistPerformances(keys: string[]): Promise<ArtistPerformanceRow[]> {
    return this.artistsRepo.artistPerformances(keys);
  }

  guestPerformances(keys: string[]): Promise<ArtistPerformanceRow[]> {
    return this.artistsRepo.guestPerformances(keys);
  }

  canonicalArtistFingerprint(entry: SqlCanonicalEntry): Promise<string> {
    return this.artistsRepo.canonicalArtistFingerprint(entry);
  }

  applyCanonicalArtistChange(entry: SqlCanonicalEntry, fingerprint: string): Promise<CanonicalApplyResult> {
    return this.artistsRepo.applyCanonicalArtistChange(entry, fingerprint);
  }

  undoCanonicalArtistChange(historyId: string): Promise<CanonicalUndoResult> {
    return this.artistsRepo.undoCanonicalArtistChange(historyId);
  }

  putArtistPerformances(rows: ArtistEditionRow[]) {
    return this.artistsRepo.putArtistPerformances(rows);
  }

  deleteArtistPerformances(rows: Array<{ editionId: string; artistKey: string }>) {
    return this.artistsRepo.deleteArtistPerformances(rows);
  }

  listUnresolvedArtists(limit: number) {
    return this.artistsRepo.listUnresolvedArtists(limit);
  }

  private get memberGenres(): boolean {
    return this.ctx.memberGenres;
  }

  private ownerGenres(): void {
    this.ctx.ownerGenres();
  }

  async listArtistGenres() {
    const shared: ArtistGenres[] = [];
    for (let from = 0; ; from += 1000) {
      const page = (this.check(
        await this.db.from('artist_genres').select('*').order('artist_key').order('source').range(from, from + 999),
        'listArtistGenres (apply 0013_artist_genres.sql)',
      ) ?? []) as any[];
      for (const r of page) shared.push(genresFromRow(r));
      if (page.length < 1000) break;
    }
    if (!this.memberGenres) return shared;
    const own: ArtistGenres[] = [];
    for (let from = 0; ; from += 1000) {
      const page = (this.check(
        await this.mine(this.own('user_artist_genres').select('*')).order('artist_key').range(from, from + 999),
        'listArtistGenres (apply 0020_per_member_entities.sql)',
      ) ?? []) as any[];
      for (const r of page) {
        own.push({ key: r.artist_key, name: r.name, source: 'added', genres: r.genres ?? [], checkedAt: r.updated_at });
      }
      if (page.length < 1000) break;
    }
    return [...shared, ...own];
  }

  async listArtistGenresByKeys(keys: string[]): Promise<ArtistGenres[]> {
    const unique = [...new Set(keys.filter(Boolean))];
    if (!unique.length) return [];
    const shared: ArtistGenres[] = [];
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const page = (this.check(
        await this.db.from('artist_genres').select('*').in('artist_key', chunk).order('artist_key').order('source'),
        'listArtistGenresByKeys (apply 0013_artist_genres.sql)',
      ) ?? []) as any[];
      for (const r of page) shared.push(genresFromRow(r));
    }
    if (!this.memberGenres) return shared;
    const own: ArtistGenres[] = [];
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const page = (this.check(
        await this.mine(this.own('user_artist_genres').select('*').in('artist_key', chunk)).order('artist_key'),
        'listArtistGenresByKeys (apply 0020_per_member_entities.sql)',
      ) ?? []) as any[];
      for (const r of page) {
        own.push({ key: r.artist_key, name: r.name, source: 'added', genres: r.genres ?? [], checkedAt: r.updated_at });
      }
    }
    return [...shared, ...own];
  }

  async writeArtistGenres(rows: GenreWriteRow[], meta: GenreWriteMeta): Promise<GenreChange[]> {
    this.ownerGenres();
    const changes: GenreChange[] = [];
    for (let i = 0; i < rows.length; i += 500) {
      const p_rows = rows.slice(i, i + 500).map((r) => ({ artist_key: r.key, source: r.source, row: r.row ? genresRow(r.row) : null }));
      const { data, error } = await this.db.rpc('artist_genres_write', {
        p_rows,
        p_actor: meta.actor,
        p_reason: meta.reason,
        p_batch: meta.batchId ?? null,
      });
      if (error) throw dbError(error, `Supabase writeArtistGenres failed (apply 0059_canonical_genres.sql): ${error.message}`);
      changes.push(...((data ?? []) as any[]).map(genreChangeFromRow));
    }
    return changes;
  }

  async listGenreChanges(q: GenreChangeQuery): Promise<GenreChange[]> {
    this.ownerGenres();
    let batchId = q.batchId;
    if (q.latestBatchReason !== undefined) {
      const latest = this.check(
        await this.db
          .from('artist_genre_changes')
          .select('batch_id')
          .eq('reason', q.latestBatchReason)
          .is('undone_at', null)
          .not('batch_id', 'is', null)
          .order('at', { ascending: false })
          .limit(1),
        'listGenreChanges (apply 0059_canonical_genres.sql)',
      ) as any[] | null;
      batchId = latest?.[0]?.batch_id;
      if (!batchId) return [];
    }
    const makeQuery = () => {
      let query: any = this.db.from('artist_genre_changes').select('*');
      if (q.key !== undefined) query = query.eq('artist_key', q.key);
      if (batchId !== undefined) query = query.eq('batch_id', batchId);
      if (q.latestBatchReason !== undefined) query = query.eq('reason', q.latestBatchReason).is('undone_at', null);
      return query.order('at', { ascending: false }).order('id', { ascending: true });
    };
    if (q.limit !== undefined) {
      const data = this.check(await makeQuery().limit(q.limit), 'listGenreChanges (apply 0059_canonical_genres.sql)') as any[] | null;
      return (data ?? []).map(genreChangeFromRow);
    }
    const out: GenreChange[] = [];
    for (let from = 0; ; from += 1000) {
      const page = (this.check(await makeQuery().range(from, from + 999), 'listGenreChanges (apply 0059_canonical_genres.sql)') ?? []) as any[];
      for (const r of page) out.push(genreChangeFromRow(r));
      if (page.length < 1000) break;
    }
    return out;
  }

  // The log is append-only: only undone_at may be set, once, so rows already undone are skipped.
  async markGenreChangesUndone(ids: string[], at: string): Promise<void> {
    this.ownerGenres();
    for (let i = 0; i < ids.length; i += 200) {
      this.check(
        await this.db.from('artist_genre_changes').update({ undone_at: at }).in('id', ids.slice(i, i + 200)).is('undone_at', null),
        'markGenreChangesUndone (apply 0059_canonical_genres.sql)',
      );
    }
  }

  async listSeenActNames(): Promise<Array<{ key: string; name: string }>> {
    this.ownerGenres();
    const out: Array<{ key: string; name: string }> = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.db.rpc('seen_act_names').order('artist_key').range(from, from + 999);
      if (error) throw dbError(error, `Supabase listSeenActNames failed (apply 0059_canonical_genres.sql): ${error.message}`);
      const page = (data ?? []) as any[];
      for (const r of page) out.push({ key: String(r.artist_key), name: String(r.name) });
      if (page.length < 1000) break;
    }
    return out;
  }

  runArtistCleanup(
    rows: ArtistCleanupRow[],
    opts: { dryRun: boolean; actor: string; reason: string },
  ): Promise<ArtistCleanupReport> {
    return this.artistsRepo.runArtistCleanup(rows, opts);
  }

  // Genre vocabulary (0060). Every scope reads it through the service client: it holds no personal fields.
  private async vocabRows(table: string): Promise<any[]> {
    const out: any[] = [];
    for (let from = 0; ; from += 1000) {
      const rows = (this.check(await this.db.from(table).select('*').range(from, from + 999), 'getGenreVocabulary (apply 0060_genre_vocabulary.sql)') ?? []) as any[];
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }

  async getGenreVocabulary(): Promise<GenreVocabulary> {
    const [genres, aliases, relations] = await Promise.all([
      this.vocabRows('genres'),
      this.vocabRows('genre_aliases'),
      this.vocabRows('genre_relations'),
    ]);
    const byKey = new Map<string, VocabGenre>();
    for (const g of [...genres].sort((a, b) => cmp(a.key, b.key))) {
      byKey.set(g.key, { key: g.key, name: g.name, ...vocabTaxonomyFromRow(g), aliases: [], umbrellas: [] });
    }
    for (const a of [...aliases].sort((x, y) => cmp(x.alias_key, y.alias_key))) byKey.get(a.genre_key)?.aliases.push({ key: a.alias_key, alias: a.alias });
    for (const u of [...relations].filter((x) => x.type === 'umbrella').sort((x, y) => cmp(x.target_key, y.target_key))) {
      byKey.get(u.source_key)?.umbrellas.push(u.target_key);
    }
    // Outgoing non-umbrella links only, attached to their source genre. A genre with none has no relations key.
    const linked = new Map<string, GenreRelation[]>();
    for (const r of [...relations].filter((x) => x.type !== 'umbrella').sort((x, y) => cmp(x.target_key, y.target_key) || cmp(x.type, y.type))) {
      const list = linked.get(r.source_key) ?? [];
      list.push({ target: r.target_key, type: r.type, weight: Number(r.weight), origin: r.origin });
      linked.set(r.source_key, list);
    }
    for (const [key, list] of linked) {
      const g = byKey.get(key);
      if (g) g.relations = list;
    }
    return { genres: [...byKey.values()] };
  }

  async writeGenreVocabulary(after: GenreVocabWriteRow[], meta: GenreVocabWriteMeta): Promise<GenreVocabChange> {
    this.ownerGenres();
    const p_after = after.map((r) => ({
      key: r.key,
      image: r.image ? vocabImageForWrite(r.image) : null,
    }));
    const { data, error } = await this.db.rpc('genre_vocabulary_write', {
      p_after,
      p_operation: meta.operation,
      p_actor: meta.actor,
      p_reason: meta.reason,
      p_summary: meta.summary,
    });
    if (error) throw dbError(error, `Supabase writeGenreVocabulary failed (apply 0060_genre_vocabulary.sql): ${error.message}`);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new Error('Supabase writeGenreVocabulary returned no change.');
    return vocabChangeFromRow(row);
  }

  async listGenreVocabChanges(q: GenreVocabChangeQuery): Promise<GenreVocabChange[]> {
    this.ownerGenres();
    const makeQuery = () => {
      let query: any = this.db.from('genre_changes').select('*');
      if (q.id !== undefined) query = query.eq('id', q.id);
      return query.order('at', { ascending: false }).order('id', { ascending: true });
    };
    if (q.limit !== undefined) {
      const data = this.check(await makeQuery().limit(q.limit), 'listGenreVocabChanges (apply 0060_genre_vocabulary.sql)') as any[] | null;
      return (data ?? []).map(vocabChangeFromRow);
    }
    const data = await this.paginate<any>(
      (from, to) => makeQuery().range(from, to),
      'listGenreVocabChanges (apply 0060_genre_vocabulary.sql)',
    );
    return data.map(vocabChangeFromRow);
  }

  // The log is append-only: only undone_at may be set, once, so rows already undone are skipped.
  async markGenreVocabChangesUndone(ids: string[], at: string): Promise<void> {
    this.ownerGenres();
    for (let i = 0; i < ids.length; i += 200) {
      this.check(
        await this.db.from('genre_changes').update({ undone_at: at }).in('id', ids.slice(i, i + 200)).is('undone_at', null),
        'markGenreVocabChangesUndone (apply 0060_genre_vocabulary.sql)',
      );
    }
  }

  // Artist orbits (0064). The RPCs run with the service key. Without migration 0064 the call fails with
  // PGRST202 or 42883, which the genre routes answer with no orbits.
  async listArtistOrbits(): Promise<ArtistOrbit[]> {
    const { data, error } = await this.db.rpc('artist_orbits_images', { ids: null });
    if (error) throw orbitRpcError('listArtistOrbits', error);
    return ((data ?? []) as any[]).map(orbitFromImage);
  }

  async writeArtistOrbits(next: ArtistOrbit[], replaceIds: string[], meta: ArtistOrbitMeta): Promise<ArtistOrbitChange> {
    this.ownerGenres();
    const { data, error } = await this.db.rpc('artist_orbits_write', {
      next,
      replace_ids: replaceIds,
      actor: meta.actor,
      reason: meta.reason,
    });
    if (error) throw orbitRpcError('writeArtistOrbits', error);
    return this.orbitChangeById(data as string);
  }

  async listOrbitChanges(q: { limit: number }): Promise<ArtistOrbitChange[]> {
    this.ownerGenres();
    const { data, error } = await this.db.from('artist_orbit_changes').select('*').order('at', { ascending: false }).limit(q.limit);
    if (error) throw orbitRpcError('listOrbitChanges', error);
    return ((data ?? []) as any[]).map(orbitChangeFromRow);
  }

  async undoOrbitChange(id: string, actor: string): Promise<ArtistOrbitChange> {
    this.ownerGenres();
    const { data, error } = await this.db.rpc('artist_orbits_undo', { change_id: id, actor });
    if (error) throw orbitRpcError('undoOrbitChange', error);
    return this.orbitChangeById(data as string);
  }

  private async orbitChangeById(id: string): Promise<ArtistOrbitChange> {
    const { data, error } = await this.db.from('artist_orbit_changes').select('*').eq('id', id).single();
    if (error) throw orbitRpcError('orbit change', error);
    return orbitChangeFromRow(data);
  }

  // Entities (0020 / 0090) -----------------------------------------------

  // Personal entity records always live in user_entities* (legacy single-tenant
  // entities* tables were retired in migration 0090). Shared catalog organizations
  // live in public.organizations.
  private ent(shared: string) {
    return this.own(`user_${shared}`);
  }

  private isMissingOrganizationsTable(error: { code?: string; message?: string } | null | undefined): boolean {
    if (!error) return false;
    return error.code === '42P01' || error.code === 'PGRST205' || /relation .*organizations.* does not exist/i.test(error.message ?? '');
  }

  private async ensureOwnerStamp(): Promise<string | null> {
    if (this.scope) return this.scope.userId;
    return await this.ownerUserId();
  }

  private async stampPersonal<T extends Record<string, unknown>>(row: T): Promise<T> {
    if (this.scope) return this.stamp(row) as T;
    const ownerId = await this.ensureOwnerStamp();
    return (ownerId ? { ...row, user_id: ownerId } : row) as T;
  }

  private applyOwner<T>(q: T, ownerId: string | null): T {
    if (this.scope) return this.mine(q);
    return ownerId && typeof (q as any)?.eq === 'function' ? (q as any).eq('user_id', ownerId) : q;
  }

  // Every row of a table, a page at a time (PostgREST returns 1000 at most).
  private async all(shared: string, what: string, kind?: EntityKind): Promise<any[]> {
    const ownerId = await this.ensureOwnerStamp();
    const out: any[] = [];
    for (let from = 0; ; from += 1000) {
      const q = this.applyOwner(this.ent(shared).select('*'), ownerId);
      const rows = this.check(await (kind ? q.eq('kind', kind) : q).range(from, from + 999), what) ?? [];
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }

  private async allOrganizations(): Promise<any[]> {
    const out: any[] = [];
    for (let from = 0; ; from += 1000) {
      const res = await this.db.from('organizations').select('*').order('id').range(from, from + 999);
      if (res.error) {
        if (this.isMissingOrganizationsTable(res.error)) {
          return this.all('entities', 'listEntities', 'organization');
        }
        throw dbError(res.error, `Supabase listOrganizations failed: ${res.error.message}`);
      }
      const rows = res.data ?? [];
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }

  // An alias in user_entity_aliases is stored in companion_token.
  private get aliasCol() {
    return 'companion_token';
  }

  private orgFromRow(r: any): Entity {
    return {
      id: r.id,
      kind: 'organization',
      name: r.name,
      nameNormalized: r.name_normalized,
      attrs: r.attrs ?? {},
      mergedIntoId: r.merged_into_id ?? undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private orgRow(e: Entity, aliases?: string[]) {
    return {
      id: e.id,
      name: e.name,
      name_normalized: e.nameNormalized,
      ...(aliases !== undefined ? { aliases } : {}),
      attrs: e.attrs ?? {},
      merged_into_id: e.mergedIntoId ?? null,
      created_at: e.createdAt,
      updated_at: e.updatedAt,
    };
  }

  private entityFromRow(r: any): Entity {
    return {
      id: r.id,
      kind: r.kind,
      name: r.name,
      nameNormalized: r.name_normalized,
      ...(r.name_encrypted ? { nameEncrypted: r.name_encrypted } : {}),
      attrs: r.attrs ?? {},
      mergedIntoId: r.merged_into_id ?? undefined,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private entityRow(e: Entity) {
    return this.stamp({
      id: e.id,
      kind: e.kind,
      name: e.name,
      name_normalized: e.nameNormalized,
      name_encrypted: e.nameEncrypted ?? null,
      attrs: e.attrs,
      merged_into_id: e.mergedIntoId ?? null,
      created_at: e.createdAt,
      updated_at: e.updatedAt,
    });
  }

  private aliasRow(a: EntityAlias) {
    return this.stamp({ entity_id: a.entityId, kind: a.kind, [this.aliasCol]: a.aliasNormalized });
  }

  private get entityConflict() {
    return 'user_id,id';
  }

  async listEntities(opts: { kind?: EntityKind } = {}) {
    if (opts.kind === 'organization') {
      const rows = await this.allOrganizations();
      return rows.map((r) => (r.kind ? this.entityFromRow(r) : this.orgFromRow(r)));
    }
    if (opts.kind) {
      return (await this.all('entities', 'listEntities', opts.kind)).map((r) => this.entityFromRow(r));
    }
    const [personalRows, orgRows] = await Promise.all([
      this.all('entities', 'listEntities'),
      this.allOrganizations(),
    ]);
    const byId = new Map<string, Entity>();
    for (const r of orgRows) {
      const e = r.kind ? this.entityFromRow(r) : this.orgFromRow(r);
      byId.set(e.id, e);
    }
    for (const r of personalRows) {
      const e = this.entityFromRow(r);
      if (!byId.has(e.id)) byId.set(e.id, e);
    }
    return [...byId.values()];
  }

  async putArtistGenres(rows: ArtistGenres[]) {
    if (this.memberGenres) {
      // 'you' is still accepted from callers that have not moved to 'added'.
      if (rows.some((r) => r.source !== 'added' && r.source !== 'you')) throw new Error('A member can only keep genres they set themselves.');
      const chunk = rows.map((r) => this.stamp({ artist_key: r.key, name: r.name, genres: r.genres, updated_at: r.checkedAt }));
      if (chunk.length) this.check(await this.own('user_artist_genres').upsert(chunk, { onConflict: 'user_id,artist_key' }), 'putArtistGenres (apply 0020_per_member_entities.sql)');
      return;
    }
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500).map((r) => ({ artist_key: r.key, source: r.source, ...genresRow(r) }));
      if (chunk.length) this.check(await this.db.from('artist_genres').upsert(chunk), 'putArtistGenres (apply 0013_artist_genres.sql)');
    }
  }

  async deleteArtistGenres(key: string, source: ArtistGenres['source']) {
    if (this.memberGenres) {
      if (source === 'added' || source === 'you') this.check(await this.mine(this.own('user_artist_genres').delete().eq('artist_key', key)), 'deleteArtistGenres');
      return;
    }
    this.check(
      await this.db.from('artist_genres').delete().eq('artist_key', key).eq('source', source),
      'deleteArtistGenres (apply 0013_artist_genres.sql)',
    );
  }

  // Shared organizations live in public.organizations; personal records live in user_entities.
  async addEntities(list: Entity[]) {
    const unique = [...new Map(list.map((e) => [e.id, e])).values()];
    const orgs = unique.filter((e) => e.kind === 'organization');
    const personal = unique.filter((e) => e.kind !== 'organization');
    if (orgs.length) {
      if (this.scope && this.scope.role !== 'owner') throw new Error('Only the owner manages organizations.');
      const res = await this.db.from('organizations').upsert(orgs.map((e) => this.orgRow(e)), { onConflict: 'id', ignoreDuplicates: true });
      if (res.error) {
        if (this.isMissingOrganizationsTable(res.error)) {
          const fallback = await Promise.all(orgs.map((e) => this.stampPersonal(this.entityRow(e))));
          this.check(await this.ent('entities').upsert(fallback, { onConflict: this.entityConflict, ignoreDuplicates: true }), 'addEntities');
        } else {
          throw dbError(res.error, `Supabase addEntities (organizations) failed: ${res.error.message}`);
        }
      }
    }
    if (personal.length) {
      const rows = await Promise.all(personal.map((e) => this.stampPersonal(this.entityRow(e))));
      this.check(await this.ent('entities').upsert(rows, { onConflict: this.entityConflict, ignoreDuplicates: true }), 'addEntities');
    }
  }

  private orgAliasesFromRows(rows: any[]): EntityAlias[] {
    const out: EntityAlias[] = [];
    for (const r of rows) {
      if (Array.isArray(r.aliases)) {
        for (const a of r.aliases) {
          if (typeof a === 'string' && a.trim()) {
            out.push({ entityId: r.id, kind: 'organization', aliasNormalized: a });
          }
        }
      }
    }
    return out;
  }

  private async allOrganizationAliases(): Promise<{ data: any[]; error: any }> {
    const out: any[] = [];
    for (let from = 0; ; from += 1000) {
      const res = await this.db.from('organizations').select('id, aliases').order('id').range(from, from + 999);
      if (res.error) return { data: [], error: res.error };
      const rows = res.data ?? [];
      out.push(...rows);
      if (rows.length < 1000) return { data: out, error: null };
    }
  }

  async listEntityAliases(opts: { kind?: EntityKind } = {}) {
    if (opts.kind === 'organization') {
      const res = await this.allOrganizationAliases();
      if (res.error) {
        if (this.isMissingOrganizationsTable(res.error)) {
          return (await this.all('entity_aliases', 'listEntityAliases', 'organization')).map(
            (r): EntityAlias => ({ entityId: r.entity_id, kind: r.kind, aliasNormalized: r[this.aliasCol] }),
          );
        }
        throw dbError(res.error, `Supabase listEntityAliases (organizations) failed: ${res.error.message}`);
      }
      return this.orgAliasesFromRows(res.data ?? []);
    }
    if (opts.kind) {
      return (await this.all('entity_aliases', 'listEntityAliases', opts.kind)).map(
        (r): EntityAlias => ({ entityId: r.entity_id, kind: r.kind, aliasNormalized: r[this.aliasCol] }),
      );
    }
    const [personalRows, orgRes] = await Promise.all([
      this.all('entity_aliases', 'listEntityAliases'),
      this.allOrganizationAliases(),
    ]);
    const out = personalRows.map(
      (r): EntityAlias => ({ entityId: r.entity_id, kind: r.kind, aliasNormalized: r[this.aliasCol] }),
    );
    if (!orgRes.error) {
      out.push(...this.orgAliasesFromRows(orgRes.data ?? []));
    } else if (!this.isMissingOrganizationsTable(orgRes.error)) {
      throw dbError(orgRes.error, `Supabase listEntityAliases (organizations) failed: ${orgRes.error.message}`);
    }
    return out;
  }

  // unique (kind, alias) rejects an alias another record holds.
  async addEntityAliases(list: EntityAlias[]) {
    const unique = [...new Map(list.map((a) => [`${a.kind}\u0000${a.aliasNormalized}`, a])).values()];
    const orgAliases = unique.filter((a) => a.kind === 'organization');
    const personalAliases = unique.filter((a) => a.kind !== 'organization');
    if (orgAliases.length) {
      if (this.scope && this.scope.role !== 'owner') throw new Error('Only the owner manages organizations.');
      const byOrg = new Map<string, string[]>();
      for (const a of orgAliases) byOrg.set(a.entityId, [...(byOrg.get(a.entityId) ?? []), a.aliasNormalized]);
      for (const [orgId, add] of byOrg) {
        const cur = await this.db.from('organizations').select('aliases').eq('id', orgId).maybeSingle();
        if (cur.error) {
          if (this.isMissingOrganizationsTable(cur.error)) {
            const rows = await Promise.all(orgAliases.map((a) => this.stampPersonal(this.aliasRow(a))));
            this.check(await this.ent('entity_aliases').insert(rows), 'addEntityAliases');
            break;
          }
          throw dbError(cur.error, `Supabase addEntityAliases (organizations) failed: ${cur.error.message}`);
        }
        const merged = [...new Set([...((cur.data?.aliases as string[] | undefined) ?? []), ...add])];
        this.check(await this.db.from('organizations').update({ aliases: merged, updated_at: new Date().toISOString() }).eq('id', orgId), 'addEntityAliases (organizations)');
      }
    }
    if (personalAliases.length) {
      const existing = new Map((await this.listEntityAliases()).filter((a) => a.kind !== 'organization').map((a) => [`${a.kind}\u0000${a.aliasNormalized}`, a.entityId]));
      const fresh = personalAliases.filter((a) => {
        const held = existing.get(`${a.kind}\u0000${a.aliasNormalized}`);
        if (held && held !== a.entityId) throw new Error(`Supabase addEntityAliases failed: the ${a.kind} alias "${a.aliasNormalized}" already belongs to another record.`);
        return !held;
      });
      if (fresh.length) {
        const rows = await Promise.all(fresh.map((a) => this.stampPersonal(this.aliasRow(a))));
        this.check(await this.ent('entity_aliases').insert(rows), 'addEntityAliases');
      }
    }
  }

  async listEntityLinks() {
    return (await this.all('entity_links', 'listEntityLinks')).map(
      (r): EntityLink => ({ fromId: r.from_id, toId: r.to_id, role: r.role, createdAt: r.created_at }),
    );
  }

  // Postgres checks the ends exist and differ; which kinds may link how is
  // checked here, as in the file store.
  async addEntityLinks(list: EntityLink[]) {
    if (!list.length) return;
    const ids = [...new Set(list.flatMap((l) => [l.fromId, l.toId]))];
    const ownerId = await this.ensureOwnerStamp();
    const byId = new Map<string, Entity>();
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const rows = this.check(await this.applyOwner(this.ent('entities').select('*').in('id', chunk).limit(200), ownerId), 'addEntityLinks') ?? [];
      for (const r of rows as any[]) byId.set(r.id, this.entityFromRow(r));
    }
    const missingIds = ids.filter((id) => !byId.has(id));
    for (let i = 0; i < missingIds.length; i += 200) {
      const chunk = missingIds.slice(i, i + 200);
      const orgRes = await this.db.from('organizations').select('*').in('id', chunk).limit(200);
      if (!orgRes.error) {
        for (const r of orgRes.data ?? []) byId.set(r.id, this.orgFromRow(r));
      }
    }
    checkLinks(byId, list);
    const linkRows = await Promise.all(
      list.map((l) => this.stampPersonal({ from_id: l.fromId, to_id: l.toId, role: l.role, created_at: l.createdAt })),
    );
    this.check(
      await this.ent('entity_links').upsert(linkRows, { onConflict: 'user_id,from_id,to_id,role', ignoreDuplicates: true }),
      'addEntityLinks',
    );
  }

  // Merge targets first, so a record is never written merged into one
  // that is not there yet.
  async putEntities(list: Entity[]) {
    if (!list.length) return;
    const sorted = [...list].sort((a, b) => Number(Boolean(a.mergedIntoId)) - Number(Boolean(b.mergedIntoId)));
    const orgs = sorted.filter((e) => e.kind === 'organization');
    const personal = sorted.filter((e) => e.kind !== 'organization');
    if (orgs.length) {
      if (this.scope && this.scope.role !== 'owner') throw new Error('Only the owner manages organizations.');
      const res = await this.db.from('organizations').upsert(orgs.map((e) => this.orgRow(e)), { onConflict: 'id' });
      if (res.error) {
        if (this.isMissingOrganizationsTable(res.error)) {
          const fallback = await Promise.all(orgs.map((e) => this.stampPersonal(this.entityRow(e))));
          this.check(await this.ent('entities').upsert(fallback, { onConflict: this.entityConflict }), 'putEntities');
        } else {
          throw dbError(res.error, `Supabase putEntities (organizations) failed: ${res.error.message}`);
        }
      }
    }
    if (personal.length) {
      const rows = await Promise.all(personal.map((e) => this.stampPersonal(this.entityRow(e))));
      this.check(await this.ent('entities').upsert(rows, { onConflict: this.entityConflict }), 'putEntities');
    }
  }

  // Not one transaction: the delete and the insert are two requests. The
  // history entry written before them holds what to put back.
  async replaceEntityAliases(entityIds: string[], aliases: EntityAlias[]) {
    const orgIdSet = new Set<string>();
    for (let i = 0; i < entityIds.length; i += 200) {
      const chunk = entityIds.slice(i, i + 200);
      const orgRes = await this.db.from('organizations').select('id').in('id', chunk).limit(200);
      if (!orgRes.error) {
        for (const r of orgRes.data ?? []) orgIdSet.add((r as any).id as string);
      }
    }
    const orgEntityIds = entityIds.filter((id) => orgIdSet.has(id));
    const personalEntityIds = entityIds.filter((id) => !orgIdSet.has(id));
    const uniqueAliases = [...new Map(aliases.map((a) => [`${a.kind}\u0000${a.aliasNormalized}`, a])).values()];
    if (orgEntityIds.length && (!this.scope || this.scope.role === 'owner')) {
      const byOrg = new Map<string, string[]>();
      for (const id of orgEntityIds) byOrg.set(id, []);
      for (const a of uniqueAliases) {
        if (a.kind === 'organization' && orgIdSet.has(a.entityId)) {
          byOrg.set(a.entityId, [...(byOrg.get(a.entityId) ?? []), a.aliasNormalized]);
        }
      }
      for (const [orgId, list] of byOrg) {
        this.check(await this.db.from('organizations').update({ aliases: list, updated_at: new Date().toISOString() }).eq('id', orgId), 'replaceEntityAliases (organizations)');
      }
    }
    if (personalEntityIds.length) {
      const ownerId = await this.ensureOwnerStamp();
      this.check(await this.applyOwner(this.ent('entity_aliases').delete().in('entity_id', personalEntityIds), ownerId), 'replaceEntityAliases');
    }
    const personalAliases = uniqueAliases.filter((a) => a.kind !== 'organization');
    if (personalAliases.length) {
      const rows = await Promise.all(personalAliases.map((a) => this.stampPersonal(this.aliasRow(a))));
      this.check(await this.ent('entity_aliases').insert(rows), 'replaceEntityAliases');
    }
  }

  async replaceEntityLinks(entityIds: string[], links: EntityLink[]) {
    if (entityIds.length) {
      if (!entityIds.every((id) => /^[A-Za-z0-9_-]+$/.test(id))) throw new Error('Invalid entity id');
      const ids = entityIds.join(',');
      const ownerId = await this.ensureOwnerStamp();
      this.check(await this.applyOwner(this.ent('entity_links').delete().or(`from_id.in.(${ids}),to_id.in.(${ids})`), ownerId), 'replaceEntityLinks');
    }
    await this.addEntityLinks(links);
  }

  async deleteEntities(ids: string[]) {
    if (!ids.length) return;
    if (!this.scope) throw new Error('Records are only deleted from a member\'s own tables.');
    // Their aliases and links go with them (on delete cascade, 0020).
    this.check(await this.mine(this.ent('entities').delete().in('id', ids)), 'deleteEntities');
  }

  async deleteEntityHistory(ids: string[]) {
    if (ids.length) {
      const ownerId = await this.ensureOwnerStamp();
      this.check(await this.applyOwner(this.ent('entity_history').delete().in('id', ids), ownerId), 'deleteEntityHistory');
    }
  }

  async putEntityHistory(h: HistoryEntry) {
    const row = await this.stampPersonal({ id: h.id, operation: h.operation, manifest: h, created_at: h.createdAt, undone_at: h.undoneAt ?? null });
    this.check(
      await this.ent('entity_history').upsert(row, { onConflict: this.entityConflict }),
      'putEntityHistory',
    );
  }

  async getEntityHistory(id: string) {
    const ownerId = await this.ensureOwnerStamp();
    const r = this.check(await this.applyOwner(this.ent('entity_history').select('manifest').eq('id', id), ownerId).maybeSingle(), 'getEntityHistory');
    return r ? ((r as any).manifest as HistoryEntry) : null;
  }

  async listEntityHistory(limit: number) {
    const ownerId = await this.ensureOwnerStamp();
    const rows = this.check(
      await this.applyOwner(this.ent('entity_history').select('manifest'), ownerId).order('created_at', { ascending: false }).limit(limit),
      'listEntityHistory',
    );
    return (rows ?? []).map((r: any) => r.manifest as HistoryEntry);
  }

  // Canonical operations only, newest first. The operation filter and the keyset condition are
  // part of the same query as the limit, so the page is filled from canonical rows only. Named columns only.
  async listCanonicalHistoryPage(options: CanonicalHistoryPageOptions = {}): Promise<CanonicalHistoryPage> {
    const limit = normalizeCanonicalHistoryLimit(options.limit);
    const cursor = options.cursor == null ? null : decodeCanonicalHistoryCursor(options.cursor);
    const ownerId = await this.ensureOwnerStamp();
    let query: any = this.applyOwner(this.ent('entity_history').select('id, operation, created_at, undone_at, manifest'), ownerId)
      .in('operation', [...CANONICAL_OPERATIONS])
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });
    if (cursor) {
      // Strictly older than (created_at, id): the cursor's values passed the fixed-character checks in decodeCanonicalHistoryCursor.
      query = query.or(`created_at.lt.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.lt.${cursor.id})`);
    }
    const rows = this.check(await query.limit(limit + 1), 'listCanonicalHistoryPage') ?? [];
    const list = rows as Array<{ id: string; operation: string; created_at: string; undone_at: string | null; manifest: unknown }>;
    const entries: CanonicalHistoryEntry[] = list.slice(0, limit).map((r) => {
      if (!isCanonicalOperation(r.operation)) throw new Error(`Supabase listCanonicalHistoryPage returned a non-canonical operation: ${r.operation}`);
      return {
        id: r.id,
        operation: r.operation,
        createdAt: r.created_at,
        ...(r.undone_at ? { undoneAt: r.undone_at } : {}),
        manifest: r.manifest,
      };
    });
    const last = entries[entries.length - 1];
    return {
      entries,
      nextCursor: list.length > limit && last ? encodeCanonicalHistoryCursor({ createdAt: last.createdAt, id: last.id }) : null,
    };
  }

  // Production response caching runs in Cloudflare R2 via withR2ResponseCache().
  // The legacy Postgres source_response_cache table was retired in migration 0089.
  async getCachedResponse(_key: string, _now: Date) {
    return null;
  }

  async putCachedResponse(_e: CachedResponse) {
    // No-op: R2 wrapper handles caching in production.
  }

  async purgeCachedResponses(_olderThan: string): Promise<number> {
    return 0;
  }

  // share_links (0015) is optional: only the share page needs it.
  async listShareLinks() {
    const rows = await this.paginate<any>(
      (from, to) => this.mine(this.own('share_links').select('*')).order('id').range(from, to),
      'listShareLinks (apply 0015_share_links.sql)',
    );
    return rows.map(rowToShareLink);
  }

  async getShareLinkByHash(codeHash: string) {
    const r = this.check(
      await this.mine(this.own('share_links').select('*').eq('code_hash', codeHash)).maybeSingle(),
      'getShareLinkByHash (apply 0015_share_links.sql)',
    );
    return r ? rowToShareLink(r) : null;
  }

  async putShareLink(l: ShareLink) {
    this.check(
      await this.own('share_links').upsert(
        this.stamp({
          id: l.id,
          code_hash: l.codeHash,
          settings: l.settings,
          created_at: l.createdAt,
          revoked_at: l.revokedAt ?? null,
          ...(l.userId ? { user_id: l.userId } : {}),
        }),
      ),
      'putShareLink (apply 0015_share_links.sql)',
    );
  }

  // Only the named columns are read, so private fields never leave the
  // database for the share page.
  async listShareEvents() {
    const rows = await this.paginate<any>(
      (from, to) => this.mine(this.own('logged_events_full').select(SHARE_EVENT_COLUMNS.join(',')).is('deleted_at', null)).order('id').range(from, to),
      'listShareEvents',
    );
    return rows.map((r: any) => this.rowToEvent(r));
  }

  // AI call log (0038). Server-side only (service role), so the unscoped client is used. One insert per call.
  async addAiCall(r: AiCallRow): Promise<void> {
    this.check(
      await this.db.from('ai_calls').insert({
        id: r.id,
        created_at: r.createdAt,
        feature: r.feature,
        job_id: r.jobId,
        event_id: r.eventId,
        user_id: r.userId,
        provider: r.provider,
        model: r.model,
        source_document_id: r.sourceDocumentId,
        input_chars: r.inputChars,
        input_tokens: r.inputTokens,
        output_tokens: r.outputTokens,
        est_cost_usd: r.estCostUsd,
        duration_ms: r.durationMs,
        outcome: r.outcome,
        error_code: r.errorCode,
        guard_reason: r.guardReason,
        names_returned: r.namesReturned,
        names_verbatim: r.namesVerbatim,
        names_rejected: r.namesRejected,
      }),
      'addAiCall (apply 0038_ai_calls.sql)',
    );
  }

  // Guard and settle in one database call each (0040_reader_rpcs.sql). Service client only, never the member's.
  // Errors throw; src/server/reader/guard.ts turns them into a parked job (guard_unavailable), never a fallback.
  async readerPreflight(args: Record<string, unknown>): Promise<PreflightReply> {
    const { data, error } = await this.db.rpc('reader_preflight', { p_args: args });
    if (error) throw dbError(error, `readerPreflight (apply 0040_reader_rpcs.sql): ${error.message}`);
    return data as PreflightReply;
  }

  async readerSettle(args: Record<string, unknown>): Promise<void> {
    const { error } = await this.db.rpc('reader_settle', { p_args: args });
    if (error) throw dbError(error, `readerSettle (apply 0040_reader_rpcs.sql): ${error.message}`);
  }

  async listAiCalls(limit: number): Promise<AiCallRow[]> {
    const rows = this.check(
      await this.db.from('ai_calls').select('*').order('created_at', { ascending: false }).limit(limit),
      'listAiCalls (apply 0038_ai_calls.sql)',
    );
    return (rows ?? []).map(rowToAiCall);
  }

  // Ingest traces (0043). Service client; one insert per message.
  async addIngestTrace(r: IngestTraceRow): Promise<void> {
    this.check(
      await this.db.from('ingest_traces').insert({
        id: r.id,
        trigger: r.trigger,
        event_id: r.eventId,
        edition_id: r.editionId,
        job_id: r.jobId,
        steps: r.steps,
        subrequests: r.subrequests,
        ai_cost_micros: r.aiCostMicros,
        created_at: r.createdAt,
      }),
      'addIngestTrace (apply 0043_ingest_traces.sql)',
    );
  }

  async listIngestTraces(limit: number): Promise<IngestTraceRow[]> {
    const rows = this.check(
      await this.db.from('ingest_traces').select('*').order('created_at', { ascending: false }).limit(limit),
      'listIngestTraces (apply 0043_ingest_traces.sql)',
    );
    return (rows ?? []).map((r: any) => ({
      id: r.id,
      trigger: r.trigger,
      eventId: r.event_id ?? null,
      editionId: r.edition_id ?? null,
      jobId: r.job_id ?? null,
      steps: r.steps ?? [],
      subrequests: r.subrequests ?? null,
      aiCostMicros: r.ai_cost_micros ?? null,
      createdAt: r.created_at,
    }));
  }

  async deleteAiCallsBefore(cutoff: Date): Promise<number> {
    const res: any = await this.db.from('ai_calls').delete({ count: 'exact' }).lt('created_at', cutoff.toISOString());
    this.check(res, 'deleteAiCallsBefore (apply 0038_ai_calls.sql)');
    return res.count ?? 0;
  }

  // Shared occurrences (0041, 0042). Service client only, like the AI call log: members never write these tables.
  upsertVenue(v: { name: string; city?: string; region?: string; country?: string }): Promise<CanonicalVenue> {
    return this.venuesRepo.upsertVenue(v);
  }

  listVenuesByAlias(aliasNormalized: string): Promise<CanonicalVenue[]> {
    return this.venuesRepo.listVenuesByAlias(aliasNormalized);
  }

  venueIdsInUse(ids: string[]): Promise<Set<string>> {
    return this.venuesRepo.venueIdsInUse(ids);
  }

  listVenuesByAliases(aliasesNormalized: string[]): Promise<Map<string, CanonicalVenue[]>> {
    return this.venuesRepo.listVenuesByAliases(aliasesNormalized);
  }

  listCanonicalVenues(): Promise<CanonicalVenue[]> {
    return this.venuesRepo.listCanonicalVenues();
  }

  listCanonicalVenueNames(): Promise<string[]> {
    return this.venuesRepo.listCanonicalVenueNames();
  }

  listCanonicalArtistNames(): Promise<Array<{ key: string; name: string }>> {
    return this.artistsRepo.listCanonicalArtistNames();
  }

  listTourStopSiblings(seriesSlugs: string[]): Promise<Map<string, import('./types').TourStopSibling[]>> {
    return this.seriesRepo.listTourStopSiblings(seriesSlugs);
  }

  getVenueFormatMap(ids: string[]): Promise<Map<string, VenueFormatInfo>> {
    return this.venuesRepo.getVenueFormatMap(ids);
  }

  updateVenueFormat(
    venueId: string,
    patch: { defaultFormat?: string | null; setting?: CanonicalVenue['setting'] | null; region?: string | null },
  ): Promise<CanonicalVenue | null> {
    return this.venuesRepo.updateVenueFormat(venueId, patch);
  }

  listEditionsByVenueIds(venueIds: string[]) {
    return this.editionsRepo.listEditionsByVenueIds(venueIds);
  }

  listEditionsByPlace(place: { city: string; region?: string; country?: string }) {
    return this.editionsRepo.listEditionsByPlace(place);
  }

  listEditionsByArtistKey(artistKey: string) {
    return this.editionsRepo.listEditionsByArtistKey(artistKey);
  }

  findSeriesByAliases(phrases: string[]) {
    return this.seriesRepo.findSeriesByAliases(phrases);
  }

  findSeriesByNameOrAlias(phrases: string[]): Promise<SeriesRecord[]> {
    return this.seriesRepo.findSeriesByNameOrAlias(phrases);
  }

  listEditionsBySeriesSlugs(slugs: string[]) {
    return this.editionsRepo.listEditionsBySeriesSlugs(slugs);
  }

  listCatalogPlacesAndVenues() {
    return this.venuesRepo.listCatalogPlacesAndVenues();
  }

  listCatalogPlaceSummaries() {
    return this.venuesRepo.listCatalogPlaceSummaries();
  }

  listCatalogVenueSummaries() {
    return this.venuesRepo.listCatalogVenueSummaries();
  }

  commitTourBatch(batch: TourCommitBatch): Promise<TourCommitCounts> {
    return this.seriesRepo.commitTourBatch(batch);
  }

  listTourLinks(seriesSlug: string): Promise<TourLinkRow[]> {
    return this.seriesRepo.listTourLinks(seriesSlug);
  }

  linkTourPlaceholder(linkId: string, editionId: string): Promise<TourLinkRow> {
    return this.seriesRepo.linkTourPlaceholder(linkId, editionId);
  }

  tourSuggest(q: TourStopQuery): Promise<TourStopCandidate[]> {
    return this.seriesRepo.tourSuggest(q);
  }

  listSeriesArtists(seriesSlug: string): Promise<SeriesArtistRow[]> {
    return this.seriesRepo.listSeriesArtists(seriesSlug);
  }

  findVenueByAlias(aliasNormalized: string): Promise<CanonicalVenue | null> {
    return this.venuesRepo.findVenueByAlias(aliasNormalized);
  }

  findVenuesByAliases(aliasesNormalized: string[]): Promise<Map<string, CanonicalVenue>> {
    return this.venuesRepo.findVenuesByAliases(aliasesNormalized);
  }

  addVenueAlias(venueId: string, aliasNormalized: string, source?: string, externalId?: string): Promise<void> {
    return this.venuesRepo.addVenueAlias(venueId, aliasNormalized, source, externalId);
  }

  listAllVenueAliases(): Promise<Array<{ venueId: string; aliasNormalized: string }>> {
    return this.venuesRepo.listAllVenueAliases();
  }

  repointVenueAliases(fromVenueIds: string[], toVenueId: string): Promise<number> {
    return this.venuesRepo.repointVenueAliases(fromVenueIds, toVenueId);
  }

  findEditionByExternalId(source: string, externalId: string): Promise<Edition | null> {
    return this.editionsRepo.findEditionByExternalId(source, externalId);
  }

  addEditionExternalId(editionId: string, source: string, externalId: string): Promise<'added' | 'exists'> {
    return this.editionsRepo.addEditionExternalId(editionId, source, externalId);
  }

  recordEditionChange(c: { editionId: string; actor: string; reason?: string; before?: Record<string, unknown>; after?: Record<string, unknown> }): Promise<EditionChange> {
    return this.editionsRepo.recordEditionChange(c);
  }

  listEditionChanges(editionId: string): Promise<EditionChange[]> {
    return this.editionsRepo.listEditionChanges(editionId);
  }

  markChangeUndone(changeId: string): Promise<boolean> {
    return this.editionsRepo.markChangeUndone(changeId);
  }

  addEditionInference(i: NewEditionInference): Promise<EditionInference> {
    return this.editionsRepo.addEditionInference(i);
  }

  listEditionInferences(editionId: string): Promise<EditionInference[]> {
    return this.editionsRepo.listEditionInferences(editionId);
  }

  listInferenceChildren(id: string): Promise<EditionInference[]> {
    return this.editionsRepo.listInferenceChildren(id);
  }

  resolveEditionInference(id: string, r: { status: Exclude<InferenceStatus, 'active'>; by: string; reason: string }): Promise<EditionInference | null> {
    return this.editionsRepo.resolveEditionInference(id, r);
  }

  getEditionInference(id: string): Promise<EditionInference | null> {
    return this.editionsRepo.getEditionInference(id);
  }

  reactivateEditionInference(id: string, r: { by: string; reason: string }): Promise<EditionInference | null> {
    return this.editionsRepo.reactivateEditionInference(id, r);
  }

  listActiveInferences(): Promise<EditionInference[]> {
    return this.editionsRepo.listActiveInferences();
  }

  addInferenceVote(inferenceId: string, memberId: string): Promise<InferenceVote> {
    return this.editionsRepo.addInferenceVote(inferenceId, memberId);
  }

  listInferenceVotesFor(inferenceIds: string[]): Promise<InferenceVote[]> {
    return this.editionsRepo.listInferenceVotesFor(inferenceIds);
  }

  listInferenceVotes(inferenceId: string): Promise<InferenceVote[]> {
    return this.editionsRepo.listInferenceVotes(inferenceId);
  }

  async addReviewItem(i: { kind: ReviewQueueKind; editionId?: string; eventId?: string; payload: Record<string, unknown> }): Promise<ReviewQueueItem> {
    assertNoPersonalFields(i.payload);
    const row: ReviewQueueItem = { id: crypto.randomUUID(), kind: i.kind, editionId: i.editionId, eventId: i.eventId, payload: i.payload, status: 'open', createdAt: new Date().toISOString() };
    this.check(
      await this.db.from('review_queue').insert({
        id: row.id, kind: row.kind, edition_id: row.editionId ?? null, event_id: row.eventId ?? null, payload: row.payload, status: 'open', created_at: row.createdAt,
      }),
      'addReviewItem (apply 0041_shared_occurrences.sql)',
    );
    return row;
  }

  async enqueueReview(i: { kind: ReviewQueueKind; editionId?: string; eventId?: string; payload: Record<string, unknown> }): Promise<ReviewQueueItem> {
    return this.addReviewItem(i);
  }

  async listReviewItems(q: { status?: string; kind?: ReviewQueueKind } = {}): Promise<ReviewQueueItem[]> {
    const rows = await this.paginate<any>(
      (from, to) => {
        let query = this.db.from('review_queue').select('*');
        if (q.status) query = query.eq('status', q.status);
        if (q.kind) query = query.eq('kind', q.kind);
        return query.order('created_at', { ascending: true }).order('id').range(from, to);
      },
      'listReviewItems (apply 0041_shared_occurrences.sql)',
    );
    return rows.map((r) => ({
      id: r.id, kind: r.kind, editionId: r.edition_id ?? undefined, eventId: r.event_id ?? undefined, payload: r.payload ?? {},
      status: r.status, createdAt: r.created_at, resolvedAt: r.resolved_at ?? undefined, resolvedBy: r.resolved_by ?? undefined,
    }));
  }

  async getReviewItem(id: string): Promise<ReviewQueueItem | null> {
    const r = this.check(
      await this.db.from('review_queue').select('*').eq('id', id).maybeSingle(),
      'getReviewItem (apply 0041_shared_occurrences.sql)',
    ) as any | null;
    if (!r) return null;
    return {
      id: r.id, kind: r.kind, editionId: r.edition_id ?? undefined, eventId: r.event_id ?? undefined, payload: r.payload ?? {},
      status: r.status, createdAt: r.created_at, resolvedAt: r.resolved_at ?? undefined, resolvedBy: r.resolved_by ?? undefined,
    };
  }

  async resolveReviewItem(id: string, resolvedBy: string, status: string): Promise<boolean> {
    const rows = this.check(
      await this.db.from('review_queue').update({ status, resolved_by: resolvedBy, resolved_at: new Date().toISOString() }).eq('id', id).eq('status', 'open').select('id'),
      'resolveReviewItem (apply 0041_shared_occurrences.sql)',
    ) as any[] | null;
    return (rows ?? []).length > 0;
  }

  editionInUse(id: string): Promise<boolean> {
    return this.editionsRepo.editionInUse(id);
  }

  deleteEdition(id: string): Promise<void> {
    return this.editionsRepo.deleteEdition(id);
  }

  seriesInUse(slug: string): Promise<boolean> {
    return this.seriesRepo.seriesInUse(slug);
  }

  deleteSeries(slug: string): Promise<void> {
    return this.seriesRepo.deleteSeries(slug);
  }

  mergeEditions(keepId: string, dropId: string, actor: string, reason?: string): Promise<MergeSummary> {
    return this.editionsRepo.mergeEditions(keepId, dropId, actor, reason);
  }
}

const rowToAiCall = (r: any): AiCallRow => ({
  id: r.id,
  createdAt: r.created_at,
  feature: r.feature,
  jobId: r.job_id ?? null,
  eventId: r.event_id ?? null,
  userId: r.user_id ?? null,
  provider: r.provider,
  model: r.model,
  sourceDocumentId: r.source_document_id ?? null,
  inputChars: r.input_chars ?? null,
  inputTokens: r.input_tokens ?? null,
  outputTokens: r.output_tokens ?? null,
  estCostUsd: r.est_cost_usd == null ? null : Number(r.est_cost_usd),
  durationMs: r.duration_ms ?? null,
  outcome: r.outcome,
  errorCode: r.error_code ?? null,
  guardReason: r.guard_reason ?? null,
  namesReturned: r.names_returned ?? null,
  namesVerbatim: r.names_verbatim ?? null,
  namesRejected: r.names_rejected ?? null,
});

const rowToShareLink = (r: any): ShareLink => ({
  id: r.id,
  codeHash: r.code_hash,
  settings: r.settings,
  createdAt: r.created_at,
  revokedAt: r.revoked_at ?? undefined,
  userId: r.user_id ?? undefined,
});

// performer_claims row to PerformerClaim.
const rowToClaim = (r: any): PerformerClaim => ({
  id: r.id,
  jobId: r.job_id,
  documentId: r.document_id,
  sourceType: r.source_type,
  sourceUrl: r.source_url,
  name: r.name,
  quotedSpan: r.quoted_span,
  evidence: r.evidence,
  day: r.day ?? undefined,
  stage: r.stage ?? undefined,
  startTime: r.start_time ?? undefined,
  endTime: r.end_time ?? undefined,
  mbid: r.mbid ?? undefined,
  billing: r.billing ?? undefined,
  extractor: r.extractor,
  extractorVersion: r.extractor_version,
  createdAt: r.created_at,
});

// artist_genres row <-> ArtistGenres. The row's own fields only: artist_key and source are the row's key.
function genresRow(r: ArtistGenres) {
  return {
    name: r.name,
    mbid: r.mbid ?? null,
    genres: r.genres,
    source_url: r.sourceUrl ?? null,
    inputs: r.inputs ?? [],
    checked_at: r.checkedAt,
  };
}

function genresFromRow(r: any): ArtistGenres {
  return {
    key: r.artist_key,
    name: r.name,
    source: r.source,
    mbid: r.mbid ?? undefined,
    genres: r.genres ?? [],
    sourceUrl: r.source_url ?? undefined,
    inputs: r.inputs?.length ? r.inputs : undefined,
    checkedAt: r.checked_at,
  };
}

function genreChangeFromRow(r: any): GenreChange {
  return {
    id: r.id,
    key: r.artist_key,
    source: r.source,
    at: r.at,
    actor: r.actor,
    reason: r.reason,
    ...(r.batch_id ? { batchId: r.batch_id } : {}),
    before: r.before ? genresFromRow(r.before) : null,
    after: r.after ? genresFromRow(r.after) : null,
    ...(r.undone_at ? { undoneAt: r.undone_at } : {}),
  };
}


// A genre image from genre_changes or the write: aliases may carry key or alias_key.
function vocabGenreFromImage(g: any): VocabGenre {
  // A log image from 0063 on carries level and relations; a pre-0063 image carries neither.
  const taxonomy = g.level !== undefined && g.level !== null
    ? {
        level: String(g.level) as GenreLevel,
        ...(g.primaryParent ? { primaryParent: String(g.primaryParent) } : {}),
        ...(g.tier ? { tier: String(g.tier) as GenreTier } : {}),
        relations: ((g.relations ?? []) as any[]).map(vocabRelationFromImage),
      }
    : {};
  return {
    key: String(g.key),
    name: String(g.name),
    ...(g.parent ? { parent: String(g.parent) } : {}),
    ...taxonomy,
    aliases: ((g.aliases ?? []) as any[]).map((a) => ({ key: String(a.key ?? a.alias_key), alias: String(a.alias) })),
    umbrellas: ((g.umbrellas ?? []) as any[]).map(String),
  };
}

// The taxonomy of a genre row (0063). A plain genre (level 'genre') has no level key, and no
// relations key unless it has links, so the read looks as it did before 0063.
function vocabTaxonomyFromRow(g: any): Partial<VocabGenre> {
  return {
    ...(g.level && g.level !== 'genre' ? { level: g.level as GenreLevel } : {}),
    ...(g.primary_parent_key ? { primaryParent: String(g.primary_parent_key) } : {}),
    ...(g.specificity_tier ? { tier: g.specificity_tier as GenreTier } : {}),
  };
}

function vocabRelationFromImage(r: any): GenreRelation {
  return { target: String(r.target), type: r.type, weight: Number(r.weight), origin: r.origin };
}

// The image sent to genre_vocabulary_write. With a level, the taxonomy goes too, and relations
// default to [] so the write replaces them. Without one, the SQL keeps the genre's taxonomy as it is.
function vocabImageForWrite(img: VocabGenre) {
  return {
    name: img.name,
    aliases: img.aliases.map((a) => ({ alias_key: a.key, alias: a.alias })),
    umbrellas: img.umbrellas,
    ...(img.level !== undefined
      ? {
          level: img.level,
          ...(img.primaryParent !== undefined ? { primaryParent: img.primaryParent } : {}),
          ...(img.tier !== undefined ? { tier: img.tier } : {}),
          relations: (img.relations ?? []).map((r) => ({ target: r.target, type: r.type, weight: r.weight, origin: r.origin })),
        }
      : {}),
  };
}

// An orbit image (artist_orbits_images) as the store's ArtistOrbit.
function orbitFromImage(x: any): ArtistOrbit {
  return {
    id: x.id,
    anchorKeys: x.anchorKeys ?? [],
    ...(x.workingLabel ? { workingLabel: x.workingLabel } : {}),
    ...(x.parentGenreKey ? { parentGenreKey: x.parentGenreKey } : {}),
    origin: x.origin,
    members: ((x.members ?? []) as any[]).map((m) => ({ artistKey: m.artistKey, centrality: Number(m.centrality) as ArtistOrbit['members'][number]['centrality'] })),
  };
}

function orbitChangeFromRow(r: any): ArtistOrbitChange {
  return {
    id: r.id,
    old: ((r.old ?? []) as any[]).map(orbitFromImage),
    new: ((r.new ?? []) as any[]).map(orbitFromImage),
    actor: r.actor,
    reason: r.reason ?? '',
    at: r.at,
    ...(r.undone_at ? { undoneAt: r.undone_at } : {}),
    ...(r.undone_by ? { undoneBy: r.undone_by } : {}),
  };
}

// Raised exceptions from the orbit functions keep their meaning (stale and undone 409, no such change 404,
// other raised messages 400). Anything else is an error that carries its code, so the route can spot a missing function.
function orbitRpcError(op: string, error: { code?: string; message?: string }): Error {
  const msg = error.message ?? '';
  if (/stale|already undone/.test(msg)) return new ArtistOrbitError(msg, 409);
  if (/no such change/.test(msg)) return new ArtistOrbitError(msg, 404);
  if (error.code === 'P0001') return new ArtistOrbitError(msg, 400);
  const e = new Error(`Supabase ${op} failed (apply 0064_artist_orbits.sql): ${msg}`) as Error & { code?: string };
  e.code = error.code;
  return e;
}

function vocabChangeFromRow(r: any): GenreVocabChange {
  return {
    id: r.id,
    at: r.at,
    actor: r.actor,
    operation: r.operation,
    reason: r.reason,
    summary: r.summary,
    before: ((r.before ?? []) as any[]).map(vocabGenreFromImage),
    after: ((r.after ?? []) as any[]).map(vocabGenreFromImage),
    ...(r.undone_at ? { undoneAt: r.undone_at } : {}),
  };
}

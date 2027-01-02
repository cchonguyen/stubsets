import { randomUUID } from 'node:crypto';
import type { ReaderRefreshSources } from '../readerRefresh';
import { SupabaseClient } from '@supabase/supabase-js';
import type { ActSetRow, AiCallRow, GenreChangeQuery, GenreVocabChangeQuery, GenreVocabWriteMeta, GenreVocabWriteRow, GenreWriteMeta, GenreWriteRow, IngestTraceRow, MergeSummary, TaxonomyArtistKeySnapshot } from './types';
import type { CanonicalVenue, EditionChange, EditionInference, InferenceStatus, InferenceVote, NewEditionInference, ReviewQueueItem, ReviewQueueKind, VenueFormatInfo } from '../types';
import { ArtistIdTakenError, assertNoPersonalFields, ExternalIdConflictError, venueIdFor } from './types';
import {
  ArtistIdentity,
  ArtistPortrait,
  BlocklistEntry,
  Correction,
  Edition,
  EditionArtistRef,
  EditionHeader,
  EditionPerformance,
  ExtractionExample,
  LookupJob,
  PerformerClaim,
  PortraitHealthCounts,
  QuotaUsage,
  SeriesKind,
  SeriesRecord,
  SeriesSummary,
  SourceDocument,
  SourceStat,
  SourceType,
} from '../types';
import { LoggedEvent, type SeenAct } from '../../events/types';
import { diffEvent, type ActivityDraft, type ActivityEntry } from '../../events/activityLog';
import { normalizeSchedule, scheduleFromSources } from '../../events/sets';
import { isCiphertext } from '../../auth/vault';
import { splitEventCity } from '../../events/regions';
import { LineupFacts, lineupFacts } from '../../events/scale';
import { EmailImport } from '../../events/email/types';
import type { ArtistGenres, GenreChange } from '../../events/genres';
import type { GenreLevel, GenreRelation, GenreTier, GenreVocabChange, GenreVocabulary, VocabGenre } from '../../events/genreTypes';
import { ArtistOrbitError, type ArtistOrbit, type ArtistOrbitChange, type ArtistOrbitMeta } from '../../events/artistOrbits';
import { brandKey } from '../../brands/plan';
import { findOrCreateBrandId } from '../../brands/store';
import {
  artistNeedsPortrait,
  ArtistPerformanceRow,
  CanonicalApplyResult,
  CanonicalHistoryEntry,
  CanonicalHistoryPage,
  CanonicalHistoryPageOptions,
  CanonicalStoreError,
  CanonicalUndoResult,
  computePortraitHealthCounts,
  decodeCanonicalHistoryCursor,
  encodeCanonicalHistoryCursor,
  isCanonicalOperation,
  LineupStore,
  MAX_EXAMPLES_PER_DOMAIN,
  normalizeCanonicalHistoryLimit,
  roundRobin,
  STALE_RUN_MS,
  isEditionSuggestQuery,
  suggestEditionMatches,
  EditionOccurrenceConflictError,
  type EditionConflictInfo,
  type CanonicalEditionPageOptions,
  type CanonicalEditionStatusFilter,
  type SuggestEditionOptions,
  type UserScope,
} from './types';
import { normalizeName } from '../normalizeName';
import { seriesSlugFor } from '../text';
import { cleanSeriesName } from '../seriesResolve';
import { normalizeCountryDisplay, regionCode, sameCountry } from '../../events/regions';
import { runReserved, dbError } from '../budget';
import { fetchAllPages } from '../../supabasePagination';
import {
  pickMergedPortrait,
  portraitsForCanonicalApply,
  portraitsForCanonicalUndo,
  type CanonicalOperation,
  type SqlCanonicalEntry,
} from '../../entities/canonicalManage';
import { ARTIST_CLEANUP_ORDER, type ArtistCleanupReport, type ArtistCleanupRow } from '../../entities/artistCleanupCsv';
import { ArtistEditionRow, CANONICAL_OPERATIONS, Entity, EntityAlias, EntityKind, EntityLink, HistoryEntry } from '../../entities/types';
import { checkLinks } from '../../entities/integrity';
import type { PreflightReply } from '../../reader/guard';
import { SHARE_EVENT_COLUMNS, type ShareLink } from '../../share/types';
import type { CachedResponse } from '../responseCache';
import type { SeriesArtistRow, TourCommitBatch, TourCommitCounts, TourLinkRow } from '../../tours/types';
import type { TourStopCandidate, TourStopQuery } from '../../tours/match';

// Postgres-backed store. Tables are defined in
// supabase/migrations/0002_source_first_lineups.sql, 0003_event_log.sql and
// 0004_email_imports.sql (optional: only email import needs it).
export { EditionOccurrenceConflictError, type EditionConflictInfo };


function mapEditionInference(r: any): EditionInference {
  return {
    id: r.id, editionId: r.edition_id, field: r.field, ...(r.subject != null ? { subject: r.subject } : {}), value: r.value, reason: r.reason, rule: r.rule,
    inputs: r.inputs ?? [], parents: r.parents ?? [], status: r.status, actor: r.actor, createdAt: r.created_at,
    resolvedAt: r.resolved_at ?? undefined, resolvedBy: r.resolved_by ?? undefined, resolvedReason: r.resolved_reason ?? undefined,
  };
}

function mapInferenceVote(r: any): InferenceVote {
  return { id: r.id, inferenceId: r.inference_id, memberId: r.member_id, createdAt: r.created_at };
}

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

function isMissingRelation(error: { code?: string; message?: string } | null | undefined, name: string): boolean {
  if (!error) return false;
  return error.code === '42P01' || error.code === 'PGRST205' || new RegExp(name, 'i').test(error.message ?? '');
}

// Names migration 0065 only when the database says a tour table or function is missing, so other errors read as themselves.
function tourMigrationHint(message: string): string {
  return /does not exist|could not find the function|schema cache/i.test(message) ? ' (apply 0065_tour_ingestion.sql)' : '';
}

export class SupabaseLineupStore implements LineupStore {
  readonly kind = 'supabase' as const;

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
    private readonly sharedCache: { ownerId: { value: string | null } | null; knownSeriesSlugs: Set<string> } = {
      ownerId: null,
      knownSeriesSlugs: new Set(),
    },
  ) {}

  // The owner's user id from the members table (0017), read once per isolate and
  // shared across forUser() scopes. Only the finished value is kept: a promise
  // shared with a later request can never settle once that request has ended.
  async ownerUserId(): Promise<string | null> {
    if (this.sharedCache.ownerId) return this.sharedCache.ownerId.value;
    const { data, error } = await this.db.from('members').select('user_id').eq('role', 'owner').maybeSingle();
    const value: string | null = error ? null : ((data as any)?.user_id ?? null);
    this.sharedCache.ownerId = { value };
    return value;
  }

  forUser(scope: UserScope): LineupStore {
    return new SupabaseLineupStore(this.db, scope, this.sharedCache);
  }

  private own(table: string) {
    return (this.scope?.db ?? this.db).from(table);
  }

  // Supabase's query builder types are too deep to constrain here.
  private mine<Q>(q: Q): Q {
    return this.scope ? (q as any).eq('user_id', this.scope.userId) : q;
  }

  private stamp<R extends object>(row: R): R {
    return this.scope ? { ...row, user_id: this.scope.userId } : row;
  }

  private check<T>(result: { data: T; error: { message: string } | null }, what: string): T {
    if (result.error) throw dbError(result.error, `Supabase ${what} failed: ${result.error.message}`);
    return result.data;
  }

  private paginate<T = any>(
    fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string; message: string } | null }>,
    what: string,
    maxPages?: number,
  ): Promise<T[]> {
    return fetchAllPages<T>(fetchPage, {
      maxPages,
      onError: (error) => {
        throw dbError(error, `Supabase ${what} failed: ${error.message}`);
      },
    });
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

  private static readonly EDITION_HEADER_COLUMNS_WITH_LOGOS =
    'id, key, series_slug, year, name, start_date, end_date, venue, city, region, country, weekends, status, venue_id, subject_key, has_lineup, confirmed_at, updated_at, fact_source_note, subtitle, format, format_reason, house_rules, cancelled, artist_keys, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country, artist_keys, logo_key, logo_width, logo_height, logo_treatment, brands(name, artist_keys, logo_key, logo_width, logo_height, logo_treatment))';

  private static readonly EDITION_HEADER_COLUMNS =
    'id, key, series_slug, year, name, start_date, end_date, venue, city, region, country, weekends, status, venue_id, subject_key, has_lineup, confirmed_at, updated_at, fact_source_note, subtitle, format, format_reason, house_rules, cancelled, artist_keys, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country, artist_keys, brands(name, artist_keys))';

  private static readonly EDITION_HEADER_COLUMNS_NO_EDITION_KEYS =
    'id, key, series_slug, year, name, start_date, end_date, venue, city, region, country, weekends, status, venue_id, subject_key, has_lineup, confirmed_at, updated_at, fact_source_note, subtitle, format, format_reason, house_rules, cancelled, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country, artist_keys, brands(name, artist_keys))';

  private static readonly EDITION_HEADER_COLUMNS_LEGACY =
    'id, key, series_slug, year, name, start_date, end_date, venue, city, region, country, weekends, status, venue_id, subject_key, has_lineup, confirmed_at, updated_at, fact_source_note, subtitle, format, format_reason, house_rules, cancelled, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country)';

  private static readonly EDITION_SELECT_WITH_SERIES_LOGOS =
    '*, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country, artist_keys, logo_key, logo_width, logo_height, logo_treatment, brands(name, artist_keys, logo_key, logo_width, logo_height, logo_treatment))';

  private static readonly EDITION_SELECT_WITH_SERIES =
    '*, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country, artist_keys, brands(name, artist_keys))';

  private static readonly EDITION_SELECT_WITH_SERIES_LEGACY =
    '*, event_series(name, brand, brand_id, qualifier, aliases, kind, city, region, country)';

  private artistKeysSupported = true;
  private editionArtistKeysSupported = true;
  private logoColsSupported = true;

  private isMissingArtistKeys(err: { message?: string } | null | undefined): boolean {
    return /artist_keys/i.test(err?.message ?? '') && /does not exist|schema cache/i.test(err?.message ?? '');
  }

  private isMissingLogoCols(err: { message?: string } | null | undefined): boolean {
    return /logo_(?:key|width|height|treatment)/i.test(err?.message ?? '') && /does not exist|schema cache/i.test(err?.message ?? '');
  }

  private async runWithArtistKeysFallback<T extends { error: any }>(
    withCols: (cols: string) => Promise<T>,
    modern: string,
    legacy: string,
  ): Promise<T> {
    if (!this.artistKeysSupported) return withCols(legacy);
    if (this.logoColsSupported && modern === SupabaseLineupStore.EDITION_SELECT_WITH_SERIES) {
      const res = await withCols(SupabaseLineupStore.EDITION_SELECT_WITH_SERIES_LOGOS);
      if (!this.isMissingLogoCols(res.error)) {
        if (!this.isMissingArtistKeys(res.error)) return res;
        this.artistKeysSupported = false;
        return withCols(legacy);
      }
      this.logoColsSupported = false;
    }
    const res = await withCols(modern);
    if (this.isMissingArtistKeys(res.error)) {
      this.artistKeysSupported = false;
      return withCols(legacy);
    }
    return res;
  }

  private async runWithEditionHeaderFallback<T extends { error: any }>(
    withCols: (cols: string) => Promise<T>,
  ): Promise<T> {
    if (this.artistKeysSupported && this.editionArtistKeysSupported && this.logoColsSupported) {
      const res = await withCols(SupabaseLineupStore.EDITION_HEADER_COLUMNS_WITH_LOGOS);
      if (!this.isMissingLogoCols(res.error) && !this.isMissingArtistKeys(res.error)) return res;
      if (this.isMissingLogoCols(res.error)) this.logoColsSupported = false;
      if (this.isMissingArtistKeys(res.error)) this.editionArtistKeysSupported = false;
    }
    if (this.artistKeysSupported && this.editionArtistKeysSupported) {
      const res = await withCols(SupabaseLineupStore.EDITION_HEADER_COLUMNS);
      if (!this.isMissingArtistKeys(res.error)) return res;
      this.editionArtistKeysSupported = false;
    }
    if (this.artistKeysSupported) {
      const res = await withCols(SupabaseLineupStore.EDITION_HEADER_COLUMNS_NO_EDITION_KEYS);
      if (!this.isMissingArtistKeys(res.error)) return res;
      this.artistKeysSupported = false;
    }
    return withCols(SupabaseLineupStore.EDITION_HEADER_COLUMNS_LEGACY);
  }

  private validLogoTreatment(v: unknown): 'full_color' | 'mono_dark' | 'mono_light' | undefined {
    return v === 'full_color' || v === 'mono_dark' || v === 'mono_light' ? v : undefined;
  }

  private rowToSeries(r: any): SeriesRecord {
    const kind: SeriesKind | undefined = r.kind === 'tour' || r.kind === 'festival' ? r.kind : undefined;
    const joinedBrand = Array.isArray(r.brands) ? r.brands[0] : r.brands;
    const brandName = (typeof joinedBrand?.name === 'string' && joinedBrand.name.trim()) ? joinedBrand.name : r.brand;
    const artistKeys = Array.isArray(r.artist_keys) ? r.artist_keys.filter((k: unknown) => typeof k === 'string' && k) : [];
    const logoKey = typeof r.logo_key === 'string' && r.logo_key ? r.logo_key : undefined;
    const logoTreatment = this.validLogoTreatment(r.logo_treatment);
    const brandLogoKey = typeof joinedBrand?.logo_key === 'string' && joinedBrand.logo_key ? joinedBrand.logo_key : undefined;
    const brandLogoTreatment = this.validLogoTreatment(joinedBrand?.logo_treatment);
    return {
      slug: r.slug,
      name: r.name,
      ...(kind ? { kind } : {}),
      ...(brandName != null ? { brand: brandName } : {}),
      ...(r.brand_id != null ? { brandId: r.brand_id } : {}),
      ...(artistKeys.length ? { artistKeys } : {}),
      ...(logoKey
        ? {
            logoKey,
            ...(typeof r.logo_width === 'number' ? { logoWidth: r.logo_width } : {}),
            ...(typeof r.logo_height === 'number' ? { logoHeight: r.logo_height } : {}),
            logoTreatment: logoTreatment ?? 'full_color',
          }
        : {}),
      ...(brandLogoKey
        ? {
            brandLogoKey,
            ...(typeof joinedBrand.logo_width === 'number' ? { brandLogoWidth: joinedBrand.logo_width } : {}),
            ...(typeof joinedBrand.logo_height === 'number' ? { brandLogoHeight: joinedBrand.logo_height } : {}),
            brandLogoTreatment: brandLogoTreatment ?? 'full_color',
          }
        : {}),
      ...(r.qualifier ? { qualifier: r.qualifier } : {}),
      ...(kind !== 'tour' && r.city != null ? { city: r.city } : {}),
      ...(kind !== 'tour' && r.region != null ? { region: r.region } : {}),
      ...(kind !== 'tour' && r.country != null ? { country: r.country } : {}),
      ...(Array.isArray(r.aliases) && r.aliases.length ? { aliases: r.aliases } : {}),
      lineupUrl: r.lineup_url ?? undefined,
      clashfinderSlugs: r.clashfinder_slugs ?? {},
      sourcePriority: r.source_priority ?? undefined,
    };
  }

  async getSeries(slug: string) {
    let res = this.logoColsSupported
      ? await this.db
          .from('event_series')
          .select('*, brands(name, logo_key, logo_width, logo_height, logo_treatment)')
          .eq('slug', slug)
          .maybeSingle()
      : await this.runWithArtistKeysFallback(
          async (cols) => await this.db.from('event_series').select(cols).eq('slug', slug).maybeSingle(),
          '*, brands(name)',
          '*',
        );
    if (this.isMissingLogoCols(res.error)) {
      this.logoColsSupported = false;
      res = await this.runWithArtistKeysFallback(
        async (cols) => await this.db.from('event_series').select(cols).eq('slug', slug).maybeSingle(),
        '*, brands(name)',
        '*',
      );
    }
    const r = this.check(res, 'getSeries');
    return r ? this.rowToSeries(r) : null;
  }

  // brand_id follows the brand text only when the text changes, so a brand moved in the Brands tab
  // is not undone by an unrelated series edit. A series with no brand text loses its brand link.
  private async brandIdPatch(s: SeriesRecord): Promise<{ brand_id?: string | null }> {
    const before = this.check(
      await this.db.from('event_series').select('brand').eq('slug', s.slug).maybeSingle(),
      'upsertSeries.brand',
    );
    const oldKey = before?.brand?.trim() ? brandKey(before.brand) : null;
    const newText = s.brand?.trim() ? s.brand : null;
    const newKey = newText ? brandKey(newText) : null;
    if (oldKey === newKey) return {};
    if (!newText) return { brand_id: null };
    return { brand_id: await findOrCreateBrandId(this.db, newText) };
  }

  async upsertSeries(s: SeriesRecord) {
    // No type stays empty (NULL, "Not set"): a series is never typed festival by default (series type fix).
    const kind: SeriesKind | null = s.kind === 'tour' || s.kind === 'festival' ? s.kind : null;
    const isTour = kind === 'tour';
    const brandPatch = await this.brandIdPatch(s);
    const artistKeys = Array.isArray(s.artistKeys)
      ? [...new Set(s.artistKeys.map((k) => normalizeName(k)).filter(Boolean))]
      : [];
    const payload: Record<string, any> = {
      slug: s.slug,
      name: s.name,
      kind,
      brand: s.brand ?? null,
      qualifier: s.qualifier?.trim() || null,
      ...brandPatch,
      ...(this.artistKeysSupported ? { artist_keys: artistKeys } : {}),
      ...(this.logoColsSupported && s.logoKey !== undefined
        ? {
            logo_key: s.logoKey || null,
            logo_width: s.logoKey ? (s.logoWidth ?? null) : null,
            logo_height: s.logoKey ? (s.logoHeight ?? null) : null,
            logo_treatment: s.logoKey ? (s.logoTreatment ?? 'full_color') : null,
          }
        : {}),
      city: isTour ? null : (s.city ?? null),
      region: isTour ? null : (s.region ?? null),
      country: isTour ? null : (s.country ?? null),
      aliases: s.aliases ?? [],
      lineup_url: s.lineupUrl ?? null,
      clashfinder_slugs: s.clashfinderSlugs ?? {},
      source_priority: s.sourcePriority ?? null,
    };
    let res = await this.db.from('event_series').upsert(payload);
    if (this.isMissingLogoCols(res.error)) {
      this.logoColsSupported = false;
      delete payload.logo_key;
      delete payload.logo_width;
      delete payload.logo_height;
      delete payload.logo_treatment;
      res = await this.db.from('event_series').upsert(payload);
    }
    if (this.isMissingArtistKeys(res.error)) {
      this.artistKeysSupported = false;
      delete payload.artist_keys;
      res = await this.db.from('event_series').upsert(payload);
    }
    this.check(res, 'upsertSeries');
  }

  async listSeries(opts: { query?: string; brand?: string; limit?: number } = {}): Promise<SeriesSummary[]> {
    const limit = Math.max(1, Math.min(5000, Math.floor(opts.limit ?? 100)));
    const { data, error } = await this.db.rpc('list_canonical_series_summary', {
      p_query: opts.query?.trim() || null,
      p_brand: opts.brand?.trim() || null,
      p_limit: limit,
    });
    if (error) throw dbError(error, `listSeries (apply 0046_series_kind_and_place.sql): ${error.message}`);
    // The summary function predates 0058/0087/0103, so qualifier, brand_id, artist_keys, logos, and live brand name are read beside it.
    const slugs = [...new Set(((data ?? []) as any[]).map((r) => r.slug as string).filter(Boolean))];
    const extras = new Map<string, any>();
    for (let i = 0; i < slugs.length; i += 200) {
      const chunk = slugs.slice(i, i + 200);
      let extraRes: { data: any; error: any } = this.logoColsSupported
        ? await this.db
            .from('event_series')
            .select('slug, qualifier, brand_id, artist_keys, logo_key, logo_width, logo_height, logo_treatment, brands(name, logo_key, logo_width, logo_height, logo_treatment)')
            .in('slug', chunk)
        : await this.runWithArtistKeysFallback(
            async (cols) => await this.db.from('event_series').select(cols).in('slug', chunk),
            'slug, qualifier, brand_id, artist_keys, brands(name)',
            'slug, qualifier, brand_id, brands(name)',
          );
      if (this.isMissingLogoCols(extraRes.error)) {
        this.logoColsSupported = false;
        extraRes = await this.runWithArtistKeysFallback(
          async (cols) => await this.db.from('event_series').select(cols).in('slug', chunk),
          'slug, qualifier, brand_id, artist_keys, brands(name)',
          'slug, qualifier, brand_id, brands(name)',
        );
      }
      const rows = this.check(extraRes, 'listSeries.qualifier (apply 0058_series_levels.sql)') as Array<any> | null;
      for (const q of rows ?? []) extras.set(q.slug as string, q);
    }
    return ((data ?? []) as any[]).map((r) => {
      const ex = extras.get(r.slug);
      return {
        ...this.rowToSeries({
          ...r,
          qualifier: ex?.qualifier,
          brand_id: ex?.brand_id ?? r.brand_id,
          artist_keys: ex?.artist_keys,
          logo_key: ex?.logo_key,
          logo_width: ex?.logo_width,
          logo_height: ex?.logo_height,
          logo_treatment: ex?.logo_treatment,
          brands: ex?.brands,
        }),
        editionCount: Number(r.edition_count ?? 0),
      };
    });
  }

  async listSeriesByArtistKey(artistKey: string): Promise<SeriesRecord[]> {
    if (!this.artistKeysSupported) return [];
    const key = normalizeName(artistKey);
    if (!key) return [];
    const res = await this.db
      .from('event_series')
      .select('slug, name, kind, brand, brand_id, qualifier, aliases, city, region, country, artist_keys, brands(name)')
      .contains('artist_keys', [key])
      .order('slug')
      .limit(200);
    if (this.isMissingArtistKeys(res.error)) {
      this.artistKeysSupported = false;
      return [];
    }
    const rows = this.check(res, 'listSeriesByArtistKey') as any[] | null;
    return (rows ?? []).map((r) => this.rowToSeries(r));
  }

  async replaceTaxonomyArtistKey(fromKey: string, toKey: string): Promise<TaxonomyArtistKeySnapshot> {
    const empty: TaxonomyArtistKeySnapshot = { series: [], brands: [], editions: [] };
    const from = normalizeName(fromKey);
    const to = normalizeName(toKey);
    if (!from || !to || from === to) return empty;
    const cleanList = (list: unknown): string[] =>
      Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string' && Boolean(k)) : [];
    const replaceInList = (list: unknown): string[] => {
      const arr = cleanList(list);
      const out: string[] = [];
      for (const k of arr) {
        const next = k === from ? to : k;
        if (next && !out.includes(next)) out.push(next);
      }
      return out;
    };
    const readAllWithOptionalArtistKeys = async (
      runPage: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>,
    ): Promise<{ data: any[]; error: any }> => {
      const out: any[] = [];
      for (let from = 0; ; from += 1000) {
        const res = await runPage(from, from + 999);
        if (res.error) return { data: [], error: res.error };
        const page = res.data ?? [];
        out.push(...page);
        if (page.length < 1000) return { data: out, error: null };
      }
    };
    const [seriesRes, brandsRes, editionsRes] = await Promise.all([
      this.artistKeysSupported
        ? readAllWithOptionalArtistKeys((fromPage, toPage) =>
            this.db.from('event_series').select('slug, artist_keys').contains('artist_keys', [from]).order('slug').range(fromPage, toPage),
          )
        : Promise.resolve({ data: [], error: null }),
      this.artistKeysSupported
        ? readAllWithOptionalArtistKeys((fromPage, toPage) =>
            this.db.from('brands').select('id, artist_keys').contains('artist_keys', [from]).order('id').range(fromPage, toPage),
          )
        : Promise.resolve({ data: [], error: null }),
      this.editionArtistKeysSupported
        ? readAllWithOptionalArtistKeys((fromPage, toPage) =>
            this.db.from('event_editions').select('id, artist_keys').contains('artist_keys', [from]).order('id').range(fromPage, toPage),
          )
        : Promise.resolve({ data: [], error: null }),
    ]);

    let seriesRows: Array<{ slug: string; artist_keys: string[] }> = [];
    let brandRows: Array<{ id: string; artist_keys: string[] }> = [];
    if (this.isMissingArtistKeys(seriesRes.error) || this.isMissingArtistKeys(brandsRes.error)) {
      this.artistKeysSupported = false;
    } else {
      seriesRows = (this.check(seriesRes, 'replaceTaxonomyArtistKey.series') ?? []) as Array<{ slug: string; artist_keys: string[] }>;
      brandRows = (this.check(brandsRes, 'replaceTaxonomyArtistKey.brands') ?? []) as Array<{ id: string; artist_keys: string[] }>;
    }

    let editionRows: Array<{ id: string; artist_keys: string[] }> = [];
    if (this.isMissingArtistKeys(editionsRes.error)) {
      this.editionArtistKeysSupported = false;
    } else {
      editionRows = (this.check(editionsRes, 'replaceTaxonomyArtistKey.editions') ?? []) as Array<{ id: string; artist_keys: string[] }>;
    }

    const snapshot: TaxonomyArtistKeySnapshot = {
      series: seriesRows.map((s) => ({ slug: s.slug, artistKeys: cleanList(s.artist_keys) })),
      brands: brandRows.map((b) => ({ id: b.id, artistKeys: cleanList(b.artist_keys) })),
      editions: editionRows.map((e) => ({ id: e.id, artistKeys: cleanList(e.artist_keys) })),
    };

    for (const s of seriesRows) {
      this.check(
        await this.db.from('event_series').update({ artist_keys: replaceInList(s.artist_keys) }).eq('slug', s.slug),
        'replaceTaxonomyArtistKey.seriesUpdate',
      );
    }
    for (const b of brandRows) {
      this.check(
        await this.db.from('brands').update({ artist_keys: replaceInList(b.artist_keys) }).eq('id', b.id),
        'replaceTaxonomyArtistKey.brandUpdate',
      );
    }
    for (const e of editionRows) {
      this.check(
        await this.db.from('event_editions').update({ artist_keys: replaceInList(e.artist_keys) }).eq('id', e.id),
        'replaceTaxonomyArtistKey.editionUpdate',
      );
    }
    return snapshot;
  }

  async restoreTaxonomyArtistKeys(snapshot: TaxonomyArtistKeySnapshot): Promise<void> {
    if (this.artistKeysSupported) {
      for (const s of snapshot.series) {
        const res = await this.db.from('event_series').update({ artist_keys: s.artistKeys }).eq('slug', s.slug);
        if (this.isMissingArtistKeys(res.error)) {
          this.artistKeysSupported = false;
          break;
        }
        this.check(res, 'restoreTaxonomyArtistKeys.series');
      }
      if (this.artistKeysSupported) {
        for (const b of snapshot.brands) {
          const res = await this.db.from('brands').update({ artist_keys: b.artistKeys }).eq('id', b.id);
          if (this.isMissingArtistKeys(res.error)) {
            this.artistKeysSupported = false;
            break;
          }
          this.check(res, 'restoreTaxonomyArtistKeys.brands');
        }
      }
    }
    if (this.editionArtistKeysSupported) {
      for (const e of snapshot.editions) {
        const res = await this.db.from('event_editions').update({ artist_keys: e.artistKeys }).eq('id', e.id);
        if (this.isMissingArtistKeys(res.error)) {
          this.editionArtistKeysSupported = false;
          break;
        }
        this.check(res, 'restoreTaxonomyArtistKeys.editions');
      }
    }
  }

  // One slim read: no edition counts (the summary function joins every edition) and no second qualifier read.
  async listFestivalSeries(): Promise<SeriesRecord[]> {
    const out: SeriesRecord[] = [];
    for (let from = 0; ; from += 1000) {
      const rows = (this.check(
        await this.db.from('event_series').select('slug, name, kind, aliases, city, region, country').neq('kind', 'tour').order('slug').range(from, from + 999),
        'listFestivalSeries (apply 0046_series_kind_and_place.sql)',
      ) ?? []) as any[];
      out.push(...rows.map((r) => this.rowToSeries(r)));
      if (rows.length < 1000) return out;
    }
  }

  async mergeSeries(keepSlug: string, dropSlug: string): Promise<MergeSummary> {
    const { data, error } = await this.db.rpc('merge_canonical_series', {
      p_keep_slug: keepSlug,
      p_drop_slug: dropSlug,
    });
    if (error) throw dbError(error, `mergeSeries (apply 0046_series_kind_and_place.sql): ${error.message}`);
    return (data ?? {}) as MergeSummary;
  }

  private async loadEdition(row: any): Promise<Edition> {
    const perfs = await this.paginate<any>(
      (from, to) => this.db.from('performances').select('*').eq('edition_id', row.id).order('id').range(from, to),
      'loadEdition performances',
    );
    return this.toEdition(row, perfs);
  }

  // One performances row as an edition performance (the row carries no edition ID).
  private toPerformance(p: any): EditionPerformance {
    return {
      artistKey: p.artist_key,
      slotId: p.slot_id ?? undefined,
      alias: p.alias ?? undefined,
      set: p.set ?? undefined,
      // Keep the stored value as it is: '{}' (empty) and NULL are different rows to the canonical apply's
      // fingerprint check (canonical_artist_state compares them as jsonb). Collapsing '{}' to undefined made
      // every preview of an artist with such a row fail as "out of date".
      b2b: p.b2b ?? undefined,
      name: p.name,
      days: p.days ?? [],
      stages: p.stages ?? [],
      status: p.status,
      billing: p.billing ?? undefined,
      verification: (p.verification as EditionPerformance['verification']) ?? 'verified',
      confidence: Number(p.confidence),
      sources: p.sources ?? [],
      ...(Array.isArray(p.schedule) && p.schedule.length ? { schedule: p.schedule } : {}),
      ...(Array.isArray(p.guests) && p.guests.length ? { guests: p.guests } : {}),
    };
  }

  private performanceRow(editionId: string, p: EditionPerformance) {
    const schedule = p.schedule?.length ? normalizeSchedule(p.schedule) : scheduleFromSources(p.sources ?? []);
    const days = [...new Set([...(p.days ?? []), ...schedule.map((s) => s.day).filter((d): d is string => Boolean(d))])].sort();
    const stages = [...new Set([...(p.stages ?? []), ...schedule.map((s) => s.stage).filter((s): s is string => Boolean(s))])];
    const row: Record<string, any> = {
      edition_id: editionId,
      artist_key: p.artistKey,
      name: p.name,
      days,
      stages,
      status: p.status,
      billing: p.billing ?? null,
      verification: p.verification ?? 'verified',
      confidence: p.confidence,
      sources: p.sources,
    };
    if (p.slotId) row.slot_id = p.slotId;
    if (p.alias) row.alias = p.alias;
    if (p.set) row.set = p.set;
    if (p.b2b?.length) row.b2b = p.b2b;
    if (schedule.length) row.schedule = schedule;
    if (p.guests?.length) row.guests = p.guests;
    return row;
  }

  private toEditionHeader(row: any): EditionHeader {
    const series = Array.isArray(row.event_series) ? row.event_series[0] : row.event_series;
    const brandObj = Array.isArray(series?.brands) ? series.brands[0] : series?.brands;
    const seriesBrand = (typeof brandObj?.name === 'string' && brandObj.name.trim()) ? brandObj.name : series?.brand;
    const seriesArtistKeys = Array.isArray(series?.artist_keys) ? series.artist_keys.filter((k: unknown) => typeof k === 'string' && k) : [];
    const seriesBrandArtistKeys = Array.isArray(brandObj?.artist_keys) ? brandObj.artist_keys.filter((k: unknown) => typeof k === 'string' && k) : [];
    const artistKeys = Array.isArray(row.artist_keys) ? row.artist_keys.filter((k: unknown) => typeof k === 'string' && k) : [];
    const seriesKind: SeriesKind | undefined = series?.kind === 'tour' || series?.kind === 'festival' ? series.kind : undefined;
    // Read-time logo inheritance: series override ?? brand default (zero extra queries).
    const logoSource = series?.logo_key ? series : brandObj?.logo_key ? brandObj : null;
    const resolvedLogoKey = typeof logoSource?.logo_key === 'string' && logoSource.logo_key ? logoSource.logo_key : undefined;
    const resolvedLogoTreatment = this.validLogoTreatment(logoSource?.logo_treatment);
    return {
      id: row.id,
      key: row.key,
      ...(row.series_slug != null ? { seriesSlug: row.series_slug } : {}),
      ...(series?.name != null ? { seriesName: series.name } : {}),
      ...(seriesBrand != null ? { seriesBrand } : {}),
      ...(series?.brand_id != null ? { seriesBrandId: series.brand_id } : {}),
      ...(seriesArtistKeys.length ? { seriesArtistKeys } : {}),
      ...(seriesBrandArtistKeys.length ? { seriesBrandArtistKeys } : {}),
      ...(series?.qualifier ? { seriesQualifier: series.qualifier } : {}),
      ...(Array.isArray(series?.aliases) && series.aliases.length ? { seriesAliases: series.aliases } : {}),
      ...(seriesKind ? { seriesKind } : {}),
      ...(seriesKind !== 'tour' && series?.city != null ? { seriesCity: series.city } : {}),
      ...(seriesKind !== 'tour' && series?.region != null ? { seriesRegion: series.region } : {}),
      ...(seriesKind !== 'tour' && series?.country != null ? { seriesCountry: series.country } : {}),
      year: row.year,
      name: row.name,
      ...(row.subtitle ? { subtitle: row.subtitle } : {}),
      startDate: row.start_date ?? undefined,
      endDate: row.end_date ?? undefined,
      venue: row.venue ?? undefined,
      city: row.city ?? undefined,
      region: row.region ?? undefined,
      country: row.country ?? undefined,
      ...(Array.isArray(row.weekends) && row.weekends.length ? { weekends: row.weekends } : {}),
      ...(row.venue_id != null ? { venueId: row.venue_id } : {}),
      ...(row.subject_key != null ? { subjectKey: row.subject_key } : {}),
      ...(row.has_lineup != null ? { hasLineup: row.has_lineup } : {}),
      status: row.status,
      confirmedAt: row.confirmed_at ?? undefined,
      updatedAt: row.updated_at,
      factSourceNote: row.fact_source_note ?? undefined,
      ...(row.weather != null ? { weather: row.weather } : {}),
      ...(row.format != null ? { format: row.format } : {}),
      ...(row.format_reason != null ? { formatReason: row.format_reason } : {}),
      ...(Array.isArray(row.house_rules) && row.house_rules.length ? { houseRules: row.house_rules } : {}),
      ...(row.cancelled === true ? { cancelled: true } : {}),
      ...(artistKeys.length ? { artistKeys } : {}),
      ...(resolvedLogoKey
        ? {
            logoKey: resolvedLogoKey,
            ...(typeof logoSource.logo_width === 'number' ? { logoWidth: logoSource.logo_width } : {}),
            ...(typeof logoSource.logo_height === 'number' ? { logoHeight: logoSource.logo_height } : {}),
            logoTreatment: resolvedLogoTreatment ?? 'full_color',
          }
        : {}),
    };
  }

  private toEdition(row: any, perfs: any[]): Edition {
    return {
      ...this.toEditionHeader(row),
      performances: perfs.map((p: any) => this.toPerformance(p)),
    };
  }

  // A few requests for many editions: ids go in the URL 100 at a time, and
  // performances come in pages of 1000 (Supabase's row cap per select).
  async getEditions(ids: string[]) {
    const out: Edition[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const rows = this.check(
        await this.runWithArtistKeysFallback(
          async (cols) => await this.db.from('event_editions').select(cols).in('id', chunk),
          SupabaseLineupStore.EDITION_SELECT_WITH_SERIES,
          SupabaseLineupStore.EDITION_SELECT_WITH_SERIES_LEGACY,
        ),
        'getEditions',
      );
      const perfs: any[] = [];
      for (let from = 0; ; from += 1000) {
        const page = this.check(
          await this.db.from('performances').select('*').in('edition_id', chunk).order('edition_id').order('artist_key').range(from, from + 999),
          'getEditions performances',
        );
        perfs.push(...(page ?? []));
        if ((page ?? []).length < 1000) break;
      }
      for (const r of (rows ?? []) as any[]) out.push(this.toEdition(r, perfs.filter((p: any) => p.edition_id === r.id)));
    }
    return out;
  }

  async getEditionHeaders(ids: string[]): Promise<EditionHeader[]> {
    const out: EditionHeader[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const rows = this.check(
        await this.runWithEditionHeaderFallback(
          async (cols) => await this.db.from('event_editions').select(cols).in('id', chunk),
        ),
        'getEditionHeaders',
      );
      for (const r of rows ?? []) out.push(this.toEditionHeader(r));
    }
    return out;
  }

  async getEditionByKey(key: string) {
    const row = this.check(
      await this.runWithArtistKeysFallback(
        async (cols) => await this.db.from('event_editions').select(cols).eq('key', key).maybeSingle(),
        SupabaseLineupStore.EDITION_SELECT_WITH_SERIES,
        SupabaseLineupStore.EDITION_SELECT_WITH_SERIES_LEGACY,
      ),
      'getEditionByKey',
    );
    return row ? this.loadEdition(row) : null;
  }

  async getEdition(id: string) {
    const row = this.check(
      await this.runWithArtistKeysFallback(
        async (cols) => await this.db.from('event_editions').select(cols).eq('id', id).maybeSingle(),
        SupabaseLineupStore.EDITION_SELECT_WITH_SERIES,
        SupabaseLineupStore.EDITION_SELECT_WITH_SERIES_LEGACY,
      ),
      'getEdition',
    );
    return row ? this.loadEdition(row) : null;
  }

  async getEditionHeader(id: string): Promise<EditionHeader | null> {
    const row = this.check(
      await this.runWithEditionHeaderFallback(
        async (cols) => await this.db.from('event_editions').select(cols).eq('id', id).maybeSingle(),
      ),
      'getEditionHeader',
    );
    return row ? this.toEditionHeader(row) : null;
  }

  async findEditionByOccurrence(startDate: string, venueId: string, subjectKey: string): Promise<Edition | null> {
    const row = this.check(
      await this.runWithArtistKeysFallback(
        async (cols) =>
          await this.db
            .from('event_editions')
            .select(cols)
            .eq('start_date', startDate)
            .eq('venue_id', venueId)
            .eq('subject_key', subjectKey)
            .maybeSingle(),
        SupabaseLineupStore.EDITION_SELECT_WITH_SERIES,
        SupabaseLineupStore.EDITION_SELECT_WITH_SERIES_LEGACY,
      ),
      'findEditionByOccurrence',
    );
    return row ? this.loadEdition(row) : null;
  }

  private async upsertEditionRow(e: EditionHeader, hasLineup: boolean | null, label: string) {
    const seriesSlug = e.seriesSlug?.trim() || null;
    if (seriesSlug && !this.sharedCache.knownSeriesSlugs.has(seriesSlug)) {
      const series = await this.getSeries(seriesSlug);
      if (!series) await this.upsertSeries({ slug: seriesSlug, name: e.seriesName ?? e.name });
      this.sharedCache.knownSeriesSlugs.add(seriesSlug);
    }
    const normalizedArtistKeys =
      e.artistKeys === undefined
        ? undefined
        : Array.isArray(e.artistKeys)
          ? [...new Set(e.artistKeys.map((k) => normalizeName(k)).filter(Boolean))]
          : [];
    const payload: Record<string, any> = {
      id: e.id,
      key: e.key,
      series_slug: seriesSlug,
      year: e.year,
      name: e.name,
      start_date: e.startDate ?? null,
      end_date: e.endDate ?? null,
      venue: e.venue ?? null,
      city: e.city ?? null,
      region: e.region ?? null,
      country: normalizeCountryDisplay(e.country) ?? null,
      weekends: e.weekends ?? [],
      venue_id: e.venueId ?? null,
      subject_key: e.subjectKey ?? null,
      has_lineup: hasLineup,
      status: e.status,
      confirmed_at: e.confirmedAt ?? null,
      fact_source_note: e.factSourceNote ?? null,
      // Left out when unset, so a save that does not carry the subtitle keeps the stored one; '' clears it.
      ...(e.subtitle !== undefined ? { subtitle: e.subtitle.trim() || null } : {}),
      // Left out when unset, so an edition save that does not carry weather keeps the stored record.
      ...(e.weather !== undefined ? { weather: e.weather } : {}),
      // Same rule for the shared Format (0081): left out when unset, null clears it.
      ...(e.format !== undefined ? { format: e.format } : {}),
      ...(e.formatReason !== undefined ? { format_reason: e.formatReason } : {}),
      ...(e.houseRules !== undefined ? { house_rules: e.houseRules && e.houseRules.length ? e.houseRules : null } : {}),
      ...(e.cancelled !== undefined ? { cancelled: e.cancelled === true } : {}),
      // Same rule for edition artist_keys (0102): left out when unset, null or [] clears to '{}'.
      ...(normalizedArtistKeys !== undefined && this.editionArtistKeysSupported ? { artist_keys: normalizedArtistKeys } : {}),
      updated_at: e.updatedAt,
    };
    let written = await this.db.from('event_editions').upsert(payload);
    if (this.isMissingArtistKeys(written.error)) {
      this.editionArtistKeysSupported = false;
      delete payload.artist_keys;
      written = await this.db.from('event_editions').upsert(payload);
    }
    // event_editions_occurrence_uidx: another edition already holds this date, venue and subject.
    const err = written.error as { code?: string; message: string } | null;
    if (err && (err.code === '23505' || /event_editions_occurrence_uidx/.test(err.message))) {
      let conflictingEdition: EditionConflictInfo | undefined;
      if (e.startDate && e.venueId && e.subjectKey) {
        try {
          const clash = await this.findEditionByOccurrence(e.startDate, e.venueId, e.subjectKey);
          if (clash && clash.id !== e.id) {
            conflictingEdition = { id: clash.id, key: clash.key, name: clash.name };
          }
        } catch {
          // ignore lookup errors
        }
      }
      throw new EditionOccurrenceConflictError(e.id, e.startDate, e.venueId, e.subjectKey, conflictingEdition);
    }
    this.check(written, label);
  }

  async updateEditionHeader(e: EditionHeader) {
    await this.upsertEditionRow(e, e.hasLineup ?? null, 'updateEditionHeader');
  }

  async upsertEdition(e: Edition) {
    await this.upsertEditionRow(e, e.performances.length > 0 ? true : (e.hasLineup ?? null), 'upsertEdition');
    await this.ensureArtists(e.performances.map((p) => ({ key: p.artistKey, name: p.name })));
    this.check(await this.db.from('performances').delete().eq('edition_id', e.id), 'upsertEdition clear');
    if (e.performances.length > 0) {
      const perfRows = e.performances.map((p) => this.performanceRow(e.id, p));
      let ins = await this.db.from('performances').insert(perfRows);
      // Deploy-window fallback before migration 0094 adds performances.schedule.
      if (
        ins.error &&
        (ins.error.code === '42703' || ins.error.code === 'PGRST204') &&
        /schedule/i.test(ins.error.message ?? '')
      ) {
        const legacyRows = perfRows.map(({ schedule: _schedule, ...rest }) => rest);
        ins = await this.db.from('performances').insert(legacyRows);
      }
      this.check(ins, 'upsertEdition performances');
    }
  }

  async editionLineupFacts(ids: string[]) {
    const out: Record<string, LineupFacts> = {};
    if (!ids.length) return out;
    if (typeof (this.db as any).rpc === 'function') {
      const res = await this.db.rpc('edition_lineup_facts', { p_ids: ids });
      if (res.error) throw dbError(res.error, `editionLineupFacts (apply 0045_canonical_series_brand_weekends.sql): ${res.error.message}`);
      if (Array.isArray(res.data)) {
        for (const id of ids) out[id] = { acts: 0, clashfinder: false };
        for (const r of res.data as Array<{ edition_id: string; act_count: number | string; has_clashfinder: boolean }>) {
          out[r.edition_id] = { acts: Number(r.act_count ?? 0), clashfinder: Boolean(r.has_clashfinder) };
        }
        return out;
      }
    }
    const byEdition = new Map<string, any[]>();
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const rows = await this.paginate<any>(
        (from, to) =>
          this.db.from('performances').select('edition_id, status, sources').in('edition_id', chunk).order('id').range(from, to),
        'editionLineupFacts',
      );
      for (const r of rows) byEdition.set(r.edition_id, [...(byEdition.get(r.edition_id) ?? []), r]);
    }
    for (const id of ids) out[id] = lineupFacts({ performances: byEdition.get(id) ?? [] });
    return out;
  }

  // One query for the edition rows, then the batched loader (getEditions):
  // loading each edition on its own cost one Worker subrequest per row, which
  // hit Workers' 50-subrequest limit on a long list.
  async listEditions(limit: number) {
    const rows = this.check(
      await this.db.from('event_editions').select('id').order('updated_at', { ascending: false }).limit(limit),
      'listEditions',
    );
    const ids = (rows ?? []).map((r: any) => r.id as string);
    const loaded = new Map((await this.getEditions(ids)).map((e) => [e.id, e]));
    return ids.map((id) => loaded.get(id)).filter((e): e is Edition => Boolean(e));
  }

  async listEditionHeaders(
    opts?: number | { limit?: number; startDate?: string; seriesSlug?: string; year?: number; status?: CanonicalEditionStatusFilter },
  ): Promise<EditionHeader[]> {
    const normalized = typeof opts === 'number' ? { limit: opts } : (opts ?? {});
    const limit = Math.max(0, Math.floor(normalized.limit ?? 500));
    const rows = this.check(
      await this.runWithEditionHeaderFallback(
        async (cols) => {
          let query: any = this.db.from('event_editions').select(cols);
          if (normalized.startDate) query = query.eq('start_date', normalized.startDate);
          if (normalized.seriesSlug) query = query.eq('series_slug', normalized.seriesSlug);
          if (normalized.year !== undefined) query = query.eq('year', normalized.year);
          if (normalized.status === 'verified' || normalized.status === 'confirmed') query = query.in('status', ['verified', 'confirmed']);
          else if (normalized.status && normalized.status !== 'all') query = query.eq('status', normalized.status);
          return await query.order('updated_at', { ascending: false }).limit(limit);
        },
      ),
      'listEditionHeaders',
    ) as any[] | null;
    for (const r of rows ?? []) {
      if (typeof r?.series_slug === 'string' && r.series_slug) this.sharedCache.knownSeriesSlugs.add(r.series_slug);
    }
    return (rows ?? []).map((r: any) => this.toEditionHeader(r));
  }

  async listActSets(): Promise<ActSetRow[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db
          .from('performances')
          .select('edition_id, artist_key, slot_id, name, set, sources')
          .not('set', 'is', null)
          .order('edition_id')
          .order('id')
          .range(from, to),
      'listActSets',
    );
    return rows.map((r) => {
      const quote = Array.isArray(r.sources) ? r.sources[0]?.quotedSpan : undefined;
      return {
        editionId: r.edition_id,
        artistKey: r.artist_key,
        ...(r.slot_id ? { slotId: r.slot_id } : {}),
        name: r.name,
        set: r.set,
        ...(typeof quote === 'string' && quote ? { quote } : {}),
      };
    });
  }

  async listEditionArtistRefs(opts: { editionIds?: string[]; artistKey?: string; verifiedOnly?: boolean } = {}): Promise<EditionArtistRef[]> {
    const out: EditionArtistRef[] = [];
    const mapRow = (r: any): EditionArtistRef => ({
      editionId: r.edition_id,
      artistKey: r.artist_key,
      name: r.name,
      status: r.status,
    });
    if (opts.editionIds) {
      if (!opts.editionIds.length) return out;
      for (let i = 0; i < opts.editionIds.length; i += 100) {
        const chunk = opts.editionIds.slice(i, i + 100);
        for (let from = 0; ; from += 1000) {
          let q: any = this.db
            .from('performances')
            .select(opts.verifiedOnly ? 'edition_id, artist_key, name, status, event_editions!inner(status)' : 'edition_id, artist_key, name, status')
            .in('edition_id', chunk);
          if (opts.artistKey) q = q.eq('artist_key', opts.artistKey);
          if (opts.verifiedOnly) q = q.in('event_editions.status', ['verified', 'confirmed']);
          const page = (this.check(await q.order('edition_id').order('artist_key').range(from, from + 999), 'listEditionArtistRefs') ?? []) as any[];
          for (const r of page) out.push(mapRow(r));
          if (page.length < 1000) break;
        }
      }
      return out;
    }
    for (let from = 0; ; from += 1000) {
      let q: any = this.db
        .from('performances')
        .select(opts.verifiedOnly ? 'edition_id, artist_key, name, status, event_editions!inner(status)' : 'edition_id, artist_key, name, status');
      if (opts.artistKey) q = q.eq('artist_key', opts.artistKey);
      if (opts.verifiedOnly) q = q.in('event_editions.status', ['verified', 'confirmed']);
      const page = (this.check(await q.order('edition_id').order('artist_key').range(from, from + 999), 'listEditionArtistRefs') ?? []) as any[];
      for (const r of page) out.push(mapRow(r));
      if (page.length < 1000) break;
    }
    return out;
  }

  // Narrows in the database with ilike on the longest typed word (including series name, brand, aliases,
  // city, subtitle, venue, and venue_aliases), then applies suggestEditionMatches in code so both stores agree.
  async suggestEditions(query: string, opts: SuggestEditionOptions) {
    if (!isEditionSuggestQuery(query)) return [];
    const words = normalizeName(query).split(' ').filter((t) => t && !/^\d{4}$/.test(t));
    if (words.length === 0) return [];
    const longest = words.reduce((a, b) => (b.length > a.length ? b : a));
    const escaped = longest.replace(/[\\%_*]/g, '\\$&').replace(/"/g, '\\"');
    const pattern = `"%${escaped}%"`;

    let matchingSlugs: string[] = [];
    if (typeof (this.db as any).rpc === 'function') {
      const series = await this.listSeries({ query: longest, limit: 60 });
      matchingSlugs = series.map((s) => s.slug);
    } else {
      const sRows = this.check(
        await this.db.from('event_series').select('slug').or(`name.ilike.${pattern},brand.ilike.${pattern}`).limit(60),
        'suggestEditions series',
      );
      matchingSlugs = (sRows ?? []).map((r: any) => r.slug as string);
    }

    const venueAliasMap = new Map<string, string[]>();
    const vaQuery = this.db.from('venue_aliases').select('venue_id, alias_normalized');
    if (typeof (vaQuery as any).ilike === 'function') {
      const vaRes = await (vaQuery as any).ilike('alias_normalized', pattern).limit(30);
      if (!vaRes.error && Array.isArray(vaRes.data)) {
        for (const r of vaRes.data as Array<{ venue_id?: string; alias_normalized?: string }>) {
          if (!r.venue_id || !r.alias_normalized) continue;
          const list = venueAliasMap.get(r.venue_id) ?? [];
          list.push(r.alias_normalized);
          venueAliasMap.set(r.venue_id, list);
        }
      }
    }

    const orParts = [
      `name.ilike.${pattern}`,
      `series_slug.ilike.${pattern}`,
      `city.ilike.${pattern}`,
      `subtitle.ilike.${pattern}`,
      `venue.ilike.${pattern}`,
    ];
    if (matchingSlugs.length > 0) {
      const quoted = matchingSlugs.map((s) => `"${s.replace(/"/g, '\\"')}"`).join(',');
      orParts.push(`series_slug.in.(${quoted})`);
    }
    if (venueAliasMap.size > 0) {
      const quotedVenues = [...venueAliasMap.keys()].map((v) => `"${v.replace(/"/g, '\\"')}"`).join(',');
      orParts.push(`venue_id.in.(${quotedVenues})`);
    }

    const rows = this.check(
      await this.runWithEditionHeaderFallback(
        async (cols) =>
          await this.db
            .from('event_editions')
            .select(cols)
            .in('status', ['confirmed', 'verified'])
            .or(orParts.join(','))
            // Bound the editions loaded per keystroke; newest first so recent editions are kept.
            .order('start_date', { ascending: false, nullsFirst: false })
            .limit(60),
      ),
      'suggestEditions',
    );
    const candidates = (rows ?? []).map((r: any) => {
      const header = this.toEditionHeader(r);
      const venueAliases = header.venueId ? venueAliasMap.get(header.venueId) : undefined;
      return venueAliases?.length ? { ...header, venueAliases } : header;
    });
    const suggestions = suggestEditionMatches(candidates, query, opts);
    if (!suggestions.length) return [];
    const matchedIds = suggestions.map((s) => s.id);
    const facts = await this.editionLineupFacts(matchedIds);
    for (const s of suggestions) s.actCount = facts[s.id]?.acts ?? 0;
    return suggestions;
  }

  async listCanonicalEditionsPage(options: CanonicalEditionPageOptions) {
    const queryText = (options.query ?? '').trim();
    const limit = Math.max(0, Math.min(200, Math.floor(options.limit)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const sort = options.sort ?? 'recent';
    const result = await this.runWithEditionHeaderFallback(
      async (cols) => {
        let query = this.db.from('event_editions').select(cols, { count: 'exact' });
        if (options.status === 'verified' || options.status === 'confirmed') query = query.in('status', ['verified', 'confirmed']);
        else if (options.status && options.status !== 'all') query = query.eq('status', options.status);
        if (queryText) {
          const escaped = queryText.replace(/[\\%_*]/g, '\\$&').replace(/"/g, '\\"');
          const pattern = `"%${escaped}%"`;
          query = query.or(`name.ilike.${pattern},series_slug.ilike.${pattern},venue.ilike.${pattern}`);
        }
        const ordered =
          sort === 'az'
            ? query.order('name', { ascending: true }).order('year', { ascending: false }).order('id', { ascending: true })
            : sort === 'za'
              ? query.order('name', { ascending: false }).order('year', { ascending: false }).order('id', { ascending: true })
              : query.order('year', { ascending: false }).order('name', { ascending: true }).order('id', { ascending: true });
        return limit === 0 ? await ordered.limit(0) : await ordered.range(offset, offset + limit - 1);
      },
    );
    const rows = this.check(result, 'listCanonicalEditionsPage') ?? [];
    if (result.count === null) throw new Error('Supabase listCanonicalEditionsPage did not return an exact count.');
    if (!rows.length) {
      return { editions: [], total: result.count, hasMore: result.count > offset };
    }
    const ids = rows.map((row: any) => row.id as string);
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
    const perfsByEdition = new Map<string, any[]>();
    await Promise.all(
      chunks.map(async (chunk) => {
        for (let from = 0; ; from += 1000) {
          const page = this.check(
            await this.db
              .from('performances')
              .select('edition_id, artist_key, name, days, stages, status, billing, confidence')
              .in('edition_id', chunk)
              .order('edition_id')
              .order('artist_key')
              .range(from, from + 999),
            'listCanonicalEditionsPage performances',
          );
          for (const p of page ?? []) {
            const list = perfsByEdition.get(p.edition_id);
            if (list) list.push(p);
            else perfsByEdition.set(p.edition_id, [p]);
          }
          if ((page ?? []).length < 1000) break;
        }
      }),
    );
    return {
      editions: rows.map((r: any) => this.toEdition(r, perfsByEdition.get(r.id) ?? [])),
      total: result.count,
      hasMore: result.count > offset + rows.length,
    };
  }

  async stampUnsetWeekend(editionId: string, weekend: number): Promise<number> {
    const { data, error } = await this.db.rpc('stamp_unset_event_weekend', {
      p_edition_id: editionId,
      p_weekend: weekend,
    });
    if (error) throw dbError(error, `stampUnsetWeekend (apply 0045_canonical_series_brand_weekends.sql): ${error.message}`);
    return Number(data ?? 0);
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

  async getAliases() {
    const rows = await this.paginate<any>(
      (from, to) => this.db.from('artist_aliases').select('*').order('alias_normalized').range(from, to),
      'getAliases',
    );
    const out: Record<string, string> = {};
    for (const r of rows) out[r.alias_normalized] = r.canonical_name;
    return out;
  }

  async putAliases(aliases: Record<string, string>) {
    const rows = Object.entries(aliases).map(([alias, name]) => ({ alias_normalized: alias, canonical_name: name }));
    if (rows.length) this.check(await this.db.from('artist_aliases').upsert(rows), 'putAliases');
  }

  async deleteAlias(alias: string) {
    this.check(await this.db.from('artist_aliases').delete().eq('alias_normalized', alias), 'deleteAlias');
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
    const headers: EditionHeader[] = (Array.isArray(raw.headers) ? raw.headers : []).map((r: any) => this.toEditionHeader(r));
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

  private rowToArtist(r: any): ArtistIdentity {
    return {
      key: r.key,
      name: r.name,
      mbid: r.mbid ?? undefined,
      resolvedAt: r.resolved_at ?? undefined,
      ...(r.alter_ego_of ? { alterEgoOf: r.alter_ego_of } : {}),
    };
  }

  private static readonly ARTIST_COLUMNS = 'key, name, mbid, resolved_at, alter_ego_of';
  private static readonly PORTRAIT_LIST_COLUMNS =
    'artist_key, mbid, portrait_status, portrait_key, portrait_key_96, portrait_source, spotify_id, portrait_locked, portrait_error, portrait_key_lg, portrait_keep_small, updated_at';

  async verifiedArtistEditionCounts(): Promise<Map<string, number>> {
    if (typeof (this.db as any).rpc === 'function') {
      const res = await this.db.rpc('canonical_artist_edition_counts');
      if (!res.error) {
        return new Map(
          ((res.data ?? []) as Array<{ artist_key: string; edition_count: number }>).map((r) => [
            r.artist_key,
            Number(r.edition_count ?? 0),
          ]),
        );
      }
      const err = res.error as { code?: string; message?: string };
      const msg = err.message ?? '';
      const missingRpc =
        err.code === '42883' ||
        err.code === 'PGRST202' ||
        /could not find the function|does not exist/i.test(msg) ||
        (!err.code && /canonical_artist_edition_counts/i.test(msg));
      if (!missingRpc) {
        this.check(res as { data: unknown; error: { message: string } | null }, 'verifiedArtistEditionCounts');
      }
    }
    const counts = new Map<string, number>();
    for (const ref of await this.listEditionArtistRefs({ verifiedOnly: true })) {
      counts.set(ref.artistKey, (counts.get(ref.artistKey) ?? 0) + 1);
    }
    return counts;
  }

  async getArtist(key: string) {
    const r = this.check(
      await this.db.from('canonical_artists').select(SupabaseLineupStore.ARTIST_COLUMNS).eq('key', key).maybeSingle(),
      'getArtist',
    );
    return r ? this.rowToArtist(r) : null;
  }

  async resolveArtistKey(normalized: string): Promise<string | null> {
    if (!normalized) return null;
    const alias = this.check(
      await this.db.from('artist_aliases').select('canonical_name').eq('alias_normalized', normalized).maybeSingle(),
      'resolveArtistKey alias',
    ) as { canonical_name?: string } | null;
    const target = alias?.canonical_name ? normalizeName(alias.canonical_name) || normalized : normalized;
    const artist = this.check(
      await this.db.from('canonical_artists').select('key').eq('key', target).maybeSingle(),
      'resolveArtistKey artist',
    ) as { key?: string } | null;
    return artist?.key ?? null;
  }

  async resolveArtistKeys(normalizedNames: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const unique = [...new Set(normalizedNames.map((n) => n.trim()).filter(Boolean))];
    if (!unique.length) return out;
    const directRows = (this.check(
      await this.db.from('canonical_artists').select('key').in('key', unique).limit(200),
      'resolveArtistKeys direct',
    ) as Array<{ key?: string }> | null) ?? [];
    for (const r of directRows) {
      if (r.key) out.set(r.key, r.key);
    }
    const unmatched = unique.filter((n) => !out.has(n));
    if (unmatched.length) {
      const aliasRows = (this.check(
        await this.db.from('artist_aliases').select('alias_normalized, canonical_name').in('alias_normalized', unmatched).limit(200),
        'resolveArtistKeys aliases',
      ) as Array<{ alias_normalized?: string; canonical_name?: string }> | null) ?? [];
      for (const r of aliasRows) {
        const aliasNorm = r.alias_normalized?.trim();
        const targetKey = r.canonical_name ? normalizeName(r.canonical_name) : '';
        if (aliasNorm && targetKey) out.set(aliasNorm, targetKey);
      }
    }
    return out;
  }

  async getArtists(keys: string[]) {
    const out: ArtistIdentity[] = [];
    // In chunks, so the query string stays short.
    for (let i = 0; i < keys.length; i += 200) {
      const rows = this.check(
        await this.db.from('canonical_artists').select(SupabaseLineupStore.ARTIST_COLUMNS).in('key', keys.slice(i, i + 200)),
        'getArtists',
      );
      for (const r of (rows ?? []) as any[]) out.push(this.rowToArtist(r));
    }
    return out;
  }

  async ensureArtists(list: ArtistIdentity[]) {
    const rows = [...new Map(list.map((a) => [a.key, { key: a.key, name: a.name }])).values()];
    if (!rows.length) return;
    this.check(
      await this.db.from('canonical_artists').upsert(rows, { onConflict: 'key', ignoreDuplicates: true }),
      'ensureArtists',
    );
  }

  async upsertArtist(a: ArtistIdentity) {
    const row: Record<string, unknown> = {
      key: a.key,
      name: a.name,
      mbid: a.mbid ?? null,
      resolved_at: a.resolvedAt ?? null,
      ...(a.alterEgoOf !== undefined ? { alter_ego_of: a.alterEgoOf || null } : {}),
    };
    const res = await this.db.from('canonical_artists').upsert(row);
    const err = res.error as { code?: string; message: string } | null;
    if (err && a.mbid && err.code === '23505' && /mbid/.test(err.message)) throw new ArtistIdTakenError(a.key, a.mbid);
    this.check(res, 'upsertArtist');
  }

  // Counts come from the canonical_community_counts() function (migration 0033),
  // which returns only a name key and a number.
  async communityCounts(): Promise<Map<string, number> | null> {
    const { data, error } = await this.db.rpc('canonical_community_counts');
    if (error) throw dbError(error, `Supabase communityCounts failed: ${error.message}`);
    return new Map((data ?? []).map((r: { name_key: string; member_count: number }) => [r.name_key, r.member_count]));
  }

  async listArtists() {
    const out: ArtistIdentity[] = [];
    for (let from = 0; ; from += 1000) {
      const rows = this.check(
        await this.db.from('canonical_artists').select(SupabaseLineupStore.ARTIST_COLUMNS).order('key').range(from, from + 999),
        'listArtists',
      );
      for (const r of (rows ?? []) as any[]) out.push(this.rowToArtist(r));
      if (!rows || rows.length < 1000) break;
    }
    return out;
  }

  async listArtistNames(): Promise<Array<{ key: string; name: string }>> {
    const out: Array<{ key: string; name: string }> = [];
    for (let from = 0; ; from += 1000) {
      const rows = this.check(
        await this.db.from('canonical_artists').select('key, name').order('key').range(from, from + 999),
        'listArtistNames',
      );
      for (const r of (rows ?? []) as Array<{ key: string; name: string }>) out.push({ key: r.key, name: r.name });
      if (!rows || rows.length < 1000) break;
    }
    return out;
  }

  async listLoggedEditionWeekends(): Promise<Array<{ editionId: string; weekend: number | null }>> {
    const out: Array<{ editionId: string; weekend: number | null }> = [];
    for (let from = 0; ; from += 1000) {
      const rows = this.check(
        await this.mine(
          this.own('logged_events')
            .select('edition_id, weekend')
            .is('deleted_at', null)
            .not('edition_id', 'is', null)
            .order('id')
            .range(from, from + 999),
        ),
        'listLoggedEditionWeekends',
      );
      for (const r of (rows ?? []) as Array<{ edition_id: string; weekend: number | null }>) {
        if (r.edition_id) out.push({ editionId: r.edition_id, weekend: r.weekend ?? null });
      }
      if (!rows || rows.length < 1000) break;
    }
    return out;
  }

  async listPerformanceBills(): Promise<Array<{ editionId: string; artistKey: string; stages: string[]; status?: string; slotId?: string }>> {
    const out: Array<{ editionId: string; artistKey: string; stages: string[]; status?: string; slotId?: string }> = [];
    for (let from = 0; ; from += 1000) {
      const rows = this.check(
        await this.db
          .from('performances')
          .select('edition_id, artist_key, stages, status, slot_id')
          .order('edition_id')
          .order('artist_key')
          .range(from, from + 999),
        'listPerformanceBills',
      );
      for (const r of (rows ?? []) as any[]) {
        out.push({
          editionId: r.edition_id,
          artistKey: r.artist_key,
          stages: Array.isArray(r.stages) ? r.stages : [],
          ...(r.status ? { status: r.status } : {}),
          ...(r.slot_id ? { slotId: r.slot_id } : {}),
        });
      }
      if (!rows || rows.length < 1000) break;
    }
    return out;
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

  async countArtistIdCollisions(): Promise<number> {
    const { count, error } = await this.db.from('artist_id_collisions').select('artist_key', { count: 'exact', head: true });
    if (error) throw dbError(error, `Supabase countArtistIdCollisions failed: ${error.message}`);
    return count ?? 0;
  }

  async listArtistIdCollisions(): Promise<[string, string][]> {
    const rows = await this.paginate<any>(
      (from, to) => this.db.from('artist_id_collisions').select('artist_key, other_key').order('artist_key').order('other_key').range(from, to),
      'listArtistIdCollisions',
    );
    return rows.map((r) => [r.artist_key, r.other_key]);
  }

  async recordArtistIdCollision(artistKey: string, mbid: string) {
    const holders = this.check(
      await this.db.from('canonical_artists').select('key').eq('mbid', mbid).limit(1),
      'recordArtistIdCollision holder',
    );
    const other = ((holders ?? []) as any[])[0]?.key as string | undefined;
    if (!other || other === artistKey) return;
    this.check(
      await this.db
        .from('artist_id_collisions')
        .upsert({ artist_key: artistKey, other_key: other, mbid, found_at: new Date().toISOString() }, { onConflict: 'artist_key,other_key' }),
      'recordArtistIdCollision',
    );
  }

  async listArtistNotSame(): Promise<[string, string][]> {
    const rows = await this.paginate<any>(
      (from, to) => this.db.from('artist_not_same').select('a_key, b_key').order('a_key').order('b_key').range(from, to),
      'listArtistNotSame',
    );
    return rows.map((r) => [r.a_key, r.b_key]);
  }

  async addArtistNotSame(pairs: [string, string][]) {
    const rows = pairs
      .map(([a, b]) => (a < b ? { a_key: a, b_key: b } : { a_key: b, b_key: a }))
      .filter((r) => r.a_key !== r.b_key);
    if (rows.length) this.check(await this.db.from('artist_not_same').upsert(rows, { onConflict: 'a_key,b_key' }), 'addArtistNotSame');
  }

  async deleteArtists(keys: string[]) {
    if (keys.length) this.check(await this.db.from('canonical_artists').delete().in('key', keys), 'deleteArtists');
  }

  // Canonical artist portraits (migration 0071, docs/specs/artist-portraits.md).
  private ownerPortraits(): void {
    if (this.scope && this.scope.role !== 'owner') throw new CanonicalStoreError('forbidden', 'Only the owner can do this.');
  }

  private rowToArtistPortrait(r: any): ArtistPortrait {
    return {
      artistKey: r.artist_key,
      ...(r.mbid != null ? { mbid: r.mbid } : {}),
      portraitStatus: r.portrait_status,
      ...(r.portrait_key != null ? { portraitKey: r.portrait_key } : {}),
      ...(r.portrait_key_96 != null ? { portraitKey96: r.portrait_key_96 } : {}),
      ...(r.portrait_source != null ? { portraitSource: r.portrait_source } : {}),
      ...(r.spotify_id != null ? { spotifyId: r.spotify_id } : {}),
      portraitLocked: Boolean(r.portrait_locked),
      ...(r.portrait_fetched_at != null ? { portraitFetchedAt: r.portrait_fetched_at } : {}),
      ...(r.portrait_error != null ? { portraitError: r.portrait_error } : {}),
      ...(r.source_url != null ? { sourceUrl: r.source_url } : {}),
      ...(r.width != null ? { width: Number(r.width) } : {}),
      ...(r.height != null ? { height: Number(r.height) } : {}),
      ...(r.mime != null ? { mime: r.mime } : {}),
      ...(r.retry_after != null ? { retryAfter: r.retry_after } : {}),
      ...(r.portrait_key_lg != null ? { portraitKeyLg: r.portrait_key_lg } : {}),
      ...(r.lg_width != null ? { lgWidth: Number(r.lg_width) } : {}),
      ...(r.portrait_keep_small ? { portraitKeepSmall: true } : {}),
      updatedAt: r.updated_at,
    };
  }

  private artistPortraitToRow(p: ArtistPortrait) {
    return {
      artist_key: p.artistKey,
      mbid: p.mbid ?? null,
      portrait_status: p.portraitStatus,
      portrait_key: p.portraitKey ?? null,
      portrait_key_96: p.portraitKey96 ?? null,
      portrait_source: p.portraitSource ?? null,
      spotify_id: p.spotifyId ?? null,
      portrait_locked: Boolean(p.portraitLocked),
      portrait_fetched_at: p.portraitFetchedAt ?? null,
      portrait_error: p.portraitError ?? null,
      source_url: p.sourceUrl ?? null,
      width: p.width ?? null,
      height: p.height ?? null,
      mime: p.mime ?? null,
      retry_after: p.retryAfter ?? null,
      portrait_key_lg: p.portraitKeyLg ?? null,
      lg_width: p.lgWidth ?? null,
      portrait_keep_small: Boolean(p.portraitKeepSmall),
      updated_at: p.updatedAt,
    };
  }

  async getArtistPortrait(artistKey: string): Promise<ArtistPortrait | null> {
    const r = this.check(
      await this.db.from('canonical_artist_portraits').select('*').eq('artist_key', artistKey).maybeSingle(),
      'getArtistPortrait',
    );
    return r ? this.rowToArtistPortrait(r) : null;
  }

  async getArtistPortraits(artistKeys: string[]): Promise<ArtistPortrait[]> {
    const unique = [...new Set(artistKeys)];
    const out: ArtistPortrait[] = [];
    for (let i = 0; i < unique.length; i += 200) {
      const rows = this.check(
        await this.db.from('canonical_artist_portraits').select('*').in('artist_key', unique.slice(i, i + 200)),
        'getArtistPortraits',
      );
      for (const r of (rows ?? []) as any[]) out.push(this.rowToArtistPortrait(r));
    }
    return out;
  }

  async listArtistPortraits(): Promise<ArtistPortrait[]> {
    const out: ArtistPortrait[] = [];
    for (let from = 0; ; from += 1000) {
      const rows = this.check(
        await this.db.from('canonical_artist_portraits').select(SupabaseLineupStore.PORTRAIT_LIST_COLUMNS).order('artist_key').range(from, from + 999),
        'listArtistPortraits',
      );
      for (const r of (rows ?? []) as any[]) out.push(this.rowToArtistPortrait(r));
      if (!rows || rows.length < 1000) break;
    }
    return out;
  }

  async upsertArtistPortrait(portrait: ArtistPortrait): Promise<void> {
    this.ownerPortraits();
    assertNoPersonalFields(portrait);
    this.check(
      await this.db.from('canonical_artist_portraits').upsert(this.artistPortraitToRow(portrait), { onConflict: 'artist_key' }),
      'upsertArtistPortrait',
    );
  }

  async upsertArtistPortraits(portraits: ArtistPortrait[]): Promise<void> {
    this.ownerPortraits();
    if (!portraits.length) return;
    assertNoPersonalFields(portraits);
    const deduped = [...new Map(portraits.map((p) => [p.artistKey, p])).values()];
    this.check(
      await this.db
        .from('canonical_artist_portraits')
        .upsert(deduped.map((p) => this.artistPortraitToRow(p)), { onConflict: 'artist_key' }),
      'upsertArtistPortraits',
    );
  }

  async deleteArtistPortrait(artistKey: string): Promise<void> {
    this.ownerPortraits();
    this.check(
      await this.db.from('canonical_artist_portraits').delete().eq('artist_key', artistKey),
      'deleteArtistPortrait',
    );
  }

  async listPortraitsNeedingLarge(limit: number): Promise<Array<{ artistKey: string; spotifyId: string }>> {
    const cap = Math.max(0, Math.floor(limit));
    if (cap === 0) return [];
    const rows = this.check(await this.db.rpc('portraits_needing_large', { p_limit: cap }), 'listPortraitsNeedingLarge');
    return ((rows ?? []) as any[])
      .filter((r) => r.artist_key && r.spotify_id)
      .map((r) => ({ artistKey: String(r.artist_key), spotifyId: String(r.spotify_id) }));
  }

  async listArtistsNeedingPortraits(limit: number, now: Date = new Date()): Promise<ArtistIdentity[]> {
    const cap = Math.max(0, Math.floor(limit));
    if (cap === 0) return [];
    if (typeof (this.db as any).rpc === 'function') {
      const res = await this.db.rpc('artists_needing_portraits', {
        p_limit: cap,
        p_now: now.toISOString(),
      });
      if (!res.error) {
        return ((res.data ?? []) as any[]).map((r) => this.rowToArtist(r));
      }
      const err = res.error as { code?: string; message?: string };
      const msg = err.message ?? '';
      const missingRpc =
        err.code === '42883' ||
        err.code === 'PGRST202' ||
        /could not find the function|does not exist/i.test(msg) ||
        (!err.code && /artists_needing_portraits/i.test(msg));
      if (!missingRpc) {
        this.check(res as { data: unknown; error: { message: string } | null }, 'listArtistsNeedingPortraits');
      }
    }
    const out: ArtistIdentity[] = [];
    for (let from = 0; out.length < cap; from += 1000) {
      const rows = this.check(
        await this.db
          .from('canonical_artists')
          .select('key, name, mbid, resolved_at, alter_ego_of, canonical_artist_portraits(mbid, portrait_status, portrait_locked, retry_after)')
          .not('mbid', 'is', null)
          .order('key')
          .range(from, from + 999),
        'listArtistsNeedingPortraits',
      ) as any[] | null;
      const page = rows ?? [];
      for (const r of page) {
        const rawPortrait = Array.isArray(r.canonical_artist_portraits)
          ? r.canonical_artist_portraits[0]
          : r.canonical_artist_portraits;
        const portrait = rawPortrait
          ? {
              mbid: rawPortrait.mbid ?? undefined,
              portraitStatus: rawPortrait.portrait_status,
              portraitLocked: Boolean(rawPortrait.portrait_locked),
              retryAfter: rawPortrait.retry_after ?? undefined,
            }
          : null;
        const artist = this.rowToArtist(r);
        if (artistNeedsPortrait(artist, portrait, now)) {
          out.push(artist);
          if (out.length >= cap) break;
        }
      }
      if (page.length < 1000) break;
    }
    return out;
  }

  async portraitHealthCounts(): Promise<PortraitHealthCounts> {
    const fetchEligibleKeys = async (): Promise<string[]> => {
      const keys: string[] = [];
      for (let from = 0; ; from += 1000) {
        const rows = this.check(
          await this.db.from('canonical_artists').select('key').not('mbid', 'is', null).order('key').range(from, from + 999),
          'portraitHealthCounts artists',
        ) as any[] | null;
        const page = rows ?? [];
        for (const r of page) keys.push(r.key);
        if (page.length < 1000) break;
      }
      return keys;
    };
    const fetchPortraitSummaries = async (): Promise<Array<Pick<ArtistPortrait, 'artistKey' | 'portraitStatus' | 'portraitSource'>>> => {
      const out: Array<Pick<ArtistPortrait, 'artistKey' | 'portraitStatus' | 'portraitSource'>> = [];
      for (let from = 0; ; from += 1000) {
        const rows = this.check(
          await this.db
            .from('canonical_artist_portraits')
            .select('artist_key, portrait_status, portrait_source')
            .order('artist_key')
            .range(from, from + 999),
          'portraitHealthCounts portraits',
        ) as any[] | null;
        const page = rows ?? [];
        for (const r of page) {
          out.push({
            artistKey: r.artist_key,
            portraitStatus: r.portrait_status,
            ...(r.portrait_source != null ? { portraitSource: r.portrait_source } : {}),
          });
        }
        if (page.length < 1000) break;
      }
      return out;
    };
    const [eligibleKeys, portraits] = await Promise.all([fetchEligibleKeys(), fetchPortraitSummaries()]);
    return computePortraitHealthCounts(eligibleKeys, portraits);
  }

  async artistPerformances(keys: string[]): Promise<ArtistPerformanceRow[]> {
    const out: ArtistPerformanceRow[] = [];
    for (let i = 0; i < keys.length; i += 200) {
      const chunk = keys.slice(i, i + 200);
      const rows = await this.paginate<any>(
        (from, to) => this.db.from('performances').select('*').in('artist_key', chunk).order('id').range(from, to),
        'artistPerformances',
      );
      for (const r of rows) out.push({ id: r.id, editionId: r.edition_id, ...this.toPerformance(r) });
    }
    return out;
  }

  // One containment query per key (jsonb @>), so the guests column needs no index for these rare owner edits.
  async guestPerformances(keys: string[]): Promise<ArtistPerformanceRow[]> {
    const out = new Map<string, ArtistPerformanceRow>();
    for (const key of [...new Set(keys)]) {
      const rows = await this.paginate<any>(
        (from, to) =>
          this.db.from('performances').select('*').filter('guests', 'cs', JSON.stringify([{ artistKey: key }])).order('id').range(from, to),
        'guestPerformances',
      );
      for (const r of rows) out.set(r.id, { id: r.id, editionId: r.edition_id, ...this.toPerformance(r) });
    }
    return [...out.values()];
  }

  // Canonical artist apply and Undo (migration 0037). The RPCs check the owner, the fingerprint and the
  // current state themselves, under row locks. This side sends named parameters and maps the error codes.
  // Migrations 0067 and 0090 restrict these SECURITY DEFINER RPCs to service_role, so enforce the owner
  // check here and invoke them via this.db (matching every other RPC in SupabaseLineupStore).
  // canonicalUserId() still passes p_user_id so owner-scoped tables stay scoped to the owner.
  private canonicalClient(): SupabaseClient {
    if (this.scope && this.scope.role !== 'owner') throw new CanonicalStoreError('forbidden', 'Only the owner can do this.');
    return this.db;
  }

  private canonicalUserId(): string | null {
    return this.scope ? this.scope.userId : null;
  }

  private canonicalRpcError(error: { code?: string; message: string }, what: string): CanonicalStoreError {
    if (error.code === 'P0409') return new CanonicalStoreError('stale', error.message);
    if (error.code === '42501') return new CanonicalStoreError('forbidden', error.message);
    return new CanonicalStoreError('generic', `Supabase ${what} failed: ${error.message}`);
  }

  private readonly canonicalPortraitSnapshots = new Map<string, ArtistPortrait[]>();

  private rememberCanonicalPortraits(id: string, portraits: ArtistPortrait[]): void {
    this.canonicalPortraitSnapshots.set(id, portraits.map((p) => ({ ...p })));
    if (this.canonicalPortraitSnapshots.size > 100) {
      const oldest = this.canonicalPortraitSnapshots.keys().next().value;
      if (oldest !== undefined) this.canonicalPortraitSnapshots.delete(oldest);
    }
  }

  private async safeSnapshotPortraits(keys: string[]): Promise<ArtistPortrait[]> {
    const unique = [...new Set(keys.filter(Boolean))];
    if (!unique.length || typeof (this.db as any)?.from !== 'function') return [];
    try {
      return await this.getArtistPortraits(unique);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/does not exist|schema cache|not a function/i.test(msg)) return [];
      throw err;
    }
  }

  async canonicalArtistFingerprint(entry: SqlCanonicalEntry): Promise<string> {
    const { data, error } = await this.canonicalClient().rpc('canonical_artist_fingerprint', {
      p_entry: entry,
      p_user_id: this.canonicalUserId(),
    });
    if (error) throw this.canonicalRpcError(error, 'canonical_artist_fingerprint');
    if (typeof data !== 'string') throw new CanonicalStoreError('generic', 'Supabase canonical_artist_fingerprint returned no fingerprint.');
    return data;
  }

  async applyCanonicalArtistChange(entry: SqlCanonicalEntry, fingerprint: string): Promise<CanonicalApplyResult> {
    const client = this.canonicalClient();
    const beforeKeys = (entry?.canonical?.artists?.before ?? []).map((a) => a.key);
    const afterKeys = (entry?.canonical?.artists?.after ?? []).map((a) => a.key);
    const touchedKeys = entry?.canonical
      ? [...new Set([entry.canonical.key, ...beforeKeys, ...afterKeys])]
      : [];
    const beforePortraits = await this.safeSnapshotPortraits(touchedKeys);

    const { data, error } = await client.rpc('canonical_apply_artist_change', {
      p_fingerprint: fingerprint,
      p_entry: entry,
      p_user_id: this.canonicalUserId(),
    });
    if (error) throw this.canonicalRpcError(error, 'canonical_apply_artist_change');

    // 0037 deletes and re-inserts canonical_artists rows for every key in artists.before, triggering
    // ON DELETE CASCADE on canonical_artist_portraits. Restore/carry portraits inside runReserved() (§6.3).
    if (entry?.canonical && beforePortraits.length > 0) {
      this.rememberCanonicalPortraits(entry.id, beforePortraits);
      const toRestore = portraitsForCanonicalApply({
        operation: entry.operation,
        key: entry.canonical.key,
        beforeKeys,
        afterKeys,
        beforePortraits,
      });
      if (toRestore.length > 0) {
        await runReserved(() => this.upsertArtistPortraits(toRestore));
      }
    }
    return data as CanonicalApplyResult;
  }

  async undoCanonicalArtistChange(historyId: string): Promise<CanonicalUndoResult> {
    const client = this.canonicalClient();
    type UndoHistoryEntry = {
      operation: CanonicalOperation;
      canonical?: { key: string; artists?: { before?: Array<{ key: string }>; after?: Array<{ key: string }> } };
    };
    let histEntry: UndoHistoryEntry | null = null;
    if (typeof (this.db as any)?.from === 'function') {
      try {
        const hist = await this.getEntityHistory(historyId);
        if (hist && isCanonicalOperation(hist.operation) && hist.canonical) {
          histEntry = hist as unknown as UndoHistoryEntry;
        }
      } catch {
        // Best-effort: tolerate minimal RPC-only test mocks without blocking undo.
      }
    }
    const beforeKeys = (histEntry?.canonical?.artists?.before ?? []).map((a) => a.key);
    const afterKeys = (histEntry?.canonical?.artists?.after ?? []).map((a) => a.key);
    const touchedKeys = histEntry?.canonical
      ? [...new Set([histEntry.canonical.key, ...beforeKeys, ...afterKeys])]
      : [];
    const currentPortraits = await this.safeSnapshotPortraits(touchedKeys);

    const { data, error } = await client.rpc('canonical_undo_artist_change', {
      p_history_id: historyId,
      p_user_id: this.canonicalUserId(),
    });
    if (error) throw this.canonicalRpcError(error, 'canonical_undo_artist_change');

    // Restore pre-change portraits (or reverse-mapped current portraits) after 0037 undo cascade (§6.3).
    const savedBefore = this.canonicalPortraitSnapshots.get(historyId);
    if (histEntry?.canonical && (currentPortraits.length > 0 || (savedBefore && savedBefore.length > 0))) {
      const toRestore = portraitsForCanonicalUndo({
        operation: histEntry.operation,
        key: histEntry.canonical.key,
        beforeKeys,
        afterKeys,
        currentPortraits,
        savedBeforePortraits: savedBefore,
      });
      if (toRestore.length > 0) {
        await runReserved(() => this.upsertArtistPortraits(toRestore));
      }
    } else if (!histEntry?.canonical && savedBefore && savedBefore.length > 0) {
      await runReserved(() => this.upsertArtistPortraits(savedBefore));
    }
    this.canonicalPortraitSnapshots.delete(historyId);
    return data as CanonicalUndoResult;
  }

  // performances is keyed by `id` (migration 0029 replaced the (edition_id, artist_key) key), so there is no
  // unique constraint for an ON CONFLICT upsert. Replace each artist's rows in the given editions instead:
  // delete per artist key and chunk of editions, then insert the full rows.
  async putArtistPerformances(rows: ArtistEditionRow[]) {
    if (!rows.length) return;
    const byKey = new Map<string, ArtistEditionRow[]>();
    for (const r of rows) byKey.set(r.artistKey, [...(byKey.get(r.artistKey) ?? []), r]);
    for (const [artistKey, group] of byKey) {
      const editionIds = [...new Set(group.map((r) => r.editionId))];
      for (let i = 0; i < editionIds.length; i += 200) {
        this.check(
          await this.db.from('performances').delete().eq('artist_key', artistKey).in('edition_id', editionIds.slice(i, i + 200)),
          'putArtistPerformances clear',
        );
      }
      const inserts = group.map((r) => this.performanceRow(r.editionId, r));
      for (let i = 0; i < inserts.length; i += 200) {
        this.check(await this.db.from('performances').insert(inserts.slice(i, i + 200)), 'putArtistPerformances');
      }
    }
  }

  // One delete per artist key and chunk of editions, so a merge stays within a Worker's subrequest limit.
  async deleteArtistPerformances(rows: Array<{ editionId: string; artistKey: string }>) {
    const byKey = new Map<string, string[]>();
    for (const r of rows) byKey.set(r.artistKey, [...(byKey.get(r.artistKey) ?? []), r.editionId]);
    for (const [artistKey, editionIds] of byKey) {
      for (let i = 0; i < editionIds.length; i += 200) {
        this.check(
          await this.db.from('performances').delete().eq('artist_key', artistKey).in('edition_id', editionIds.slice(i, i + 200)),
          'deleteArtistPerformances',
        );
      }
    }
  }

  async listUnresolvedArtists(limit: number) {
    const rows = this.check(
      await this.db.from('canonical_artists').select('*').is('resolved_at', null).limit(limit),
      'listUnresolvedArtists',
    );
    return (rows ?? []).map((r: any): ArtistIdentity => ({
      key: r.key,
      name: r.name,
      mbid: r.mbid ?? undefined,
      ...(r.alter_ego_of ? { alterEgoOf: r.alter_ego_of } : {}),
    }));
  }

  // artist_genres (0013) is optional: only genres need it.
  // Every scope reads the shared artist_genres through the service client. A
  // member (not the owner) also gets their own additions from
  // user_artist_genres (0020), as source 'added', and writes only those.
  private get memberGenres(): boolean {
    return Boolean(this.scope && this.scope.role !== 'owner');
  }

  // Shared genre writes, the change log and the seen-act list are owner and system only.
  private ownerGenres(): void {
    if (this.memberGenres) throw new CanonicalStoreError('forbidden', 'Only the owner can do this.');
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

  async runArtistCleanup(
    rows: ArtistCleanupRow[],
    opts: { dryRun: boolean; actor: string; reason: string },
  ): Promise<ArtistCleanupReport> {
    this.ownerGenres();

    // §6.3 cascade-delete protection (dry-run = false only): snapshot portraits for all
    // source and target keys of merge_duplicate / remap_set / rename rows before the RPC.
    const carryRows = !opts.dryRun
      ? rows.filter((r) => r.status === 'merge_duplicate' || r.status === 'remap_set' || r.status === 'rename')
      : [];

    const byKey = new Map<string, ArtistIdentity>();
    const byMbid = new Map<string, ArtistIdentity>();
    const byName = new Map<string, ArtistIdentity>();
    let beforePortraits: ArtistPortrait[] = [];

    if (carryRows.length > 0 && typeof (this.db as any)?.from === 'function') {
      const candidateKeys = new Set<string>();
      const candidateMbids = new Set<string>();
      for (const r of carryRows) {
        if (r.artistKey) candidateKeys.add(r.artistKey);
        const normArtist = normalizeName(r.artist);
        if (normArtist) candidateKeys.add(normArtist);
        if (r.canonicalTargetKey) candidateKeys.add(r.canonicalTargetKey);
        if (r.canonicalNewKey) candidateKeys.add(r.canonicalNewKey);
        const normCanonical = normalizeName(r.canonicalArtist);
        if (normCanonical) candidateKeys.add(normCanonical);
        if (r.mbid) candidateMbids.add(r.mbid);
        if (r.canonicalKey.startsWith('mbid:')) candidateMbids.add(r.canonicalKey.slice('mbid:'.length));
        if (r.canonicalKey.startsWith('artist:')) {
          const k = normalizeName(r.canonicalKey.slice('artist:'.length));
          if (k) candidateKeys.add(k);
        }
      }
      try {
        const foundArtists = candidateKeys.size > 0 ? await this.getArtists([...candidateKeys]) : [];
        for (const a of foundArtists) {
          byKey.set(a.key, a);
          if (a.mbid) byMbid.set(a.mbid, a);
          if (!byName.has(a.name)) byName.set(a.name, a);
        }
        const missingMbids = [...candidateMbids].filter((m) => !byMbid.has(m));
        for (let i = 0; i < missingMbids.length; i += 200) {
          const extra = this.check(
            await this.db.from('canonical_artists').select('*').in('mbid', missingMbids.slice(i, i + 200)),
            'runArtistCleanup snapshot artists by mbid',
          );
          for (const raw of (extra ?? []) as any[]) {
            const a = this.rowToArtist(raw);
            byKey.set(a.key, a);
            if (a.mbid) byMbid.set(a.mbid, a);
            if (!byName.has(a.name)) byName.set(a.name, a);
            candidateKeys.add(a.key);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/does not exist|schema cache|not a function/i.test(msg)) throw err;
      }
      beforePortraits = await this.safeSnapshotPortraits([...candidateKeys]);
    }

    const { data, error } = await this.db.rpc('canonical_artist_cleanup', {
      p_rows: rows,
      p_dry_run: opts.dryRun,
      p_actor: opts.actor,
      p_reason: opts.reason,
      p_owner_user_id: this.scope?.userId ?? null,
    });
    if (error) throw dbError(error, `Supabase runArtistCleanup failed (apply 0061_artist_cleanup.sql): ${error.message}`);
    const report = data as ArtistCleanupReport;

    if (!opts.dryRun && beforePortraits.length > 0 && carryRows.length > 0) {
      const failedLines = new Set((report?.failedResolutions ?? []).map((f) => f.line));
      const working = new Map<string, ArtistPortrait>(beforePortraits.map((p) => [p.artistKey, { ...p }]));
      const dirtyTargets = new Set<string>();

      const resolveSrcKey = (r: ArtistCleanupRow): string | undefined => {
        if (r.mbid && byMbid.has(r.mbid)) return byMbid.get(r.mbid)!.key;
        if (byName.has(r.artist)) return byName.get(r.artist)!.key;
        if (r.artistKey && byKey.has(r.artistKey)) return byKey.get(r.artistKey)!.key;
        return r.artistKey || normalizeName(r.artist) || undefined;
      };

      const resolveTargetKey = (r: ArtistCleanupRow): string | undefined => {
        if (r.status === 'rename') {
          return r.canonicalNewKey || normalizeName(r.canonicalArtist) || undefined;
        }
        if (r.canonicalKey.startsWith('mbid:')) {
          const mbid = r.canonicalKey.slice('mbid:'.length);
          if (byMbid.has(mbid)) return byMbid.get(mbid)!.key;
        }
        if (r.canonicalKey.startsWith('artist:')) {
          const rawName = r.canonicalKey.slice('artist:'.length);
          if (byName.has(rawName)) return byName.get(rawName)!.key;
          const norm = normalizeName(rawName);
          if (norm) return norm;
        }
        return r.canonicalTargetKey || undefined;
      };

      const sorted = [...carryRows].sort(
        (a, b) => ARTIST_CLEANUP_ORDER.indexOf(a.status) - ARTIST_CLEANUP_ORDER.indexOf(b.status) || a.line - b.line,
      );
      for (const r of sorted) {
        if (failedLines.has(r.line)) continue;
        const srcKey = resolveSrcKey(r);
        const tgtKey = resolveTargetKey(r);
        if (!srcKey || !tgtKey || srcKey === tgtKey) continue;
        const srcP = working.get(srcKey);
        const tgtP = working.get(tgtKey);
        const chosen = pickMergedPortrait(tgtKey, srcP, tgtP);
        working.delete(srcKey);
        if (chosen) {
          working.set(tgtKey, chosen);
          dirtyTargets.add(tgtKey);
        }
      }

      const toRestore = [...dirtyTargets]
        .map((k) => working.get(k))
        .filter((p): p is ArtistPortrait => Boolean(p));
      if (toRestore.length > 0) {
        await runReserved(() => this.upsertArtistPortraits(toRestore));
      }
    }

    return report;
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
  async upsertVenue(v: { name: string; city?: string; region?: string; country?: string }): Promise<CanonicalVenue> {
    const id = venueIdFor(v, normalizeName);
    this.check(
      await this.db.from('canonical_venues').upsert(
        { id, name: v.name, city: v.city ?? null, region: v.region ?? null, country: v.country ?? null },
        { onConflict: 'id', ignoreDuplicates: true },
      ),
      'upsertVenue (apply 0041_shared_occurrences.sql)',
    );
    let row = this.check(await this.db.from('canonical_venues').select('*').eq('id', id).maybeSingle(), 'upsertVenue');
    if (!row) throw new Error('Supabase upsertVenue failed: venue not found after insert');
    const region = v.region?.trim();
    if (region && !(typeof row.region === 'string' && row.region.trim())) {
      this.check(await this.db.from('canonical_venues').update({ region }).eq('id', id).is('region', null), 'upsertVenue region');
      row = { ...row, region };
    }
    await this.addVenueAlias(id, normalizeName(v.name));
    return rowToVenue(row);
  }

  async listVenuesByAlias(aliasNormalized: string): Promise<CanonicalVenue[]> {
    const hits = this.check(
      await this.db.from('venue_aliases').select('venue_id').eq('alias_normalized', aliasNormalized).order('venue_id').limit(100),
      'listVenuesByAlias (apply 0041_shared_occurrences.sql)',
    ) as any[] | null;
    const ids = [...new Set((hits ?? []).map((r) => r.venue_id as string))];
    if (!ids.length) return [];
    const out: CanonicalVenue[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const rows = this.check(
        await this.db.from('canonical_venues').select('*').in('id', ids.slice(i, i + 100)).limit(100),
        'listVenuesByAlias',
      ) as any[] | null;
      for (const r of rows ?? []) out.push(rowToVenue(r));
    }
    return out;
  }

  async venueIdsInUse(ids: string[]): Promise<Set<string>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Set();
    const used = new Set<string>();
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const rows = await this.paginate<{ venue_id: string }>(
        (from, to) =>
          this.db.from('event_editions').select('venue_id').in('venue_id', chunk).order('id').range(from, to),
        'venueIdsInUse',
      );
      for (const r of rows) {
        if (r.venue_id) used.add(r.venue_id);
      }
    }
    return used;
  }

  async listVenuesByAliases(aliasesNormalized: string[]): Promise<Map<string, CanonicalVenue[]>> {
    const out = new Map<string, CanonicalVenue[]>();
    const unique = [...new Set(aliasesNormalized.filter(Boolean))];
    if (!unique.length) return out;
    const byAlias = new Map<string, Set<string>>();
    const allIds = new Set<string>();
    const CHUNK = 150;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const chunk = unique.slice(i, i + CHUNK);
      const hits = await this.paginate<any>(
        (from, to) =>
          this.db
            .from('venue_aliases')
            .select('alias_normalized, venue_id')
            .in('alias_normalized', chunk)
            .order('alias_normalized')
            .order('venue_id')
            .range(from, to),
        'listVenuesByAliases',
      );
      for (const h of hits) {
        const alias = h.alias_normalized as string;
        const vid = h.venue_id as string;
        let set = byAlias.get(alias);
        if (!set) byAlias.set(alias, (set = new Set()));
        set.add(vid);
        allIds.add(vid);
      }
    }
    if (!allIds.size) return out;
    const venuesById = new Map<string, CanonicalVenue>();
    const idList = [...allIds];
    for (let i = 0; i < idList.length; i += CHUNK) {
      const rows = this.check(
        await this.db.from('canonical_venues').select('*').in('id', idList.slice(i, i + CHUNK)).limit(CHUNK),
        'listVenuesByAliases venues',
      ) as any[] | null;
      for (const r of rows ?? []) {
        const v = rowToVenue(r);
        venuesById.set(v.id, v);
      }
    }
    for (const [alias, ids] of byAlias) {
      const list = [...ids].map((id) => venuesById.get(id)).filter((v): v is CanonicalVenue => Boolean(v));
      if (list.length) out.set(alias, list);
    }
    return out;
  }

  async listCanonicalVenues(): Promise<CanonicalVenue[]> {
    const rows = await this.paginate<any>(
      (from, to) => this.db.from('canonical_venues').select('*').order('id').range(from, to),
      'listCanonicalVenues',
    );
    return rows.map(rowToVenue);
  }

  async listCanonicalVenueNames(): Promise<string[]> {
    const rows = await this.paginate<{ name?: string }>(
      (from, to) => this.db.from('canonical_venues').select('name').order('id').range(from, to),
      'listCanonicalVenueNames',
    );
    return rows.map((r) => String(r.name ?? '')).filter(Boolean);
  }

  async listCanonicalArtistNames(): Promise<Array<{ key: string; name: string }>> {
    const out: Array<{ key: string; name: string }> = [];
    for (let from = 0; ; from += 1000) {
      const rows = (this.check(
        await this.db.from('canonical_artists').select('key, name').order('name').range(from, from + 999),
        'listCanonicalArtistNames',
      ) ?? []) as Array<{ key?: string; name?: string }>;
      for (const r of rows) {
        if (r.key && r.name) out.push({ key: r.key, name: r.name });
      }
      if (rows.length < 1000) return out;
    }
  }

  async listTourStopSiblings(seriesSlugs: string[]): Promise<Map<string, import('./types').TourStopSibling[]>> {
    const out = new Map<string, import('./types').TourStopSibling[]>();
    const unique = [...new Set(seriesSlugs.filter(Boolean))];
    if (!unique.length) return out;
    const CHUNK = 100;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const chunk = unique.slice(i, i + CHUNK);
      const rows = await this.paginate<{
        id: string;
        series_slug: string;
        start_date?: string | null;
        city?: string | null;
        venue?: string | null;
        format?: string | null;
        cancelled?: boolean | null;
      }>(
        (from, to) =>
          this.db
            .from('event_editions')
            .select('id, series_slug, start_date, city, venue, format, cancelled')
            .in('series_slug', chunk)
            .neq('status', 'draft')
            .order('start_date', { ascending: true })
            .order('id')
            .range(from, to),
        'listTourStopSiblings',
      );
      for (const r of rows) {
        const list = out.get(r.series_slug) ?? [];
        list.push({
          id: r.id,
          seriesSlug: r.series_slug,
          ...(r.start_date ? { startDate: r.start_date } : {}),
          ...(r.city ? { city: r.city } : {}),
          ...(r.venue ? { venue: r.venue } : {}),
          ...(r.format ? { format: r.format } : {}),
          ...(r.cancelled === true ? { cancelled: true } : {}),
        });
        out.set(r.series_slug, list);
      }
    }
    return out;
  }

  async getVenueFormatMap(ids: string[]): Promise<Map<string, VenueFormatInfo>> {
    const out = new Map<string, VenueFormatInfo>();
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return out;
    const CHUNK = 150;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const res = await this.db
        .from('canonical_venues')
        .select('id, default_format, setting')
        .in('id', unique.slice(i, i + CHUNK));
      if (res.error) {
        if (/default_format|setting/i.test(res.error.message ?? '') && /does not exist|schema cache/i.test(res.error.message ?? '')) {
          return out;
        }
        this.check(res, 'getVenueFormatMap (apply 0086_venue_format_setting.sql)');
      }
      for (const r of (res.data as any[] | null) ?? []) {
        if (r.default_format || r.setting) {
          out.set(r.id, {
            id: r.id,
            ...(r.default_format ? { defaultFormat: r.default_format } : {}),
            ...(r.setting ? { setting: r.setting } : {}),
          });
        }
      }
    }
    return out;
  }

  async updateVenueFormat(
    venueId: string,
    patch: { defaultFormat?: string | null; setting?: CanonicalVenue['setting'] | null; region?: string | null },
  ): Promise<CanonicalVenue | null> {
    const body: Record<string, unknown> = {};
    if ('defaultFormat' in patch) body.default_format = patch.defaultFormat ?? null;
    if ('setting' in patch) body.setting = patch.setting ?? null;
    if ('region' in patch) body.region = patch.region ?? null;
    if (!Object.keys(body).length) {
      const row = this.check(
        await this.db.from('canonical_venues').select('id, name, city, region, country, default_format, setting, created_at').eq('id', venueId).maybeSingle(),
        'updateVenueFormat',
      );
      return row ? rowToVenue(row) : null;
    }
    const row = this.check(
      await this.db
        .from('canonical_venues')
        .update(body)
        .eq('id', venueId)
        .select('id, name, city, region, country, default_format, setting, created_at')
        .maybeSingle(),
      'updateVenueFormat (apply 0086_venue_format_setting.sql)',
    );
    return row ? rowToVenue(row) : null;
  }

  async listEditionsByVenueIds(venueIds: string[]) {
    const unique = [...new Set(venueIds.filter(Boolean))];
    if (!unique.length) return [];
    const rows = this.check(
      await this.db
        .from('event_editions')
        .select('id, name, year, start_date, venue, venue_id, status, cancelled')
        .in('venue_id', unique)
        .order('start_date', { ascending: false, nullsFirst: false })
        .limit(500),
      'listEditionsByVenueIds',
    ) as any[] | null;
    return (rows ?? []).map((r) => ({
      id: r.id as string,
      name: r.name as string,
      year: r.year as number,
      ...(r.start_date ? { startDate: r.start_date as string } : {}),
      ...(r.venue ? { venue: r.venue as string } : {}),
      venueId: r.venue_id as string,
      ...(r.status ? { status: r.status as EditionHeader['status'] } : {}),
      ...(r.cancelled ? { cancelled: true } : {}),
    }));
  }

  async listEditionsByPlace(place: { city: string; region?: string; country?: string }) {
    const city = place.city.trim();
    const wantCity = normalizeName(city);
    if (!wantCity) return [];
    const wantRegion = place.region?.trim() ? (regionCode(place.region) ?? normalizeName(place.region)) : undefined;
    const wantCountry = place.country?.trim() || undefined;
    const rows = this.check(
      await this.db
        .from('event_editions')
        .select('id, name, year, start_date, venue, city, region, country, status, cancelled')
        .ilike('city', `${city.replace(/[%_]/g, '\\$&')}%`)
        .order('start_date', { ascending: false, nullsFirst: false })
        .limit(500),
      'listEditionsByPlace',
    ) as any[] | null;
    return (rows ?? [])
      .filter((r) => {
        const rowCity = normalizeName(String(r.city ?? '').split(',')[0] ?? '');
        if (rowCity !== wantCity) return false;
        if (wantRegion && r.region) {
          const rowRegion = regionCode(String(r.region)) ?? normalizeName(String(r.region));
          if (rowRegion !== wantRegion) return false;
        }
        if (wantCountry && r.country && !sameCountry(String(r.country), wantCountry)) return false;
        return true;
      })
      .map((r) => ({
        id: r.id as string,
        name: r.name as string,
        year: r.year as number,
        ...(r.start_date ? { startDate: r.start_date as string } : {}),
        ...(r.venue ? { venue: r.venue as string } : {}),
        ...(r.status ? { status: r.status as EditionHeader['status'] } : {}),
        ...(r.cancelled ? { cancelled: true } : {}),
      }));
  }

  async listEditionsByArtistKey(artistKey: string) {
    const key = normalizeName(artistKey);
    if (!key) return [];
    const perfRows = this.check(
      await this.db
        .from('performances')
        .select('edition_id')
        .eq('artist_key', key)
        .neq('status', 'cancelled')
        .limit(1000),
      'listEditionsByArtistKey performances',
    ) as Array<{ edition_id: string }> | null;
    const ids = [...new Set((perfRows ?? []).map((r) => r.edition_id).filter(Boolean))];
    if (!ids.length) return [];
    const out: Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; status?: EditionHeader['status']; cancelled?: boolean }> = [];
    for (let i = 0; i < ids.length; i += 200) {
      const rows = this.check(
        await this.db
          .from('event_editions')
          .select('id, name, year, start_date, venue, status, cancelled')
          .in('id', ids.slice(i, i + 200)),
        'listEditionsByArtistKey editions',
      ) as any[] | null;
      for (const r of rows ?? []) {
        out.push({
          id: r.id as string,
          name: r.name as string,
          year: r.year as number,
          ...(r.start_date ? { startDate: r.start_date as string } : {}),
          ...(r.venue ? { venue: r.venue as string } : {}),
          ...(r.status ? { status: r.status as EditionHeader['status'] } : {}),
          ...(r.cancelled ? { cancelled: true } : {}),
        });
      }
    }
    return out.sort((a, b) => (b.startDate ?? `${b.year}`).localeCompare(a.startDate ?? `${a.year}`));
  }

  async findSeriesByAliases(phrases: string[]) {
    const uniquePhrases = [...new Set(phrases.map((p) => p.trim()).filter((p) => p.length >= 2))];
    if (!uniquePhrases.length) return [];
    const slugs = [...new Set(uniquePhrases.flatMap((p) => [seriesSlugFor(cleanSeriesName(p)), seriesSlugFor(p)]).filter(Boolean))];
    const cols = 'slug, name, kind, aliases, city, region';
    const bySlug = slugs.length
      ? (this.check(
          await this.db.from('event_series').select(cols).in('slug', slugs).limit(20),
          'findSeriesByAliases slugs',
        ) as any[] | null) ?? []
      : [];
    const rows = bySlug.length
      ? bySlug
      : (this.check(
          await this.db.from('event_series').select(cols).overlaps('aliases', uniquePhrases).limit(20),
          'findSeriesByAliases aliases',
        ) as any[] | null) ?? [];
    return rows.map((r) => ({
      slug: String(r.slug),
      name: String(r.name ?? r.slug),
      ...(r.kind ? { kind: String(r.kind) } : {}),
      ...(Array.isArray(r.aliases) && r.aliases.length ? { aliases: r.aliases.map(String) } : {}),
      ...(r.city ? { city: String(r.city) } : {}),
      ...(r.region ? { region: String(r.region) } : {}),
    }));
  }

  async findSeriesByNameOrAlias(phrases: string[]): Promise<SeriesRecord[]> {
    const uniqueRaw = [...new Set(phrases.map((p) => p.trim()).filter(Boolean))];
    if (!uniqueRaw.length) return [];
    const cleanedPhrases = [...new Set(uniqueRaw.map((p) => cleanSeriesName(p)).filter(Boolean))];
    const aliasVariants = [
      ...new Set(
        [...uniqueRaw, ...cleanedPhrases].flatMap((p) => [p, p.toLowerCase(), p.toUpperCase()]).filter(Boolean),
      ),
    ];
    const seen = new Map<string, SeriesRecord>();
    const addRows = (rows: any[] | null) => {
      for (const r of rows ?? []) {
        const rec = this.rowToSeries(r);
        if (!seen.has(rec.slug)) seen.set(rec.slug, rec);
      }
    };
    const queries = [
      ...cleanedPhrases.slice(0, 2).map(async (phrase) => {
        const escaped = phrase.replace(/[%_\\]/g, '\\$&');
        const rows = this.check(
          await this.db.from('event_series').select('*').ilike('name', `%${escaped}%`).limit(20),
          'findSeriesByNameOrAlias name',
        ) as any[] | null;
        addRows(rows);
      }),
      (async () => {
        if (!aliasVariants.length) return;
        const rows = this.check(
          await this.db.from('event_series').select('*').overlaps('aliases', aliasVariants).limit(20),
          'findSeriesByNameOrAlias aliases',
        ) as any[] | null;
        addRows(rows);
      })(),
    ];
    await Promise.all(queries);
    return [...seen.values()];
  }

  async listEditionsBySeriesSlugs(slugs: string[]) {
    const unique = [...new Set(slugs.filter(Boolean))];
    if (!unique.length) return [];
    const rows = this.check(
      await this.db
        .from('event_editions')
        .select('id, name, year, start_date, end_date, venue, city, region, country, status, cancelled')
        .in('series_slug', unique)
        .order('start_date', { ascending: false, nullsFirst: false })
        .limit(500),
      'listEditionsBySeriesSlugs',
    ) as any[] | null;
    return (rows ?? []).map((r) => ({
      id: r.id as string,
      name: r.name as string,
      year: r.year as number,
      ...(r.start_date ? { startDate: r.start_date as string } : {}),
      ...(r.end_date ? { endDate: r.end_date as string } : {}),
      ...(r.venue ? { venue: r.venue as string } : {}),
      ...(r.city ? { city: r.city as string } : {}),
      ...(r.region ? { region: r.region as string } : {}),
      ...(r.country ? { country: r.country as string } : {}),
      ...(r.status ? { status: r.status as EditionHeader['status'] } : {}),
      ...(r.cancelled ? { cancelled: true } : {}),
    }));
  }

  async listCatalogPlacesAndVenues() {
    const [venues, editions] = await Promise.all([
      this.paginate<{
        id: string;
        name: string;
        city: string | null;
        region: string | null;
        country: string | null;
      }>(
        (from, to) => this.db.from('canonical_venues').select('id, name, city, region, country').order('id').range(from, to),
        'listCatalogPlacesAndVenues venues',
      ),
      this.paginate<{
        city: string | null;
        region: string | null;
        country: string | null;
        venue_id: string | null;
      }>(
        (from, to) => this.db.from('event_editions').select('city, region, country, venue_id').order('id').range(from, to),
        'listCatalogPlacesAndVenues editions',
      ),
    ]);

    const placesByKey = new Map<string, { key: string; city: string; region?: string; country?: string; editionCount: number }>();
    const countsByVenueId = new Map<string, number>();
    for (const r of editions) {
      if (r.venue_id) countsByVenueId.set(r.venue_id, (countsByVenueId.get(r.venue_id) ?? 0) + 1);
      if (!r.city) continue;
      const rawCity = r.city.split(',')[0]?.trim() ?? '';
      if (!rawCity || !normalizeName(rawCity)) continue;
      const rawRegion = r.region?.trim() || undefined;
      const region = rawRegion ? (regionCode(rawRegion) ?? rawRegion) : undefined;
      const country = normalizeCountryDisplay(r.country);
      const key = normalizeName([rawCity, region, country].filter(Boolean).join(' '));
      const existing = placesByKey.get(key);
      if (existing) existing.editionCount += 1;
      else {
        placesByKey.set(key, {
          key,
          city: rawCity,
          ...(region ? { region } : {}),
          ...(country ? { country } : {}),
          editionCount: 1,
        });
      }
    }

    const venuesByName = new Map<string, { id: string; name: string; nameNormalized: string; city?: string; region?: string; country?: string; editionCount: number }>();
    for (const v of venues) {
      const count = countsByVenueId.get(v.id) ?? 0;
      if (count === 0) continue;
      const normKey = normalizeName(v.name);
      if (!normKey) continue;
      const existing = venuesByName.get(normKey);
      if (existing) {
        existing.editionCount += count;
      } else {
        const rawRegion = v.region?.trim() || undefined;
        const region = rawRegion ? (regionCode(rawRegion) ?? rawRegion) : undefined;
        const country = normalizeCountryDisplay(v.country);
        venuesByName.set(normKey, {
          id: v.id,
          name: v.name,
          nameNormalized: normKey,
          ...(v.city?.trim() ? { city: v.city.trim() } : {}),
          ...(region ? { region } : {}),
          ...(country ? { country } : {}),
          editionCount: count,
        });
      }
    }

    return { places: [...placesByKey.values()], venues: [...venuesByName.values()] };
  }

  async listCatalogPlaceSummaries() {
    const rows = await this.paginate<{ city: string | null; region: string | null; country: string | null }>(
      (from, to) => this.db.from('event_editions').select('city, region, country').not('city', 'is', null).order('id').range(from, to),
      'listCatalogPlaceSummaries',
    );
    const byKey = new Map<string, { key: string; city: string; region?: string; country?: string; editionCount: number }>();
    for (const r of rows) {
      const rawCity = (r.city ?? '').split(',')[0]?.trim() ?? '';
      if (!rawCity || !normalizeName(rawCity)) continue;
      const rawRegion = r.region?.trim() || undefined;
      const region = rawRegion ? (regionCode(rawRegion) ?? rawRegion) : undefined;
      const country = normalizeCountryDisplay(r.country);
      const key = normalizeName([rawCity, region, country].filter(Boolean).join(' '));
      const existing = byKey.get(key);
      if (existing) {
        existing.editionCount += 1;
      } else {
        byKey.set(key, {
          key,
          city: rawCity,
          ...(region ? { region } : {}),
          ...(country ? { country } : {}),
          editionCount: 1,
        });
      }
    }
    return [...byKey.values()];
  }

  async listCatalogVenueSummaries() {
    const [venues, editions] = await Promise.all([
      this.paginate<{
        id: string;
        name: string;
        city: string | null;
        region: string | null;
        country: string | null;
      }>(
        (from, to) => this.db.from('canonical_venues').select('id, name, city, region, country').order('id').range(from, to),
        'listCatalogVenueSummaries venues',
      ),
      this.paginate<{ venue_id: string }>(
        (from, to) => this.db.from('event_editions').select('venue_id').not('venue_id', 'is', null).order('id').range(from, to),
        'listCatalogVenueSummaries editions',
      ),
    ]);
    const countsById = new Map<string, number>();
    for (const e of editions) {
      countsById.set(e.venue_id, (countsById.get(e.venue_id) ?? 0) + 1);
    }
    const byName = new Map<string, { id: string; name: string; nameNormalized: string; city?: string; region?: string; country?: string; editionCount: number }>();
    for (const v of venues) {
      const count = countsById.get(v.id) ?? 0;
      if (count === 0) continue;
      const normKey = normalizeName(v.name);
      if (!normKey) continue;
      const existing = byName.get(normKey);
      if (existing) {
        existing.editionCount += count;
      } else {
        byName.set(normKey, {
          id: v.id,
          name: v.name,
          nameNormalized: normKey,
          ...(v.city ? { city: v.city } : {}),
          ...(v.region ? { region: v.region } : {}),
          ...(v.country ? { country: v.country } : {}),
          editionCount: count,
        });
      }
    }
    return [...byName.values()];
  }

  // One transaction: tour_commit (migration 0065) writes the batch, links, artists and change rows together.
  async commitTourBatch(batch: TourCommitBatch): Promise<TourCommitCounts> {
    const { data, error } = await this.db.rpc('tour_commit', { p_batch: batch });
    if (error) throw dbError(error, `commitTourBatch${tourMigrationHint(error.message)}: ${error.message}`);
    const r = (data ?? {}) as { links?: number; artists?: number; changes?: number };
    return { links: r.links ?? 0, artists: r.artists ?? 0, changes: r.changes ?? 0 };
  }

  async listTourLinks(seriesSlug: string): Promise<TourLinkRow[]> {
    return this.paginate<TourLinkRow>(
      (from, to) => this.db.from('tour_edition_links').select('*').eq('series_slug', seriesSlug).order('id').range(from, to),
      'listTourLinks',
    );
  }

  // Only an open placeholder can be linked; the update matches nothing when the link is already linked.
  async linkTourPlaceholder(linkId: string, editionId: string): Promise<TourLinkRow> {
    const rows = this.check(
      await this.db
        .from('tour_edition_links')
        .update({ edition_id: editionId })
        .eq('id', linkId)
        .is('edition_id', null)
        .select('*'),
      'linkTourPlaceholder',
    ) as TourLinkRow[];
    if (!rows.length) throw new EditionOccurrenceConflictError('That night is not an open placeholder.');
    return rows[0];
  }

  // tour_suggest (migration 0065): a year is the whole year; the function never offers a draft.
  async tourSuggest(q: TourStopQuery): Promise<TourStopCandidate[]> {
    const from = q.startDate ?? `${q.year}-01-01`;
    const to = q.startDate ?? `${q.year}-12-31`;
    const { data, error } = await this.db.rpc('tour_suggest', {
      p_artist_keys: q.artistKeys,
      p_place: q.place,
      p_from: from,
      p_to: to,
      p_exclude: q.exclude,
      p_limit: q.limit,
    });
    if (error) throw dbError(error, `tourSuggest${tourMigrationHint(error.message)}: ${error.message}`);
    return ((data ?? []) as any[]).map((r) => ({
      editionId: r.edition_id,
      name: r.name,
      ...(r.series_slug ? { seriesSlug: r.series_slug } : {}),
      ...(r.start_date ? { startDate: r.start_date } : {}),
      ...(r.end_date ? { endDate: r.end_date } : {}),
      ...(r.venue ? { venue: r.venue } : {}),
      ...(r.city ? { city: r.city } : {}),
      ...(r.region ? { region: r.region } : {}),
      ...(r.country ? { country: r.country } : {}),
      ...(r.subject_key ? { subjectKey: r.subject_key } : {}),
      placeScore: Number(r.place_score),
    }));
  }

  async listSeriesArtists(seriesSlug: string): Promise<SeriesArtistRow[]> {
    return this.paginate<SeriesArtistRow>(
      (from, to) =>
        this.db.from('series_artists').select('*').eq('series_slug', seriesSlug).order('artist_key').order('leg_name').range(from, to),
      'listSeriesArtists',
    );
  }

  async findVenueByAlias(aliasNormalized: string): Promise<CanonicalVenue | null> {
    const hits = this.check(
      await this.db.from('venue_aliases').select('venue_id').eq('alias_normalized', aliasNormalized).order('venue_id').limit(100),
      'findVenueByAlias (apply 0041_shared_occurrences.sql)',
    ) as any[] | null;
    const ids = [...new Set((hits ?? []).map((r) => r.venue_id as string))];
    if (ids.length !== 1) return null;
    const row = this.check(await this.db.from('canonical_venues').select('*').eq('id', ids[0]).maybeSingle(), 'findVenueByAlias');
    return row ? rowToVenue(row) : null;
  }

  // Aliases go in the URL 100 at a time, then one read of the venues they point to.
  async findVenuesByAliases(aliasesNormalized: string[]): Promise<Map<string, CanonicalVenue>> {
    const names = [...new Set(aliasesNormalized.filter(Boolean))];
    const idsByAlias = new Map<string, Set<string>>();
    for (let i = 0; i < names.length; i += 100) {
      const chunk = names.slice(i, i + 100);
      const hits = await this.paginate<any>(
        (from, to) =>
          this.db
            .from('venue_aliases')
            .select('alias_normalized, venue_id')
            .in('alias_normalized', chunk)
            .order('alias_normalized')
            .order('venue_id')
            .range(from, to),
        'findVenuesByAliases (apply 0041_shared_occurrences.sql)',
      );
      for (const h of hits) {
        const set = idsByAlias.get(h.alias_normalized) ?? new Set<string>();
        set.add(h.venue_id);
        idsByAlias.set(h.alias_normalized, set);
      }
    }
    const single = [...idsByAlias].filter(([, ids]) => ids.size === 1).map(([alias, ids]) => [alias, [...ids][0]] as const);
    const out = new Map<string, CanonicalVenue>();
    const venueIds = [...new Set(single.map(([, id]) => id))];
    const byId = new Map<string, CanonicalVenue>();
    for (let i = 0; i < venueIds.length; i += 100) {
      const rows = this.check(
        await this.db.from('canonical_venues').select('*').in('id', venueIds.slice(i, i + 100)).limit(100),
        'findVenuesByAliases',
      ) as any[] | null;
      for (const r of rows ?? []) byId.set(r.id, rowToVenue(r));
    }
    for (const [alias, id] of single) {
      const v = byId.get(id);
      if (v) out.set(alias, v);
    }
    return out;
  }

  async addVenueAlias(venueId: string, aliasNormalized: string, source?: string, externalId?: string): Promise<void> {
    if (source && externalId) {
      const held = this.check(await this.db.from('venue_aliases').select('venue_id').eq('source', source).eq('external_id', externalId).maybeSingle(), 'addVenueAlias') as any;
      if (held && held.venue_id !== venueId) throw new ExternalIdConflictError(source, externalId, held.venue_id);
    }
    this.check(
      await this.db.from('venue_aliases').upsert(
        { venue_id: venueId, alias_normalized: aliasNormalized, source: source ?? null, external_id: externalId ?? null },
        { onConflict: 'alias_normalized,venue_id', ignoreDuplicates: true },
      ),
      'addVenueAlias (apply 0041_shared_occurrences.sql)',
    );
  }

  async listAllVenueAliases(): Promise<Array<{ venueId: string; aliasNormalized: string }>> {
    const rows = await this.paginate<{ venue_id: string; alias_normalized: string }>(
      (from, to) =>
        this.db.from('venue_aliases').select('venue_id, alias_normalized').order('venue_id').order('alias_normalized').range(from, to),
      'listAllVenueAliases',
    );
    return rows.map((r) => ({ venueId: r.venue_id, aliasNormalized: r.alias_normalized }));
  }

  async repointVenueAliases(fromVenueIds: string[], toVenueId: string): Promise<number> {
    const uniqueFrom = [...new Set(fromVenueIds)].filter((id) => id && id !== toVenueId);
    if (!uniqueFrom.length) return 0;
    const rows: Array<{ alias_normalized: string }> = [];
    for (let i = 0; i < uniqueFrom.length; i += 100) {
      const chunk = uniqueFrom.slice(i, i + 100);
      const page = await this.paginate<{ alias_normalized: string }>(
        (from, to) =>
          this.db
            .from('venue_aliases')
            .select('alias_normalized')
            .in('venue_id', chunk)
            .order('venue_id')
            .order('alias_normalized')
            .range(from, to),
        'repointVenueAliases select',
      );
      rows.push(...page);
    }
    const aliases = [...new Set(rows.map((r) => r.alias_normalized).filter(Boolean))];
    if (!aliases.length) return 0;
    this.check(
      await this.db.from('venue_aliases').upsert(
        aliases.map((aliasNormalized) => ({
          venue_id: toVenueId,
          alias_normalized: aliasNormalized,
          source: null,
          external_id: null,
        })),
        { onConflict: 'alias_normalized,venue_id', ignoreDuplicates: true },
      ),
      'repointVenueAliases upsert',
    );
    this.check(
      await this.db.from('venue_aliases').delete().in('venue_id', uniqueFrom),
      'repointVenueAliases delete',
    );
    return aliases.length;
  }

  async findEditionByExternalId(source: string, externalId: string): Promise<Edition | null> {
    const hit = this.check(await this.db.from('edition_external_ids').select('edition_id').eq('source', source).eq('external_id', externalId).maybeSingle(), 'findEditionByExternalId (apply 0041_shared_occurrences.sql)') as any;
    return hit ? this.getEdition(hit.edition_id) : null;
  }

  async addEditionExternalId(editionId: string, source: string, externalId: string): Promise<'added' | 'exists'> {
    const held = this.check(await this.db.from('edition_external_ids').select('edition_id').eq('source', source).eq('external_id', externalId).maybeSingle(), 'addEditionExternalId (apply 0041_shared_occurrences.sql)') as any;
    if (held) {
      if (held.edition_id !== editionId) throw new ExternalIdConflictError(source, externalId, held.edition_id);
      return 'exists';
    }
    this.check(await this.db.from('edition_external_ids').insert({ edition_id: editionId, source, external_id: externalId }), 'addEditionExternalId');
    return 'added';
  }

  async recordEditionChange(c: { editionId: string; actor: string; reason?: string; before?: Record<string, unknown>; after?: Record<string, unknown> }): Promise<EditionChange> {
    assertNoPersonalFields(c.before);
    assertNoPersonalFields(c.after);
    const row: EditionChange = { id: crypto.randomUUID(), editionId: c.editionId, at: new Date().toISOString(), actor: c.actor || 'system', reason: c.reason, before: c.before, after: c.after };
    this.check(
      await this.db.from('edition_changes').insert({
        id: row.id, edition_id: row.editionId, at: row.at, actor: row.actor, reason: row.reason ?? null, before: row.before ?? null, after: row.after ?? null,
      }),
      'recordEditionChange (apply 0041_shared_occurrences.sql)',
    );
    return row;
  }

  async listEditionChanges(editionId: string): Promise<EditionChange[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db.from('edition_changes').select('*').eq('edition_id', editionId).order('at', { ascending: false }).order('id').range(from, to),
      'listEditionChanges (apply 0041_shared_occurrences.sql)',
    );
    return rows.map((r) => ({
      id: r.id, editionId: r.edition_id, at: r.at, actor: r.actor,
      reason: r.reason ?? undefined, before: r.before ?? undefined, after: r.after ?? undefined, undoneAt: r.undone_at ?? undefined,
    }));
  }

  async markChangeUndone(changeId: string): Promise<boolean> {
    const rows = this.check(
      await this.db.from('edition_changes').update({ undone_at: new Date().toISOString() }).eq('id', changeId).is('undone_at', null).select('id'),
      'markChangeUndone (apply 0041_shared_occurrences.sql)',
    ) as any[] | null;
    return (rows ?? []).length > 0;
  }

  async addEditionInference(i: NewEditionInference): Promise<EditionInference> {
    if (!i.reason || !i.reason.trim()) throw new Error('An inference needs a reason.');
    assertNoPersonalFields(i.value);
    assertNoPersonalFields(i.inputs);
    const row: EditionInference = { ...i, id: crypto.randomUUID(), status: 'active', createdAt: new Date().toISOString() };
    this.check(
      await this.db.from('edition_inferences').insert({
        id: row.id, edition_id: row.editionId, field: row.field, subject: row.subject ?? null, value: row.value ?? null, reason: row.reason, rule: row.rule,
        inputs: row.inputs, parents: row.parents, status: 'active', actor: row.actor, created_at: row.createdAt,
      }),
      'addEditionInference (apply 0055_edition_inferences.sql)',
    );
    return row;
  }

  async listEditionInferences(editionId: string): Promise<EditionInference[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db.from('edition_inferences').select('*').eq('edition_id', editionId).order('created_at', { ascending: false }).order('id').range(from, to),
      'listEditionInferences (apply 0055_edition_inferences.sql)',
    );
    return rows.map(mapEditionInference);
  }

  async listInferenceChildren(id: string): Promise<EditionInference[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db.from('edition_inferences').select('*').contains('parents', [id]).order('created_at', { ascending: false }).order('id').range(from, to),
      'listInferenceChildren (apply 0055_edition_inferences.sql)',
    );
    return rows.map(mapEditionInference);
  }

  async resolveEditionInference(id: string, r: { status: Exclude<InferenceStatus, 'active'>; by: string; reason: string }): Promise<EditionInference | null> {
    const rows = this.check(
      await this.db.from('edition_inferences').update({ status: r.status, resolved_at: new Date().toISOString(), resolved_by: r.by, resolved_reason: r.reason })
        .eq('id', id).eq('status', 'active').select('*'),
      'resolveEditionInference (apply 0055_edition_inferences.sql)',
    ) as any[] | null;
    return rows && rows.length ? mapEditionInference(rows[0]) : null;
  }

  async getEditionInference(id: string): Promise<EditionInference | null> {
    const rows = this.check(await this.db.from('edition_inferences').select('*').eq('id', id).limit(1), 'getEditionInference (apply 0055_edition_inferences.sql)') as any[] | null;
    return rows && rows.length ? mapEditionInference(rows[0]) : null;
  }

  async reactivateEditionInference(id: string, r: { by: string; reason: string }): Promise<EditionInference | null> {
    // The unique index refuses a second active row for the same slot; that error is raised to the caller.
    const rows = this.check(
      await this.db.from('edition_inferences').update({ status: 'active', resolved_at: null, resolved_by: null, resolved_reason: null })
        .eq('id', id).eq('status', 'confirmed').select('*'),
      `reactivateEditionInference (apply 0055_edition_inferences.sql) ${r.reason}`,
    ) as any[] | null;
    return rows && rows.length ? mapEditionInference(rows[0]) : null;
  }

  async listActiveInferences(): Promise<EditionInference[]> {
    const rows = this.check(
      await this.db.from('edition_inferences').select('*').eq('status', 'active').order('created_at', { ascending: false }).limit(200),
      'listActiveInferences (apply 0055_edition_inferences.sql)',
    ) as any[] | null;
    return (rows ?? []).map(mapEditionInference);
  }

  async addInferenceVote(inferenceId: string, memberId: string): Promise<InferenceVote> {
    const row = { id: crypto.randomUUID(), inference_id: inferenceId, member_id: memberId, created_at: new Date().toISOString() };
    // Upsert on the unique pair: a repeat tap changes nothing and returns the first vote.
    const rows = this.check(
      await this.db.from('inference_votes').upsert(row, { onConflict: 'inference_id,member_id', ignoreDuplicates: true }).select('*'),
      'addInferenceVote (apply 0057_inference_votes.sql)',
    ) as any[] | null;
    if (rows && rows.length) return mapInferenceVote(rows[0]);
    const existing = this.check(
      await this.db.from('inference_votes').select('*').eq('inference_id', inferenceId).eq('member_id', memberId).limit(1),
      'addInferenceVote (apply 0057_inference_votes.sql)',
    ) as any[] | null;
    return mapInferenceVote(existing![0]);
  }

  async listInferenceVotesFor(inferenceIds: string[]): Promise<InferenceVote[]> {
    const ids = [...new Set(inferenceIds)];
    const out: InferenceVote[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const rows = await this.paginate<any>(
        (from, to) =>
          this.db.from('inference_votes').select('*').in('inference_id', chunk).order('created_at', { ascending: true }).order('id').range(from, to),
        'listInferenceVotesFor (apply 0057_inference_votes.sql)',
      );
      out.push(...rows.map(mapInferenceVote));
    }
    return out;
  }

  async listInferenceVotes(inferenceId: string): Promise<InferenceVote[]> {
    const rows = await this.paginate<any>(
      (from, to) =>
        this.db.from('inference_votes').select('*').eq('inference_id', inferenceId).order('created_at', { ascending: true }).order('id').range(from, to),
      'listInferenceVotes (apply 0057_inference_votes.sql)',
    );
    return rows.map(mapInferenceVote);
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

  // Festivals import undo: one row is enough to keep the edition or series.
  private async anyRow(table: string, column: string, value: string, label: string): Promise<boolean> {
    const rows = this.check(await this.db.from(table).select(column).eq(column, value).limit(1), label) as any[] | null;
    return (rows ?? []).length > 0;
  }

  async editionInUse(id: string): Promise<boolean> {
    return (
      (await this.anyRow('logged_events', 'edition_id', id, 'editionInUse events')) ||
      (await this.anyRow('tour_edition_links', 'edition_id', id, 'editionInUse tour links'))
    );
  }

  // Acts and inferences go with it (on delete cascade). A table that refuses the delete leaves it in place.
  async deleteEdition(id: string): Promise<void> {
    this.check(await this.db.from('event_editions').delete().eq('id', id), 'deleteEdition');
  }

  async seriesInUse(slug: string): Promise<boolean> {
    return (
      (await this.anyRow('event_editions', 'series_slug', slug, 'seriesInUse editions')) ||
      (await this.anyRow('logged_events', 'series_slug', slug, 'seriesInUse events')) ||
      (await this.anyRow('tour_edition_links', 'series_slug', slug, 'seriesInUse tour links')) ||
      (await this.anyRow('series_artists', 'series_slug', slug, 'seriesInUse credits'))
    );
  }

  async deleteSeries(slug: string): Promise<void> {
    this.check(await this.db.from('event_series').delete().eq('slug', slug), 'deleteSeries');
  }

  // One atomic call (0042_merge_editions.sql). Param names are the SQL's own: keep_id, drop_id, p_actor, p_reason.
  async mergeEditions(keepId: string, dropId: string, actor: string, reason?: string): Promise<MergeSummary> {
    const { data, error } = await this.db.rpc('merge_editions', { keep_id: keepId, drop_id: dropId, p_actor: actor, p_reason: reason ?? null });
    if (error) throw dbError(error, `Merge failed, nothing was changed: ${error.message}${mergeMigrationHint(error.message)}`);
    return (data ?? {}) as MergeSummary;
  }
}

const rowToVenue = (r: any): CanonicalVenue => ({
  id: r.id,
  name: r.name,
  city: r.city ?? undefined,
  region: r.region ?? undefined,
  country: r.country ?? undefined,
  ...(r.default_format ? { defaultFormat: r.default_format } : {}),
  ...(r.setting ? { setting: r.setting } : {}),
  createdAt: r.created_at,
});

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

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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

// Names a migration only when the database says something is missing or out of date. A check that fails while
// merging tour-linked editions means 0066 (merge_editions moves tour links) is not applied yet.
export function mergeMigrationHint(message: string): string {
  if (/tour_edition_links_check/.test(message)) return ' (apply 0066_merge_editions_tour_links.sql)';
  if (/could not find the function|schema cache|does not exist/i.test(message)) return ' (apply 0066_merge_editions_tour_links.sql)';
  return '';
}

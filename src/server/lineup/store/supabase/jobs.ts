import type {
  BlocklistEntry,
  Correction,
  ExtractionExample,
  LookupJob,
  PerformerClaim,
  QuotaUsage,
  ReviewQueueItem,
  ReviewQueueKind,
  SourceDocument,
  SourceStat,
  SourceType,
} from '../../types';
import { assertNoPersonalFields, MAX_EXAMPLES_PER_DOMAIN, roundRobin, STALE_RUN_MS } from '../types';
import { dbError } from '../../budget';
import type { CachedResponse } from '../../responseCache';
import { SupabaseRepoBase } from './shared';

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

export class SupabaseJobsRepo extends SupabaseRepoBase {
  // Slim column projections for lookup_jobs so bulk/cron reads never transfer the multi-MB candidate JSONB.
  private static readonly JOB_DUE_COLUMNS =
    'id, kind, edition_key, status, stage, attempts, next_attempt_at, waiting_reason, last_error, discovery_done, edition_id, event_id, user_id, created_at, updated_at';
  private static readonly JOB_NO_CANDIDATE_COLUMNS =
    'id, kind, edition_key, status, stage, input, attempts, next_attempt_at, waiting_reason, last_error, pending_extraction, discovery_done, facts, edition_id, event_id, log, created_at, updated_at, user_id';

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

  async listJobs(limit: number) {
    const data = this.check(
      await this.mine(this.own('lookup_jobs').select('*')).order('created_at', { ascending: false }).limit(limit),
      'listJobs',
    );
    return (data ?? []).map((r) => this.rowToJob(r));
  }

  async findJobs(q: { kind: LookupJob['kind']; statuses?: LookupJob['status'][]; limit: number }) {
    const cols = q.kind === 'lineup' ? '*' : SupabaseJobsRepo.JOB_NO_CANDIDATE_COLUMNS;
    let query = this.own('lookup_jobs').select(cols).eq('kind', q.kind);
    if (q.statuses?.length) query = query.in('status', q.statuses);
    const data = this.check(await this.mine(query).order('created_at', { ascending: false }).limit(q.limit), 'findJobs');
    return (data ?? []).map((r) => this.rowToJob(r));
  }

  async listCanonicalJobs(limit: number) {
    const data = this.check(
      await this.mine(
        this.own('lookup_jobs')
          .select(SupabaseJobsRepo.JOB_NO_CANDIDATE_COLUMNS)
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
        .select(SupabaseJobsRepo.JOB_DUE_COLUMNS)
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

  async countNeedsReviewCanonicalJobs(): Promise<number> {
    const { count, error } = await this.mine(
      this.own('lookup_jobs').select('id', { count: 'exact', head: true }).is('event_id', null).eq('status', 'needs_review'),
    );
    if (error) throw dbError(error, `Supabase countNeedsReviewCanonicalJobs failed: ${error.message}`);
    return count ?? 0;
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

  // Review queue ----------------------------------------------------------

  async countOpenReviewItems(): Promise<number> {
    const { count, error } = await this.db.from('review_queue').select('id', { count: 'exact', head: true }).eq('status', 'open');
    if (error) throw dbError(error, `Supabase countOpenReviewItems failed: ${error.message}`);
    return count ?? 0;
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
}

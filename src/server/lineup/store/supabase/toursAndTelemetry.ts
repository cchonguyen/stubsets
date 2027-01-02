import type { ReaderRefreshSources } from '../../readerRefresh';
import type { AiCallRow, IngestTraceRow } from '../types';
import { EditionOccurrenceConflictError } from '../types';
import { dbError } from '../../budget';
import type { PreflightReply } from '../../../reader/guard';
import type { TourCommitBatch, TourCommitCounts, TourLinkRow } from '../../../tours/types';
import type { TourStopCandidate, TourStopQuery } from '../../../tours/match';
import { SupabaseRepoBase, tourMigrationHint } from './shared';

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

export class SupabaseToursAndTelemetryRepo extends SupabaseRepoBase {
  // Tours (0065) ----------------------------------------------------------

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

  // Reader refresh (owner tool) -------------------------------------------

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

  // Telemetry (0038, 0040, 0043) ------------------------------------------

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
}

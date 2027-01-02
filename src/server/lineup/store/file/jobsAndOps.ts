import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ReaderRefreshSources } from '../../readerRefresh';
import type { TourCommitBatch, TourCommitCounts, TourLinkRow } from '../../../tours/types';
import { tourStopCandidates, type TourEditionInput, type TourStopCandidate, type TourStopQuery } from '../../../tours/match';
import type {
  Correction,
  ExtractionExample,
  LookupJob,
  PerformerClaim,
  QuotaUsage,
  ReviewQueueItem,
  ReviewQueueKind,
  SourceDocument,
  SourceStat,
} from '../../types';
import type { CachedResponse } from '../../responseCache';
import {
  type AiCallRow,
  assertNoPersonalFields,
  EditionOccurrenceConflictError,
  type IngestTraceRow,
  isStaleRun,
  MAX_EXAMPLES_PER_DOMAIN,
  roundRobin,
} from '../types';
import { clone, FileRepoBase } from './shared';

export class FileJobsAndOpsRepo extends FileRepoBase {
  // Jobs, documents & claims ----------------------------------------------

  async createJob(job: LookupJob) {
    (await this.load()).jobs[job.id] = clone(job);
    await this.save();
  }

  async getJob(id: string) {
    const job = (await this.load()).jobs[id];
    return job ? clone(job) : null;
  }

  async updateJob(job: LookupJob) {
    (await this.load()).jobs[job.id] = clone(job);
    await this.save();
  }

  async closeStaleReviewJobs(editionId: string, editionKey: string, nowIso: string): Promise<number> {
    const state = await this.load();
    let closed = 0;
    for (const job of Object.values(state.jobs)) {
      if (job.status === 'needs_review' && !job.eventId && (job.editionId === editionId || job.editionKey === editionKey)) {
        job.status = 'confirmed';
        job.stage = 'done';
        job.editionId = editionId;
        job.updatedAt = nowIso;
        closed++;
      }
    }
    if (closed) await this.save();
    return closed;
  }

  async readerRefreshSources(): Promise<ReaderRefreshSources> {
    const state = await this.load();
    const readerClaims = state.claims.filter((c) => c.extractor.startsWith('gemini:')).map((c) => ({ jobId: c.jobId, documentId: c.documentId }));
    const ids = new Set(readerClaims.map((c) => c.jobId));
    const all = Object.values(state.jobs);
    const deepIds = new Set((state.aiCalls ?? []).filter((a) => a.feature === 'details_extract' && a.eventId).map((a) => a.eventId!));
    return clone({
      readerClaims,
      jobs: all.filter((j) => ids.has(j.id)).map((j) => ({ id: j.id, editionKey: j.editionKey, input: j.input, createdAt: j.createdAt })),
      emptyEditions: Object.values(state.editions)
        .filter((e) => e.performances.length === 0)
        .map((e) => ({ id: e.id, key: e.key, name: e.name, year: e.year, startDate: e.startDate, endDate: e.endDate, venue: e.venue, city: e.city, country: e.country })),
      refreshJobs: all.filter((j) => j.input.readerRefresh).map((j) => ({ id: j.id, editionKey: j.editionKey, status: j.status, mode: j.input.readerRefresh! })),
      deepSearches: [
        ...Object.values(state.editions).filter((e) => deepIds.has(e.id)).map((e) => ({ kind: 'edition' as const, id: e.id, name: e.name })),
        ...Object.values(state.events).filter((e) => deepIds.has(e.id)).map((e) => ({ kind: 'event' as const, id: e.id, name: e.name })),
      ],
    });
  }

  async listJobs(limit: number) {
    const jobs = Object.values((await this.load()).jobs);
    return clone(jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit));
  }

  async findJobs(q: { kind: LookupJob['kind']; statuses?: LookupJob['status'][]; limit: number }) {
    return (await this.listJobs(Number.MAX_SAFE_INTEGER)).filter((j) => j.kind === q.kind && (!q.statuses?.length || q.statuses.includes(j.status))).slice(0, q.limit);
  }

  async listCanonicalJobs(limit: number) {
    const jobs = Object.values((await this.load()).jobs).filter((j) => j.kind === 'lineup' && !j.eventId && j.status !== 'dismissed');
    return clone(jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit));
  }

  async getJobs(ids: string[]) {
    const jobs = (await this.load()).jobs;
    return clone(ids.map((id) => jobs[id]).filter(Boolean));
  }

  async dueJobs(now: Date, limit: number) {
    const iso = now.toISOString();
    const jobs = Object.values((await this.load()).jobs).filter(
      (j) =>
        ((j.status === 'queued' || j.status === 'waiting_quota') && (!j.nextAttemptAt || j.nextAttemptAt <= iso)) ||
        isStaleRun(j, now),
    );
    return clone(roundRobin(jobs, limit));
  }

  async putDocument(doc: SourceDocument) {
    const state = await this.load();
    const existing = Object.values(state.documents).find(
      (d) => d.url === doc.url && d.contentHash === doc.contentHash,
    );
    if (existing) return { ...existing, body: doc.body };
    const { body, ...meta } = doc;
    await fs.mkdir(path.dirname(this.docPath(doc.id)), { recursive: true });
    await fs.writeFile(this.docPath(doc.id), body);
    state.documents[doc.id] = meta;
    await this.save();
    return clone(doc);
  }

  async getDocument(id: string) {
    const meta = (await this.load()).documents[id];
    if (!meta) return null;
    const body = await fs.readFile(this.docPath(id), 'utf8').catch(() => '');
    return { ...clone(meta), body };
  }

  async addPerformerClaims(claims: PerformerClaim[]) {
    (await this.load()).claims.push(...clone(claims));
    await this.save();
  }

  async listPerformerClaims(jobId: string) {
    return clone((await this.load()).claims.filter((c) => c.jobId === jobId));
  }

  async findExtractedClaims(q: { editionKey: string; documentId: string; extractor: string; extractorVersion: string; excludeJobId: string }) {
    const state = await this.load();
    const jobIds = new Set(
      Object.values(state.jobs)
        .filter((j) => j.editionKey === q.editionKey && j.id !== q.excludeJobId)
        .map((j) => j.id),
    );
    const claims = state.claims.filter(
      (c) =>
        jobIds.has(c.jobId) && c.documentId === q.documentId && c.extractor === q.extractor && c.extractorVersion === q.extractorVersion,
    );
    // One earlier job's claims, so two cached runs are not added together.
    const first = claims[0]?.jobId;
    return clone(claims.filter((c) => c.jobId === first));
  }

  // Quota, learning & response cache --------------------------------------

  async getQuota(key: string) {
    const q = (await this.load()).quota[key];
    return q ? clone(q) : null;
  }

  async setQuota(usage: QuotaUsage) {
    (await this.load()).quota[usage.key] = clone(usage);
    await this.save();
  }

  async getBlocklist(domains: string[]) {
    return clone((await this.load()).blocklist.filter((b) => domains.includes(b.domain)));
  }

  async bumpBlocklist(entries: Array<{ domain: string; normalized: string }>) {
    const state = await this.load();
    for (const { domain, normalized } of entries) {
      const entry = state.blocklist.find((b) => b.domain === domain && b.normalized === normalized);
      if (entry) entry.rejections += 1;
      else state.blocklist.push({ domain, normalized, rejections: 1 });
    }
    await this.save();
  }

  async getSourceStats() {
    return clone((await this.load()).sourceStats);
  }

  async bumpSourceStats(deltas: SourceStat[]) {
    const state = await this.load();
    for (const d of deltas) {
      let stat = state.sourceStats.find((s) => s.sourceType === d.sourceType && s.scope === d.scope);
      if (!stat) {
        stat = { sourceType: d.sourceType, scope: d.scope, accepted: 0, rejected: 0 };
        state.sourceStats.push(stat);
      }
      stat.accepted += d.accepted;
      stat.rejected += d.rejected;
    }
    await this.save();
  }

  async addCorrections(corrections: Correction[]) {
    (await this.load()).corrections.push(...clone(corrections));
    await this.save();
  }

  async getExamples(domain: string) {
    return clone((await this.load()).examples.filter((e) => e.domain === domain));
  }

  async addExample(example: ExtractionExample) {
    const state = await this.load();
    state.examples.push(clone(example));
    const forDomain = state.examples.filter((e) => e.domain === example.domain);
    if (forDomain.length > MAX_EXAMPLES_PER_DOMAIN) {
      const oldest = forDomain.sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      state.examples = state.examples.filter((e) => e !== oldest);
    }
    await this.save();
  }

  async getCachedResponse(key: string, now: Date) {
    const hit = (await this.load()).responseCache?.[key];
    return hit && hit.expiresAt > now.toISOString() ? clone(hit) : null;
  }

  async putCachedResponse(entry: CachedResponse) {
    const state = await this.load();
    state.responseCache = { ...(state.responseCache ?? {}), [entry.key]: clone(entry) };
    await this.save();
  }

  async purgeCachedResponses(olderThan: string): Promise<number> {
    const state = await this.load();
    const cache = state.responseCache ?? {};
    let purged = 0;
    for (const [k, v] of Object.entries(cache)) {
      if (v.expiresAt < olderThan) {
        delete cache[k];
        purged++;
      }
    }
    if (purged) {
      state.responseCache = cache;
      await this.save();
    }
    return purged;
  }

  // Review queue ----------------------------------------------------------

  async addReviewItem(i: { kind: ReviewQueueKind; editionId?: string; eventId?: string; payload: Record<string, unknown> }) {
    assertNoPersonalFields(i.payload);
    const state = await this.load();
    const row: ReviewQueueItem = { id: crypto.randomUUID(), kind: i.kind, editionId: i.editionId, eventId: i.eventId, payload: clone(i.payload), status: 'open', createdAt: new Date().toISOString() };
    (state.reviewQueue ??= []).push(row);
    await this.save();
    return clone(row);
  }

  async enqueueReview(i: { kind: ReviewQueueKind; editionId?: string; eventId?: string; payload: Record<string, unknown> }) {
    return this.addReviewItem(i);
  }

  async getReviewItem(id: string): Promise<ReviewQueueItem | null> {
    const row = ((await this.load()).reviewQueue ?? []).find((r) => r.id === id);
    return row ? clone(row) : null;
  }

  async listReviewItems(q: { status?: string; kind?: ReviewQueueKind } = {}) {
    const rows = ((await this.load()).reviewQueue ?? []).filter((r) => (!q.status || r.status === q.status) && (!q.kind || r.kind === q.kind));
    return clone(rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  }

  async resolveReviewItem(id: string, resolvedBy: string, status: string) {
    const state = await this.load();
    const row = (state.reviewQueue ?? []).find((r) => r.id === id);
    if (!row || row.status !== 'open') return false;
    row.status = status;
    row.resolvedBy = resolvedBy;
    row.resolvedAt = new Date().toISOString();
    await this.save();
    return true;
  }

  // Tours -----------------------------------------------------------------

  // Tour tables. Mirrors tour_commit: a row whose key already exists is skipped; tour_changes only grows.
  async commitTourBatch(batch: TourCommitBatch): Promise<TourCommitCounts> {
    const state = await this.load();
    state.tourBatches ??= [];
    state.tourLinks ??= [];
    state.seriesArtists ??= [];
    state.tourChanges ??= [];
    let links = 0;
    let artists = 0;
    if (batch.batch && !state.tourBatches.some((b) => b.id === batch.batch!.id)) {
      state.tourBatches.push(clone(batch.batch));
    }
    for (const row of batch.links ?? []) {
      const clash = state.tourLinks.some(
        (l) =>
          l.id === row.id ||
          (row.edition_id
            ? l.series_slug === row.series_slug && l.edition_id === row.edition_id
            : l.series_slug === row.series_slug && l.placeholder_key === row.placeholder_key && l.edition_id === null),
      );
      if (!clash) {
        state.tourLinks.push(clone(row));
        links++;
      }
    }
    for (const row of batch.artists ?? []) {
      const clash = state.seriesArtists.some(
        (a) => a.series_slug === row.series_slug && a.artist_key === row.artist_key && a.leg_name === row.leg_name,
      );
      if (!clash) {
        state.seriesArtists.push(clone(row));
        artists++;
      }
    }
    const changes = batch.changes ?? [];
    for (const c of changes) state.tourChanges.push(clone(c));
    await this.save();
    return { links, artists, changes: changes.length };
  }

  async listTourLinks(seriesSlug: string): Promise<TourLinkRow[]> {
    const state = await this.load();
    return clone((state.tourLinks ?? []).filter((l) => l.series_slug === seriesSlug));
  }

  async linkTourPlaceholder(linkId: string, editionId: string): Promise<TourLinkRow> {
    const state = await this.load();
    const link = (state.tourLinks ?? []).find((l) => l.id === linkId);
    if (!link) throw new EditionOccurrenceConflictError('No such tour link.');
    if (link.edition_id) throw new EditionOccurrenceConflictError('That night is already linked to an edition.');
    const edition = state.editions[editionId];
    if (!edition || edition.status === 'draft' || edition.seriesSlug === link.series_slug) {
      throw new EditionOccurrenceConflictError('Pick a festival edition that is not part of this tour.');
    }
    link.edition_id = editionId;
    await this.save();
    return clone(link);
  }

  async tourSuggest(q: TourStopQuery): Promise<TourStopCandidate[]> {
    const state = await this.load();
    const editions: TourEditionInput[] = Object.values(state.editions).map((e) => {
      const full = this.enrichEdition(state, e);
      return {
        id: full.id,
        name: full.name,
        ...(full.seriesSlug ? { seriesSlug: full.seriesSlug } : {}),
        status: full.status,
        ...(full.startDate ? { startDate: full.startDate } : {}),
        ...(full.endDate ? { endDate: full.endDate } : {}),
        ...(full.weekends ? { weekends: full.weekends } : {}),
        ...(full.venue ? { venue: full.venue } : {}),
        venueAliases: (state.venueAliases ?? []).filter((a) => full.venueId && a.venueId === full.venueId).map((a) => a.aliasNormalized),
        ...(full.city ? { city: full.city } : {}),
        ...(full.region ? { region: full.region } : {}),
        ...(full.country ? { country: full.country } : {}),
        ...(full.subjectKey ? { subjectKey: full.subjectKey } : {}),
        ...(full.cancelled ? { cancelled: true } : {}),
        artistKeys: full.performances.map((p) => p.artistKey),
      };
    });
    return clone(tourStopCandidates(editions, q));
  }

  // Telemetry -------------------------------------------------------------

  async addAiCall(row: AiCallRow) {
    const state = await this.load();
    state.aiCalls = [...(state.aiCalls ?? []), clone(row)];
    await this.save();
  }

  async listAiCalls(limit: number) {
    const rows = [...((await this.load()).aiCalls ?? [])];
    return clone(rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit));
  }

  async addIngestTrace(row: IngestTraceRow) {
    const state = await this.load();
    state.ingestTraces = [...(state.ingestTraces ?? []), clone(row)];
    await this.save();
  }

  async listIngestTraces(limit: number) {
    const rows = [...((await this.load()).ingestTraces ?? [])];
    return clone(rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit));
  }

  async deleteAiCallsBefore(cutoff: Date) {
    const state = await this.load();
    const iso = cutoff.toISOString();
    const before = state.aiCalls ?? [];
    const kept = before.filter((r) => r.createdAt >= iso);
    if (kept.length === before.length) return 0;
    state.aiCalls = kept;
    await this.save();
    return before.length - kept.length;
  }
}

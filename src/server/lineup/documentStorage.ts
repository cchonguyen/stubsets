import { createHash } from 'node:crypto';
import type { SourceDocument } from './types';
import type { LineupStore } from './store/types';

// Offloads raw `source_documents.body` payloads (HTML/JSON/text) to Cloudflare R2
// ($0 egress) under a private prefix, keeping metadata (url, content_hash,
// fetched_at, r2_key, byte_size) in Postgres for dedupe and audit citations.
// Mirrors `withR2ResponseCache` in `src/server/lineup/responseCache.ts`.
export const R2_SOURCE_DOCS_PREFIX = 'source-docs/';
export const SOURCE_DOCS_BACKFILL_SETTING = 'source_docs_r2_backfill_done';

const HEX_SHA256 = /^[0-9a-f]{64}$/i;

export interface R2DocumentBucket {
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
}

export function r2DocumentKey(id: string): string {
  return `${R2_SOURCE_DOCS_PREFIX}${id}.txt`;
}

function httpContentType(contentType: SourceDocument['contentType']): string {
  return contentType === 'json' ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
}

function byteLengthOf(body: string): number {
  return new TextEncoder().encode(body).byteLength;
}

/**
 * Wraps a `LineupStore` so `putDocument` stores bodies in Cloudflare R2 (setting
 * `r2Key`, `byteSize`, and `body: null` in Postgres) and `getDocument` reads
 * bodies back from R2 (falling back to Postgres `body` for legacy rows or if an
 * R2 object is unavailable). Preserves wrapping across `forUser()` scopes.
 */
export function withR2DocumentStorage<T extends LineupStore>(store: T, bucket: R2DocumentBucket): T {
  const putDocument = async (doc: SourceDocument): Promise<SourceDocument> => {
    const existing = store.findDocumentByHash ? await store.findDocumentByHash(doc.url, doc.contentHash) : null;
    if (existing?.r2Key) {
      return { ...existing, body: doc.body };
    }

    const targetId = existing ? existing.id : doc.id;
    const key = r2DocumentKey(targetId);
    const byteSize = byteLengthOf(doc.body);

    try {
      await bucket.put(key, doc.body, {
        httpMetadata: { contentType: httpContentType(doc.contentType) },
      });
    } catch (err) {
      console.warn('R2 putDocument failed, falling back to Postgres:', err instanceof Error ? err.message : String(err));
      return store.putDocument(doc);
    }

    if (existing) {
      if (store.markDocumentOffloaded) {
        await store.markDocumentOffloaded(existing.id, key, byteSize);
      }
      return { ...existing, r2Key: key, byteSize, body: doc.body };
    }

    // Keep doc.body in memory so SupabaseLineupStore can fall back if migration 0092
    // is not yet applied (42703 / 23502) during the brief Worker-before-migration window.
    return store.putDocument({ ...doc, r2Key: key, byteSize });
  };

  const getDocument = async (id: string): Promise<SourceDocument | null> => {
    const meta = await store.getDocument(id);
    if (!meta) return null;
    if (!meta.r2Key) return meta;
    try {
      const obj = await bucket.get(meta.r2Key);
      if (obj) return { ...meta, body: await obj.text() };
    } catch (err) {
      console.warn('R2 getDocument failed, falling back to Postgres body:', err instanceof Error ? err.message : String(err));
    }
    return meta;
  };

  return new Proxy(store, {
    get(target, prop, receiver) {
      if (prop === 'putDocument') return putDocument;
      if (prop === 'getDocument') return getDocument;
      if (prop === 'forUser' && typeof target.forUser === 'function') {
        return (...args: Parameters<NonNullable<LineupStore['forUser']>>) =>
          withR2DocumentStorage(target.forUser!(...args), bucket);
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * Self-draining R2 backfill for legacy `source_documents` rows (`r2_key IS NULL AND body IS NOT NULL`).
 * Verifies SHA-256 matches `content_hash` (when 64-char hex) before uploading to R2 and nulling `body`.
 * Marks `SOURCE_DOCS_BACKFILL_SETTING` done once 0 pending rows remain.
 */
export async function offloadSourceDocumentsBatch(
  store: LineupStore,
  bucket: R2DocumentBucket,
  limit = 10,
): Promise<{ offloaded: number; done: boolean }> {
  if (!store.getPendingR2Documents || !store.markDocumentOffloaded) {
    return { offloaded: 0, done: true };
  }
  const flag = await store.getSetting<{ done?: boolean }>(SOURCE_DOCS_BACKFILL_SETTING);
  if (flag?.done) return { offloaded: 0, done: true };

  const pending = await store.getPendingR2Documents(limit);
  if (pending.length === 0) {
    await store.putSetting(SOURCE_DOCS_BACKFILL_SETTING, { done: true, at: new Date().toISOString() });
    return { offloaded: 0, done: true };
  }

  let offloaded = 0;
  for (const row of pending) {
    if (!row.body) continue;
    if (HEX_SHA256.test(row.contentHash)) {
      const digest = createHash('sha256').update(row.body).digest('hex');
      if (digest.toLowerCase() !== row.contentHash.toLowerCase()) {
        console.warn(`Skipping R2 offload for source_document ${row.id}: sha256 mismatch`);
        continue;
      }
    }
    const key = r2DocumentKey(row.id);
    const byteSize = byteLengthOf(row.body);
    await bucket.put(key, row.body, {
      httpMetadata: { contentType: httpContentType(row.contentType) },
    });
    await store.markDocumentOffloaded(row.id, key, byteSize);
    offloaded += 1;
  }
  return { offloaded, done: false };
}

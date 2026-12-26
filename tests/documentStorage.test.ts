import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import {
  offloadSourceDocumentsBatch,
  R2_SOURCE_DOCS_PREFIX,
  r2DocumentKey,
  SOURCE_DOCS_BACKFILL_SETTING,
  withR2DocumentStorage,
  type R2DocumentBucket,
} from '../src/server/lineup/documentStorage.ts';
import type { SourceDocument } from '../src/server/lineup/types.ts';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0092_p2_1_source_documents_r2.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

function sha256(body: string): string {
  return createHash('sha256').update(body).digest('hex');
}

function makeFakeR2() {
  const objects = new Map<string, string>();
  const bucket: R2DocumentBucket = {
    async get(key) {
      const value = objects.get(key);
      return value === undefined ? null : { async text() { return value; } };
    },
    async put(key, value) {
      objects.set(key, value);
    },
  };
  return { objects, bucket };
}

function makeDoc(id: string, url: string, body: string, overrides: Partial<SourceDocument> = {}): SourceDocument {
  return {
    id,
    url,
    sourceType: 'promoter',
    fetchedAt: '2026-12-25T00:00:00Z',
    contentHash: sha256(body),
    contentType: 'json',
    body,
    ...overrides,
  };
}

test('migration 0092 adds r2_key, byte_size, drops NOT NULL on body, and indexes pending rows', () => {
  assert.match(sql, /add column if not exists r2_key text null/i);
  assert.match(sql, /add column if not exists byte_size integer null/i);
  assert.match(sql, /alter column body drop not null;/i);
  assert.match(sql, /create index if not exists source_documents_pending_r2_idx[\s\S]*where r2_key is null and body is not null;/i);
});

test('withR2DocumentStorage stores body in R2, sets Postgres body=null, dedupes, and reads back from R2', async () => {
  const fake = fakeSupabase();
  fake.seed('source_documents', []);
  const { objects, bucket } = makeFakeR2();
  const base = new SupabaseLineupStore(fake.db as any);
  const store = withR2DocumentStorage(base, bucket);

  const doc = makeDoc('doc-1', 'https://example.com/lineup', '{"acts":["Porter Robinson"]}');
  const saved = await store.putDocument(doc);
  assert.equal(saved.r2Key, `${R2_SOURCE_DOCS_PREFIX}doc-1.txt`);
  assert.equal(objects.get(r2DocumentKey('doc-1')), doc.body);

  const rows = fake.tables.get('source_documents')!;
  assert.equal(rows.length, 1);
  assert.equal('body' in rows[0], false);
  assert.equal(rows[0].r2_key, saved.r2Key);
  assert.equal(rows[0].byte_size, Buffer.byteLength(doc.body, 'utf8'));

  // Re-putting the same (url, contentHash) dedupes without overwriting R2 or inserting a second row.
  const deduped = await store.putDocument(makeDoc('doc-2', doc.url, doc.body));
  assert.equal(deduped.id, 'doc-1');
  assert.equal(rows.length, 1);
  assert.equal(objects.size, 1);

  const loaded = await store.getDocument('doc-1');
  assert.equal(loaded?.body, doc.body);
  assert.equal(loaded?.r2Key, saved.r2Key);
});

test('withR2DocumentStorage returns empty body cleanly when Postgres body column is gone and R2 object is missing', async () => {
  const fake = fakeSupabase();
  const body = '<html>legacy</html>';
  fake.seed('source_documents', [
    {
      id: 'legacy-1',
      url: 'https://example.com/old',
      source_type: 'promoter',
      fetched_at: '2026-12-01T00:00:00Z',
      content_hash: sha256(body),
      content_type: 'html',
      r2_key: null,
      byte_size: null,
    },
    {
      id: 'missing-r2',
      url: 'https://example.com/miss',
      source_type: 'promoter',
      fetched_at: '2026-12-02T00:00:00Z',
      content_hash: sha256(body),
      content_type: 'html',
      r2_key: 'source-docs/missing-r2.txt',
      byte_size: body.length,
    },
  ]);
  const { bucket } = makeFakeR2();
  const store = withR2DocumentStorage(new SupabaseLineupStore(fake.db as any), bucket);

  assert.equal((await store.getDocument('legacy-1'))?.body, '');
  assert.equal((await store.getDocument('missing-r2'))?.body, '');
});

test('offloadSourceDocumentsBatch verifies SHA-256, nulls Postgres body, skips mismatches, and marks done', async () => {
  const fake = fakeSupabase();
  const goodBody = '{"lineup":["Madeon"]}';
  const badBody = '{"lineup":["Corrupted"]}';
  const pendingRows = [
    {
      id: 'ok-1',
      url: 'https://example.com/ok',
      sourceType: 'promoter' as const,
      fetchedAt: '2026-12-01T00:00:00Z',
      contentHash: sha256(goodBody),
      contentType: 'json' as const,
      body: goodBody,
    },
    {
      id: 'bad-1',
      url: 'https://example.com/bad',
      sourceType: 'promoter' as const,
      fetchedAt: '2026-12-02T00:00:00Z',
      contentHash: '0'.repeat(64),
      contentType: 'json' as const,
      body: badBody,
    },
  ];
  fake.seed('source_documents', pendingRows.map((r) => ({ id: r.id, url: r.url, source_type: r.sourceType, fetched_at: r.fetchedAt, content_hash: r.contentHash, content_type: r.contentType, r2_key: null, byte_size: null })));
  fake.seed('app_settings', []);
  const { objects, bucket } = makeFakeR2();
  const store = new SupabaseLineupStore(fake.db as any);
  store.getPendingR2Documents = async () => [...pendingRows];

  const first = await offloadSourceDocumentsBatch(store, bucket, 10);
  assert.equal(first.offloaded, 1);
  assert.equal(first.done, false);
  assert.equal(objects.get(r2DocumentKey('ok-1')), goodBody);
  assert.equal(objects.has(r2DocumentKey('bad-1')), false);

  const rows = fake.tables.get('source_documents')!;
  const okRow = rows.find((r) => r.id === 'ok-1')!;
  assert.equal(okRow.r2_key, r2DocumentKey('ok-1'));
  const badRow = rows.find((r) => r.id === 'bad-1')!;
  assert.equal(badRow.r2_key, null);

  // Once no pending rows remain, the next run marks the backfill setting done.
  pendingRows.length = 0;
  const done = await offloadSourceDocumentsBatch(store, bucket, 10);
  assert.deepEqual(done, { offloaded: 0, done: true });
  assert.equal((await store.getSetting<{ done?: boolean }>(SOURCE_DOCS_BACKFILL_SETTING))?.done, true);
});

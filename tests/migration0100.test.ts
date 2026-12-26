import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0100_drop_source_documents_body.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

test('migration 0100 asserts zero inline bodies and zero missing r2_key before dropping source_documents.body', () => {
  assert.match(sql, /count\(\*\) filter \(where body is not null\)/i);
  assert.match(sql, /count\(\*\) filter \(where r2_key is null\)/i);
  assert.match(sql, /drop index if exists public\.source_documents_pending_r2_idx;/i);
  assert.match(sql, /alter table public\.source_documents drop column if exists body;/i);
});

test('SupabaseLineupStore putDocument and getDocument omit body column and getMemberEventsBundle surfaces RPC errors', async () => {
  const fake = fakeSupabase();
  fake.seed('source_documents', []);
  const store = new SupabaseLineupStore(fake.db as any);

  await store.putDocument({
    id: 'doc-r2',
    url: 'https://example.com/setlist',
    sourceType: 'promoter',
    fetchedAt: '2026-12-26T00:00:00Z',
    contentHash: 'abc',
    contentType: 'json',
    r2Key: 'source-docs/doc-r2.txt',
    byteSize: 42,
    body: '{"acts":["Madeon"]}',
  });
  const stored = fake.tables.get('source_documents')![0];
  assert.equal('body' in stored, false);
  assert.equal(stored.r2_key, 'source-docs/doc-r2.txt');
  assert.equal(stored.byte_size, 42);

  const loaded = await store.getDocument('doc-r2');
  assert.equal(loaded?.r2Key, 'source-docs/doc-r2.txt');
  assert.equal(loaded?.body, '');

  const pending = await store.getPendingR2Documents(10);
  assert.deepEqual(pending, []);

  (fake.db as any).rpc = async () => ({
    data: null,
    error: { code: 'PGRST202', message: 'function public.get_member_events_bundle(uuid) does not exist' },
  });
  await assert.rejects(() => store.getMemberEventsBundle(), /getMemberEventsBundle failed/i);
});

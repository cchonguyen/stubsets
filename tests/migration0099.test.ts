import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeSupabase } from './helpers/fakeSupabase.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0099_pass2_final_drops.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

test('migration 0099 drops genre_umbrellas and genres.parent safely without touching source_documents.body', () => {
  assert.match(sql, /drop table if exists public\.genre_umbrellas;/i);
  assert.match(sql, /alter table public\.genres drop column if exists parent;/i);
  assert.doesNotMatch(sql, /drop column.*body/i);

  const imgStart = sql.indexOf('create or replace function public.genre_vocabulary_images');
  const writeStart = sql.indexOf('create or replace function public.genre_vocabulary_write');
  const revokeStart = sql.indexOf('revoke all on function public.genre_vocabulary_write');
  assert.ok(imgStart > 0 && writeStart > imgStart && revokeStart > writeStart);

  const imgEnd = sql.indexOf('$function$;', imgStart) + '$function$;'.length;
  const imgBody = sql.slice(imgStart, imgEnd);
  const writeBody = sql.slice(writeStart, revokeStart);

  assert.doesNotMatch(imgBody, /g\.parent/i);
  assert.doesNotMatch(imgBody, /genre_umbrellas/i);
  assert.doesNotMatch(writeBody, /genre_umbrellas/i);
  assert.doesNotMatch(writeBody, /insert into public\.genres \(key, name, parent/i);
  assert.doesNotMatch(writeBody, /set name = excluded\.name, parent/i);
  assert.match(writeBody, /security definer/i);
  assert.match(writeBody, /set search_path to 'public', 'pg_temp'/i);
  assert.match(sql, /revoke all on function public\.genre_vocabulary_write\(jsonb, text, text, text, text\) from public, anon, authenticated;/i);
  assert.match(sql, /grant execute on function public\.genre_vocabulary_write\(jsonb, text, text, text, text\) to service_role;/i);
});

test('SupabaseLineupStore.getGenreVocabulary reads only 3 tables even with 0 umbrella relations', async () => {
  const fake = fakeSupabase();
  fake.seed('genres', [
    { key: 'macro:electronic', name: 'Electronic', level: 'macro' },
    { key: 'family:house', name: 'House', level: 'family', primary_parent_key: 'macro:electronic' },
    { key: 'techhouse', name: 'Tech House', level: 'genre', primary_parent_key: 'family:house', parent: 'legacy' },
  ]);
  fake.seed('genre_aliases', []);
  fake.seed('genre_relations', []);
  const store = new SupabaseLineupStore(fake.db as any);
  const vocab = await store.getGenreVocabulary();
  assert.equal(fake.calls.filter((c) => c.includes('genre_umbrellas')).length, 0);
  const techHouse = vocab.genres.find((g) => g.key === 'techhouse');
  assert.ok(techHouse);
  assert.equal('parent' in techHouse, false);
  assert.deepEqual(techHouse.umbrellas, []);
});

test('SupabaseLineupStore.writeGenreVocabulary omits parent from image payload', async () => {
  const fake = fakeSupabase();
  let captured: any = null;
  (fake.db as any).rpc = async (fn: string, args: any) => {
    assert.equal(fn, 'genre_vocabulary_write');
    captured = args;
    return {
      data: {
        id: '1',
        created_at: '2026-12-25T00:00:00Z',
        actor: 'owner',
        operation: 'create',
        reason: 'test',
        summary: 'test',
        before: [],
        after: [],
      },
      error: null,
    };
  };
  const store = new SupabaseLineupStore(fake.db as any);
  await store.writeGenreVocabulary(
    [
      {
        key: 'techhouse',
        image: { key: 'techhouse', name: 'Tech House', parent: 'electronic', aliases: [], umbrellas: [] },
      },
    ],
    { actor: 'owner', operation: 'create', reason: 'test', summary: 'test' },
  );
  assert.ok(captured);
  assert.equal('parent' in captured.p_after[0].image, false);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0088_p0_rpc_and_rls_fixes.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

test('migration 0088 alters quota_ledger.used to bigint and widens reader RPC counters (#2)', () => {
  assert.match(sql, /alter table public\.quota_ledger alter column used type bigint;/i);
  assert.match(sql, /v_job_used bigint;/i);
  assert.match(sql, /v_q_used bigint;/i);
  assert.match(sql, /v_u_used bigint;/i);
});

test('migration 0088 preserves alter_ego_of and verification in canonical artist RPCs (#3)', () => {
  assert.match(sql, /'alter_ego_of', a\.alter_ego_of/i);
  assert.match(sql, /'verification', coalesce\(p\.verification, 'verified'\)/i);
  assert.match(sql, /insert into canonical_artists \(key, name, mbid, resolved_at, alter_ego_of\)/i);
  assert.match(sql, /slot_id, alias, b2b, "set", guests, verification\)/i);
});

test('migration 0088 updates merge_editions for inferences and ingest_traces (#4)', () => {
  assert.match(sql, /update public\.edition_inferences d[\s\S]*status = 'replaced'/i);
  assert.match(sql, /update public\.edition_inferences set edition_id = keep_id where edition_id = drop_id;/i);
  assert.match(sql, /update public\.ingest_traces set edition_id = keep_id where edition_id = drop_id;/i);
  assert.match(sql, /delete from public\.edition_external_ids d/i);
});

test('migration 0088 updates merge_canonical_series for all 5 FKs and new columns (#5)', () => {
  assert.match(sql, /update public\.logged_events set series_slug = p_keep_slug where series_slug = p_drop_slug;/i);
  assert.match(sql, /update public\.tour_import_batches set series_slug = p_keep_slug where series_slug = p_drop_slug;/i);
  assert.match(sql, /delete from public\.tour_edition_links o/i);
  assert.match(sql, /brand_id = v_merged_brand_id/i);
  assert.match(sql, /qualifier = v_merged_qualifier/i);
  assert.match(sql, /coverage_status = v_merged_coverage_status/i);
  assert.match(sql, /artist_keys = v_merged_artist_keys/i);
});

test('migration 0088 fixes canonical_artist_edition_counts enum, tour_suggest aliases/cancelled, and community_counts folding (#6-#8)', () => {
  assert.doesNotMatch(sql, /status\s+in\s*\([^)]*'confirmed'/i);
  assert.match(sql, /where e\.status = 'verified'/i);
  assert.match(sql, /and not e\.cancelled/i);
  assert.match(sql, /from scored\s+where place_score >= 0\.6/i);
  assert.match(sql, /public\.artist_key_fold\(s->>'key'\)/i);
  assert.match(sql, /extensions\.unaccent\(s->>'name'\)/i);
});

test('migration 0088 revokes client grants on all 11 zero-policy tables (#9)', () => {
  for (const tbl of [
    'access_requests',
    'app_settings',
    'artist_genres',
    'brand_history',
    'brands',
    'entities',
    'entity_aliases',
    'entity_history',
    'entity_links',
    'members',
    'source_response_cache',
  ]) {
    assert.match(sql, new RegExp(`public\\.${tbl}`), `missing revoke for ${tbl}`);
  }
  assert.match(sql, /from public, anon, authenticated;/i);
});

test('every function in migration 0088 sets a fixed search_path', () => {
  const blocks = sql.split(/create or replace function /i).slice(1);
  assert.ok(blocks.length >= 9, `expected >= 9 functions, got ${blocks.length}`);
  for (const block of blocks) {
    const name = /^([a-z0-9_.]+)/i.exec(block)?.[1] ?? 'unknown';
    assert.match(block, /set search_path = public(?:, extensions)?, pg_temp/i, `${name} must pin search_path`);
  }
});

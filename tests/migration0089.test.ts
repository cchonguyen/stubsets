import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0089_p1_activity_legacy_indexes_checks.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

test('migration 0089 prunes noisy/PII system fields from activity_log', () => {
  assert.match(sql, /delete from public\.activity_log\s+where field in \('refs', 'details', 'sources', 'weather', 'lineupJobId'\);/i);
});

test('migration 0089 adds stateless activity_log_dedupe_burst and artist_orbit_changes_append_only triggers', () => {
  assert.match(sql, /create index if not exists activity_log_user_event_field_time_idx/i);
  assert.match(sql, /create or replace function public\.activity_log_dedupe_burst\(\)/i);
  assert.match(sql, /create trigger activity_log_dedupe_burst[\s\S]*before insert on public\.activity_log/i);
  assert.match(sql, /create or replace function public\.artist_orbit_changes_append_only\(\)/i);
  assert.match(sql, /create trigger artist_orbit_changes_append_only[\s\S]*before update or delete on public\.artist_orbit_changes/i);
});

test('migration 0089 clears terminal lookup_jobs.candidate TOAST', () => {
  assert.match(sql, /update public\.lookup_jobs\s+set candidate = null\s+where status in \('no_data', 'dismissed'\)/i);
});

test('migration 0089 updates merge_editions and canonical_artist_cleanup, preserves grants, and drops dead tables', () => {
  assert.doesNotMatch(sql, /update public\.attendance/i);
  assert.doesNotMatch(sql, /from public\.seen_sets/i);
  assert.match(sql, /'attendance_moved', 0,/i);
  assert.match(sql, /revoke all on function public\.merge_editions\(text, text, text, text\) from public, anon, authenticated;/i);
  assert.match(sql, /revoke all on function public\.canonical_artist_cleanup\(jsonb, boolean, text, text, uuid\) from public, anon, authenticated;/i);
  assert.match(sql, /drop table if exists public\.seen_sets;/i);
  assert.match(sql, /drop table if exists public\.attendance;/i);
  assert.match(sql, /drop table if exists public\.source_response_cache;/i);
});

test('migration 0089 cleans up indexes while keeping idx_tour_edition_links_edition_id', () => {
  assert.match(sql, /drop index if exists public\.logged_events_series_idx;/i);
  assert.match(sql, /create index if not exists idx_tour_edition_links_edition_id[\s\S]*where edition_id is not null;/i);
  for (const idx of [
    'idx_logged_events_edition_id',
    'logged_events_place_idx',
    'logged_events_start_idx',
    'logged_events_user_idx',
    'logged_events_venue_idx',
  ]) {
    assert.match(sql, new RegExp(`create index if not exists ${idx}[\\s\\S]*?where deleted_at is null;`, 'i'), `missing partial index ${idx}`);
  }
});

test('migration 0089 standardizes countries and adds validated CHECK constraints', () => {
  assert.match(sql, /update public\.logged_events\s+set country = 'United States'/i);
  assert.match(sql, /update public\.canonical_venues\s+set country = case country/i);
  for (const con of [
    'event_editions_date_order_check',
    'logged_events_date_order_check',
    'logged_events_rating_check',
    'performances_confidence_check',
  ]) {
    assert.match(sql, new RegExp(`add constraint ${con}[\\s\\S]*?not valid;`, 'i'), `${con} must be added NOT VALID`);
    assert.match(sql, new RegExp(`validate constraint ${con};`, 'i'), `${con} must be validated`);
  }
});

test('every function in migration 0089 pins search_path', () => {
  const blocks = sql.split(/create or replace function /i).slice(1);
  assert.equal(blocks.length, 4);
  for (const block of blocks) {
    const name = /^([a-z0-9_.]+)/i.exec(block)?.[1] ?? 'unknown';
    assert.match(block, /set search_path = public, pg_temp/i, `${name} must pin search_path`);
  }
});

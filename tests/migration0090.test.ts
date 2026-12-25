import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0090_p1b_organizations_and_retire_entities.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

test('migration 0090 creates public.organizations with RLS and service_role-only grants', () => {
  assert.match(sql, /create table if not exists public\.organizations/i);
  assert.match(sql, /create unique index if not exists organizations_live_name_uidx/i);
  assert.match(sql, /alter table public\.organizations enable row level security;/i);
  assert.match(sql, /revoke all on public\.organizations from public, anon, authenticated;/i);
  assert.match(sql, /grant all on public\.organizations to service_role;/i);
});

test('migration 0090 repoints brands_organization_id_fkey and keeps entities in festival_import_changes check', () => {
  assert.match(sql, /foreign key \(organization_id\) references public\.organizations\(id\) on delete set null/i);
  assert.match(sql, /'entities'::text,\s*'organizations'::text/i);
});

test('migration 0090 asserts all-user logged_events parity and brand org parity before dropping entities*', () => {
  assert.match(sql, /from public\.logged_events where venue_id is not null/i);
  assert.match(sql, /left join public\.user_entities ue on ue\.user_id = r\.user_id and ue\.id = r\.ref_id/i);
  assert.match(sql, /raise exception 'P1b abort: % logged_events reference\(s\) across users/i);
  assert.match(sql, /raise exception 'P1b abort: % brands organizer reference\(s\)/i);
});

test('migration 0090 drops legacy entities* tables and canonical_json_entity helper', () => {
  assert.match(sql, /drop function if exists public\.canonical_json_entity\(public\.entities\);/i);
  for (const tbl of ['entity_aliases', 'entity_links', 'entity_history', 'entities']) {
    assert.match(sql, new RegExp(`drop table if exists public\\.${tbl};`, 'i'), `missing drop for ${tbl}`);
  }
});

test('migration 0090 removes legacy entities* references from check_event_record_ids and all 6 canonical RPCs', () => {
  const blocks = sql.split(/create or replace function /i).slice(1);
  assert.equal(blocks.length, 7);
  for (const block of blocks) {
    const name = /^([a-z0-9_.]+)/i.exec(block)?.[1] ?? 'unknown';
    assert.match(block, /set search_path = public, pg_temp/i, `${name} must pin search_path`);
    // Strip the final DROP section after the last function body so we inspect only the function text.
    const body = block.split(/-- 9\. Drop legacy/)[0];
    assert.doesNotMatch(body, /from public\.entities\b|from entities\b|into entities\b|update entities\b|(?<!user_)\b(?:entity_aliases|entity_links|entity_history)\b|canonical_json_entity/i, `${name} still references legacy entities*`);
  }
  assert.match(sql, /grant execute on function public\.canonical_apply_artist_change\(text, jsonb, uuid\) to service_role;/i);
  assert.match(sql, /grant execute on function public\.canonical_undo_artist_change\(uuid, uuid\) to service_role;/i);
  assert.match(sql, /grant execute on function public\.canonical_artist_cleanup\(jsonb, boolean, text, text, uuid\) to service_role;/i);
});

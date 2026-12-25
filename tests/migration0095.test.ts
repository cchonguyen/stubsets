import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const sqlPath = fileURLToPath(new URL('../supabase/migrations/0095_p2_4_orphan_cleanup_and_fks.sql', import.meta.url));
const sql = readFileSync(sqlPath, 'utf8');

test('migration 0095 preserves seen-only curated artists, fixes røz->roz, cleans orphans, and adds safe FKs', () => {
  assert.match(sql, /insert into public\.canonical_artists \(key, name\)/i);
  assert.match(sql, /set artist_key = 'roz'/i);
  assert.match(sql, /delete from public\.artist_genres g/i);
  assert.match(sql, /delete from public\.artist_orbit_members m/i);
  assert.match(sql, /alter table public\.tour_changes disable trigger tour_changes_append_only;/i);
  assert.match(sql, /update public\.tour_changes tc\s+set import_batch_id = null/i);
  assert.match(sql, /alter table public\.tour_changes enable trigger tour_changes_append_only;/i);
  assert.match(sql, /alter column edition_change_id type uuid/i);
  assert.match(sql, /foreign key \(edition_change_id\) references public\.edition_changes\(id\) on delete restrict;/i);
  assert.match(sql, /foreign key \(job_id\) references public\.lookup_jobs\(id\) on delete cascade;/i);
  assert.match(sql, /foreign key \(import_batch_id\) references public\.tour_import_batches\(id\) on delete restrict;/i);
  assert.doesNotMatch(sql, /alter table public\.activity_log[\s\S]*?foreign key/i, 'activity_log.event_id must stay a soft reference');
});

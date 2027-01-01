import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Row level security, full migration replay, backup FK safety, and RPC privilege
// contracts against a real Postgres. Skipped unless RLS_PG names a server where
// scratch databases may be made, either as psql KEY=VALUE pairs (e.g.
// RLS_PG="PGHOST=/tmp/pgt PGPORT=5544 PGUSER=pgtest") or a postgres:// URL.

const pg = process.env.RLS_PG?.trim() ?? '';

function parsePgEnv(raw: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env };
  if (!raw) return out;
  if (/^postgres(?:ql)?:\/\//i.test(raw)) {
    const u = new URL(raw);
    if (u.hostname) out.PGHOST = u.hostname;
    if (u.port) out.PGPORT = u.port;
    if (u.username) out.PGUSER = decodeURIComponent(u.username);
    if (u.password) out.PGPASSWORD = decodeURIComponent(u.password);
    return out;
  }
  for (const kv of raw.split(/\s+/)) {
    const eq = kv.indexOf('=');
    if (eq > 0) out[kv.slice(0, eq)] = kv.slice(eq + 1);
  }
  return out;
}

function findPsql(): string {
  const which = spawnSync('which', ['psql'], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim();
  for (const dir of [
    '/opt/homebrew/opt/postgresql@18/bin',
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/opt/postgresql@16/bin',
    '/usr/local/opt/postgresql@16/bin',
  ]) {
    const candidate = path.join(dir, 'psql');
    if (existsSync(candidate)) return candidate;
  }
  return 'psql';
}

const env = parsePgEnv(pg);
const PSQL = findPsql();
const migrationsDir = path.resolve('supabase/migrations');
const migration = (name: string) => path.join(migrationsDir, name);
const psql = (db: string, args: string[], input?: string) =>
  execFileSync(PSQL, ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', db, ...args], {
    env,
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });

const OWNER = '00000000-0000-0000-0000-000000000001';
const ANN = '00000000-0000-0000-0000-000000000002';
const BOB = '00000000-0000-0000-0000-000000000003';

// Runs sql as `authenticated` with this member's claims; returns output, or the error text.
function as(user: string, sql: string, db = 'concert_rls_test'): string {
  try {
    return psql(db, [], `set role authenticated; set request.jwt.claim.sub = '${user}'; ${sql}`).trim();
  } catch (err: any) {
    return `ERROR ${String(err.stderr ?? err.message)}`;
  }
}

test('row level security: members see and change only their own rows', { skip: !pg && 'set RLS_PG to run' }, () => {
  psql('postgres', ['-c', 'drop database if exists concert_rls_test', '-c', 'create database concert_rls_test']);
  psql('concert_rls_test', ['-c', 'alter database concert_rls_test set search_path to public, extensions']);
  const db = (file: string) => psql('concert_rls_test', ['-f', file]);
  db(path.resolve('tests/rls/stub.sql'));
  for (const m of ['0002_source_first_lineups.sql', '0003_event_log.sql', '0004_email_imports.sql', '0006_app_settings.sql', '0014_entities.sql', '0015_share_links.sql', '0016_entity_labels.sql', '0017_members_and_user_id.sql']) db(migration(m));
  psql('concert_rls_test', [], `
    insert into auth.users(id, email) values ('${OWNER}','owner@x'), ('${ANN}','ann@x'), ('${BOB}','bob@x');
    insert into members(email, user_id, role) values ('owner@x','${OWNER}','owner'), ('ann@x','${ANN}','member'), ('bob@x','${BOB}','member');
    insert into logged_events(id, name) values ('before', 'Written before multi-user');
    insert into email_imports(id, key, status, data) values ('imp-old', 'k-old', 'new', '{}');`);
  // 0017 defaults old and single-owner rows to the owner.
  assert.equal(psql('concert_rls_test', [], `select user_id from logged_events where id = 'before'`).trim(), OWNER);
  db(migration('0018_user_id_backfill.sql'));

  const row = (id: string, user: string) => `insert into logged_events(id, name, user_id) values ('${id}', '${id}', '${user}');`;
  assert.ok(!as(ANN, row('a1', ANN)).startsWith('ERROR'));
  assert.ok(!as(BOB, row('b1', BOB)).startsWith('ERROR'));
  // Own rows only; the owner's old row and the other member's are invisible.
  assert.equal(as(ANN, `select string_agg(id, ',' order by id) from logged_events;`), 'a1');
  assert.equal(as(BOB, `select string_agg(id, ',' order by id) from logged_events;`), 'b1');
  assert.equal(as(OWNER, `select string_agg(id, ',' order by id) from logged_events;`), 'before');
  // A forged user_id, a takeover of someone else's row, and a delete of it do nothing or fail.
  assert.match(as(ANN, row('forged', BOB)), /row-level security/);
  assert.equal(as(ANN, `update logged_events set name = 'hijack' where id = 'b1'; select count(*) from logged_events where name = 'hijack';`), '0');
  assert.match(as(ANN, `insert into logged_events(id, name, user_id) values ('b1', 'steal', '${ANN}') on conflict (id) do update set user_id = excluded.user_id, name = excluded.name;`), /row-level security/);
  as(ANN, `delete from logged_events where id = 'b1';`);
  assert.equal(psql('concert_rls_test', [], `select name from logged_events where id = 'b1'`).trim(), 'b1');
  // The same email-import key for two members is allowed (unique per member), but not twice for one.
  const imp = (id: string, user: string) => `insert into email_imports(id, key, status, data, user_id) values ('${id}', 'same-key', 'new', '{}', '${user}');`;
  assert.ok(!as(ANN, imp('i-ann', ANN)).startsWith('ERROR'));
  assert.ok(!as(BOB, imp('i-bob', BOB)).startsWith('ERROR'));
  assert.match(as(ANN, imp('i-ann2', ANN)), /duplicate key/);
  assert.equal(as(ANN, `select id from email_imports;`), 'i-ann');
  // Jobs, share links and settings follow the same rule.
  assert.ok(!as(ANN, `insert into share_links(id, code_hash, settings, user_id) values ('s-ann', 'h-ann', '{}', '${ANN}');`).startsWith('ERROR'));
  assert.equal(as(BOB, `select count(*) from share_links;`), '0');
  assert.ok(!as(ANN, `insert into user_settings(user_id, key, data) values ('${ANN}', 'displayName', '"Ann"');`).startsWith('ERROR'));
  assert.equal(as(BOB, `select count(*) from user_settings;`), '0');
  assert.match(as(BOB, `insert into user_settings(user_id, key, data) values ('${ANN}', 'x', '1');`), /row-level security/);
  // The invite list is invisible to every member, the owner included.
  assert.equal(as(ANN, `select count(*) from members;`), '0');
  assert.equal(as(OWNER, `select count(*) from members;`), '0');
  // Per-member records (0020): own rows only, forged user_id refused, ids may repeat across members.
  db(migration('0020_per_member_entities.sql'));
  const ent = (id: string, user: string, name: string, kind = 'venue') =>
    `insert into user_entities(user_id, id, kind, name, name_normalized) values ('${user}', '${id}', '${kind}', '${name}', '${name.toLowerCase()}');`;
  const V1 = '10000000-0000-4000-8000-000000000001';
  assert.ok(!as(ANN, ent(V1, ANN, 'Forum')).startsWith('ERROR'));
  assert.ok(!as(BOB, ent(V1, BOB, 'Forum')).startsWith('ERROR')); // same id and name, a different member
  assert.match(as(ANN, ent('10000000-0000-4000-8000-000000000002', BOB, 'Sneaky')), /row-level security/);
  assert.equal(as(BOB, `select count(*) from user_entities;`), '1');
  assert.equal(as(OWNER, `select count(*) from user_entities;`), '0');
  assert.match(as(ANN, ent('10000000-0000-4000-8000-000000000003', ANN, 'Forum')), /duplicate key/); // one live name per kind
  // A person with a vault has an encrypted name and no readable one; a plain name cannot sit beside it.
  const P1 = '20000000-0000-4000-8000-000000000001';
  assert.ok(!as(ANN, `insert into user_entities(user_id, id, kind, name_encrypted) values ('${ANN}', '${P1}', 'person', 'v1:aaa:bbb');`).startsWith('ERROR'));
  assert.match(as(ANN, `insert into user_entities(user_id, id, kind, name, name_normalized, name_encrypted) values ('${ANN}', '20000000-0000-4000-8000-000000000002', 'person', 'Jen', 'jen', 'v1:aaa:bbb');`), /violates check constraint/);
  assert.match(as(ANN, `insert into user_entities(user_id, id, kind, name_encrypted) values ('${ANN}', '20000000-0000-4000-8000-000000000003', 'venue', 'v1:aaa:bbb');`), /violates check constraint/);
  // Alias tokens are per member; another member's record cannot be aliased.
  assert.ok(!as(ANN, `insert into user_entity_aliases(user_id, entity_id, kind, companion_token) values ('${ANN}', '${P1}', 'person', 'tok1');`).startsWith('ERROR'));
  assert.match(as(BOB, `insert into user_entity_aliases(user_id, entity_id, kind, companion_token) values ('${BOB}', '${P1}', 'person', 'tok1');`), /foreign key|violates/);
  assert.equal(as(BOB, `select count(*) from user_entity_aliases;`), '0');
  // Events may point at their own records and people only (the trigger replaces the old foreign keys).
  const evWith = (id: string, user: string, cols: string) => `insert into logged_events(id, name, user_id, ${cols.split('=')[0]}) values ('${id}', '${id}', '${user}', ${cols.split('=')[1]});`;
  assert.ok(!as(ANN, evWith('e-ok', ANN, `venue_id='${V1}'`)).startsWith('ERROR'));
  assert.ok(!as(ANN, evWith('e-p', ANN, `person_ids=array['${P1}']::uuid[]`)).startsWith('ERROR'));
  assert.match(as(BOB, evWith('e-bob-p', BOB, `person_ids=array['${P1}']::uuid[]`)), /not one of this user/);
  assert.match(as(BOB, evWith('e-bad', BOB, `venue_id='99999999-0000-4000-8000-000000000009'`)), /does not exist/);
  // Genres, links and history follow the same rule.
  assert.ok(!as(ANN, `insert into user_artist_genres(user_id, artist_key, name, genres) values ('${ANN}', 'moon garden', 'Moon Garden', '[]');`).startsWith('ERROR'));
  assert.equal(as(BOB, `select count(*) from user_artist_genres;`), '0');
  assert.ok(!as(ANN, `insert into user_entity_history(user_id, id, operation, manifest) values ('${ANN}', '30000000-0000-4000-8000-000000000001', 'rename', '{}');`).startsWith('ERROR'));
  assert.equal(as(BOB, `select count(*) from user_entity_history;`), '0');
  // 0021 copies the owner's old records with the same ids; members' rows are untouched.
  psql('concert_rls_test', [], `
    insert into entities(id, kind, name, name_normalized) values ('${V1}', 'venue', 'Forum', 'forum'), ('40000000-0000-4000-8000-000000000001', 'venue', 'The Wiltern', 'the wiltern');
    insert into entities(id, kind, name, name_normalized, merged_into_id) values ('40000000-0000-4000-8000-000000000002', 'venue', 'Wiltern', 'wiltern', '40000000-0000-4000-8000-000000000001');
    insert into entity_aliases(entity_id, kind, alias_normalized) values ('40000000-0000-4000-8000-000000000001', 'venue', 'wiltern theatre');`);
  db(migration('0021_owner_entities_copy.sql'));
  assert.equal(as(OWNER, `select string_agg(name, ',' order by name) from user_entities;`), 'Forum,The Wiltern,Wiltern');
  assert.equal(as(OWNER, `select merged_into_id from user_entities where name = 'Wiltern';`), '40000000-0000-4000-8000-000000000001');
  assert.equal(as(OWNER, `select companion_token from user_entity_aliases;`), 'wiltern theatre');
  assert.equal(as(ANN, `select count(*) from user_entities;`), '2');
  db(migration('0021_owner_entities_copy.sql')); // safe to run twice
  assert.equal(as(OWNER, `select count(*) from user_entities;`), '3');
  // Without a user id in the token nothing is visible.
  assert.equal(as('', `select count(*) from logged_events;`), '0');
  // 0018 left user_id required.
  assert.match(as(OWNER, `insert into logged_events(id, name, user_id) values ('n', 'n', null);`), /null value|row-level security/);
});

// Full-schema replay (0002..latest) against a fresh scratch database.
// Migration 0069 failed on Postgres because of an ungrouped column in a subquery and was
// superseded in full by 0070; never edit historical applied migrations, so skip only 0069.
const FULL_DB = 'concert_migrations_test';
const SKIPPED_MIGRATION = '0069_merge_editions_dedupe_solo.sql';
const SUPERSEDING_MIGRATION = '0070_dedupe_solo_performances_cleanup.sql';

describe('full migration replay (0002..latest)', { skip: !pg && 'set RLS_PG to run' }, () => {
  before(() => {
    psql('postgres', ['-c', `drop database if exists ${FULL_DB}`, '-c', `create database ${FULL_DB}`]);
    psql(FULL_DB, ['-c', `alter database ${FULL_DB} set search_path to public, extensions`]);
    psql(FULL_DB, ['-f', path.resolve('tests/rls/stub.sql')]);

    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    assert.ok(files.includes(SUPERSEDING_MIGRATION), `expected ${SUPERSEDING_MIGRATION} to supersede ${SKIPPED_MIGRATION}`);

    for (const file of files) {
      if (file === SKIPPED_MIGRATION) continue;
      psql(FULL_DB, ['-f', migration(file)]);
      if (file === '0017_members_and_user_id.sql') {
        psql(
          FULL_DB,
          [],
          `insert into auth.users(id, email) values
             ('${OWNER}','owner@x'),
             ('${ANN}','ann@x'),
             ('${BOB}','bob@x');
           insert into members(email, user_id, role) values
             ('owner@x','${OWNER}','owner'),
             ('ann@x','${ANN}','member'),
             ('bob@x','${BOB}','member');`,
        );
      }
    }
  });

  after(() => {
    psql('postgres', ['-c', `drop database if exists ${FULL_DB}`]);
  });

  test('post-latest-migration RLS isolation holds across core member tables', () => {
    const V1 = '10000000-0000-4000-8000-000000000101';
    assert.ok(!as(ANN, `insert into logged_events(id, name, user_id) values ('ev-ann', 'Ann Show', '${ANN}');`, FULL_DB).startsWith('ERROR'));
    assert.ok(!as(BOB, `insert into logged_events(id, name, user_id) values ('ev-bob', 'Bob Show', '${BOB}');`, FULL_DB).startsWith('ERROR'));
    assert.equal(as(ANN, `select string_agg(id, ',' order by id) from logged_events;`, FULL_DB), 'ev-ann');
    assert.equal(as(BOB, `select string_agg(id, ',' order by id) from logged_events;`, FULL_DB), 'ev-bob');
    assert.match(as(ANN, `insert into logged_events(id, name, user_id) values ('ev-forged', 'Forged', '${BOB}');`, FULL_DB), /row-level security/);

    assert.ok(!as(ANN, `insert into user_entities(user_id, id, kind, name, name_normalized) values ('${ANN}', '${V1}', 'venue', 'Forum', 'forum');`, FULL_DB).startsWith('ERROR'));
    assert.equal(as(BOB, `select count(*) from user_entities;`, FULL_DB), '0');
    assert.match(as(BOB, `insert into user_entities(user_id, id, kind, name, name_normalized) values ('${ANN}', '10000000-0000-4000-8000-000000000102', 'venue', 'Bad', 'bad');`, FULL_DB), /row-level security/);

    assert.ok(!as(ANN, `insert into logged_event_sets(user_id, logged_event_id, artist_key, custom_artist_name) values ('${ANN}', 'ev-ann', 'artist-a', 'Artist A');`, FULL_DB).startsWith('ERROR'));
    assert.equal(as(BOB, `select count(*) from logged_event_sets;`, FULL_DB), '0');
    assert.match(as(BOB, `insert into logged_event_sets(user_id, logged_event_id, artist_key, custom_artist_name) values ('${ANN}', 'ev-ann', 'artist-b', 'Artist B');`, FULL_DB), /row-level security/);

    assert.ok(!as(ANN, `insert into share_links(id, code_hash, settings, user_id) values ('sh-ann', 'hash-ann', '{}', '${ANN}');`, FULL_DB).startsWith('ERROR'));
    assert.equal(as(BOB, `select count(*) from share_links;`, FULL_DB), '0');

    assert.ok(!as(ANN, `insert into user_settings(user_id, key, data) values ('${ANN}', 'pref', '"a"');`, FULL_DB).startsWith('ERROR'));
    assert.equal(as(BOB, `select count(*) from user_settings;`, FULL_DB), '0');

    assert.match(as(ANN, `select count(*) from members;`, FULL_DB), /permission denied/);
    assert.match(as(OWNER, `select count(*) from members;`, FULL_DB), /permission denied/);
    assert.match(as(ANN, `select count(*) from access_requests;`, FULL_DB), /permission denied/);
    assert.match(as(OWNER, `select count(*) from access_requests;`, FULL_DB), /permission denied/);
  });

  test('backup FK safety: no non-excluded public table holds a foreign key to an excluded backup table', () => {
    const workflow = readFileSync(path.resolve('.github/workflows/supabase-backup.yml'), 'utf8');
    const excluded = [...new Set([...workflow.matchAll(/--exclude-table-data=public\.([a-z0-9_]+)/g)].map((m) => m[1]))].sort();
    for (const required of ['lookup_jobs', 'performer_claims', 'source_response_cache', 'quota_ledger']) {
      assert.ok(excluded.includes(required), `expected ${required} in supabase-backup.yml --exclude-table-data list (got: ${excluded.join(', ')})`);
    }
    const excludedSqlList = excluded.map((t) => `'${t}'`).join(', ');
    const out = psql(
      FULL_DB,
      [],
      `select c.conname || '|' || cl.relname || '|' || ref.relname
       from pg_constraint c
       join pg_class cl on cl.oid = c.conrelid
       join pg_namespace ns on ns.oid = cl.relnamespace
       join pg_class ref on ref.oid = c.confrelid
       join pg_namespace rns on rns.oid = ref.relnamespace
       where c.contype = 'f'
         and ns.nspname = 'public'
         and rns.nspname = 'public'
         and ref.relname in (${excludedSqlList})
         and cl.relname not in (${excludedSqlList})
       order by 1;`,
    ).trim();
    assert.equal(out, '', `Found foreign key(s) from non-excluded table(s) to excluded backup table(s):\n${out}`);
  });

  test('RPC privilege contract: anon, authenticated, and service_role grants match post-#1917 contract', () => {
    const rows = psql(
      FULL_DB,
      [],
      `select p.proname
         || '|' || p.prosecdef
         || '|' || has_function_privilege('anon', p.oid, 'EXECUTE')
         || '|' || has_function_privilege('authenticated', p.oid, 'EXECUTE')
         || '|' || has_function_privilege('service_role', p.oid, 'EXECUTE')
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.prorettype <> 'trigger'::regtype
       order by p.proname, p.oid;`,
    )
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [name, secdef, anon, auth, svc] = line.split('|');
        const isTrue = (v: string) => v === 'true' || v === 't';
        return { name, secdef: isTrue(secdef), anon: isTrue(anon), auth: isTrue(auth), svc: isTrue(svc) };
      });

    const byName = new Map<string, typeof rows[number]>();
    for (const r of rows) byName.set(r.name, r);

    const noAnonExact = new Set([
      'artists_needing_portraits',
      'portraits_needing_large',
      'get_member_events_bundle',
      'logged_event_sets_as_json',
      'sync_logged_event_sets',
      'stamp_unset_event_weekend',
      'owner_user_id',
      'seen_act_names',
    ]);
    const noAnonPrefixes = [
      'canonical_',
      'access_request_',
      'artist_genres_',
      'artist_orbits_',
      'genre_vocabulary_',
      'genre_relations_',
      'merge_',
      'reader_',
      'tour_',
    ];

    const anonViolations = rows
      .filter(
        (r) =>
          r.anon &&
          (r.secdef || noAnonExact.has(r.name) || noAnonPrefixes.some((prefix) => r.name.startsWith(prefix))),
      )
      .map((r) => r.name);
    assert.deepEqual(anonViolations, [], `anon must not have EXECUTE on privileged RPCs: ${anonViolations.join(', ')}`);

    const memberReadRpcs = ['get_member_events_bundle', 'logged_event_sets_as_json'];
    for (const name of memberReadRpcs) {
      const fn = byName.get(name);
      assert.ok(fn, `expected public function ${name}`);
      assert.equal(fn.anon, false, `${name}: anon must not execute`);
      assert.equal(fn.auth, true, `${name}: authenticated must execute`);
      assert.equal(fn.svc, true, `${name}: service_role must execute`);
    }

    const serviceRoleOnlyRpcs = [
      'canonical_artist_fingerprint',
      'canonical_apply_artist_change',
      'canonical_undo_artist_change',
      'canonical_artist_cleanup',
      'canonical_artist_edition_counts',
      'canonical_community_counts',
      'access_request_submit',
      'access_request_state',
      'access_request_set',
      'access_request_removed',
      'merge_editions',
      'merge_canonical_series',
      'tour_commit',
      'reader_preflight',
      'reader_settle',
      'artist_genres_write',
      'artist_orbits_write',
      'artist_orbits_undo',
      'genre_vocabulary_write',
      'sync_logged_event_sets',
      'stamp_unset_event_weekend',
    ];
    for (const name of serviceRoleOnlyRpcs) {
      const fn = byName.get(name);
      assert.ok(fn, `expected public function ${name}`);
      assert.equal(fn.anon, false, `${name}: anon must not execute`);
      assert.equal(fn.auth, false, `${name}: authenticated must not execute`);
      assert.equal(fn.svc, true, `${name}: service_role must execute`);
    }

    for (const name of ['tour_suggest']) {
      const fn = byName.get(name);
      assert.ok(fn, `expected public function ${name}`);
      assert.equal(fn.anon, false, `${name}: anon must not execute`);
      assert.equal(fn.svc, true, `${name}: service_role must execute`);
    }
  });
});

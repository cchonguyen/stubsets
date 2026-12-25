-- =============================================================================
-- Migration 0090: Pass 2 P1b — Extract shared public.organizations,
-- repoint brands.organization_id FK, allow 'organizations' in
-- festival_import_changes, backfill missing owner rows to user_entities*,
-- assert all-user logged_events parity, simplify canonical RPCs, and drop
-- legacy single-tenant entities* tables.
--
-- Safe to run once on live data. Applied by Supabase GitHub integration on merge.
-- =============================================================================

-- 1. Create dedicated shared catalog table public.organizations (zero personal fields).
create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  name_normalized text not null,
  aliases text[] not null default '{}'::text[],
  attrs jsonb not null default '{}'::jsonb,
  merged_into_id uuid null references public.organizations(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint organizations_no_self_merge check (merged_into_id is null or merged_into_id <> id)
);

create unique index if not exists organizations_live_name_uidx
  on public.organizations (name_normalized)
  where merged_into_id is null;

alter table public.organizations enable row level security;
revoke all on public.organizations from public, anon, authenticated;
grant all on public.organizations to service_role;

-- 2. Copy shared organization rows from entities (and any extra organization rows in user_entities).
insert into public.organizations (id, name, name_normalized, aliases, attrs, merged_into_id, created_at, updated_at)
select
  e.id,
  e.name,
  e.name_normalized,
  coalesce((
    select array_agg(distinct a.alias_normalized order by a.alias_normalized)
    from public.entity_aliases a
    where a.entity_id = e.id and a.alias_normalized <> e.name_normalized
  ), '{}'::text[]),
  coalesce(e.attrs, '{}'::jsonb),
  null,
  e.created_at,
  e.updated_at
from public.entities e
where e.kind = 'organization'
on conflict (id) do nothing;

-- Restore merged_into_id after all organization rows exist.
update public.organizations o
set merged_into_id = e.merged_into_id
from public.entities e
where e.id = o.id
  and e.kind = 'organization'
  and e.merged_into_id is not null
  and exists (select 1 from public.organizations t where t.id = e.merged_into_id);

insert into public.organizations (id, name, name_normalized, aliases, attrs, merged_into_id, created_at, updated_at)
select
  ue.id,
  ue.name,
  ue.name_normalized,
  '{}'::text[],
  coalesce(ue.attrs, '{}'::jsonb),
  null,
  ue.created_at,
  ue.updated_at
from public.user_entities ue
where ue.kind = 'organization'
on conflict (id) do nothing;

-- 3. Repoint brands.organization_id FK from public.entities to public.organizations.
alter table public.brands drop constraint if exists brands_organization_id_fkey;
alter table public.brands
  add constraint brands_organization_id_fkey
  foreign key (organization_id) references public.organizations(id) on delete set null;

-- 4. Allow 'organizations' in festival_import_changes_table_name_check while keeping 'entities'
--    for historical rows and undo.
alter table public.festival_import_changes
  drop constraint if exists festival_import_changes_table_name_check;
alter table public.festival_import_changes
  add constraint festival_import_changes_table_name_check
  check (table_name = any (array[
    'event_series'::text,
    'brands'::text,
    'entities'::text,
    'organizations'::text,
    'event_editions'::text,
    'canonical_artists'::text
  ]));

-- 5. Backfill any missing owner non-organization rows from entities* into user_entities*,
--    then remove migrated organization rows from user_entities.
do $$
declare
  v_owner uuid := public.owner_user_id();
begin
  if v_owner is null then
    raise exception 'owner_user_id() returned null; aborting P1b migration';
  end if;

  insert into public.user_entities (user_id, id, kind, name, name_normalized, attrs, merged_into_id, created_at, updated_at)
  select v_owner, e.id, e.kind, e.name, e.name_normalized, coalesce(e.attrs, '{}'::jsonb), null, e.created_at, e.updated_at
  from public.entities e
  where e.kind <> 'organization'
    and not exists (select 1 from public.user_entities ue where ue.user_id = v_owner and ue.id = e.id)
  on conflict (user_id, id) do nothing;

  update public.user_entities ue
  set merged_into_id = e.merged_into_id
  from public.entities e
  where ue.user_id = v_owner
    and ue.id = e.id
    and e.kind <> 'organization'
    and ue.merged_into_id is null
    and e.merged_into_id is not null
    and exists (select 1 from public.user_entities t where t.user_id = v_owner and t.id = e.merged_into_id);

  insert into public.user_entity_aliases (user_id, entity_id, kind, companion_token)
  select v_owner, ea.entity_id, ea.kind, ea.alias_normalized
  from public.entity_aliases ea
  where ea.kind <> 'organization'
    and exists (select 1 from public.user_entities ue where ue.user_id = v_owner and ue.id = ea.entity_id)
  on conflict do nothing;

  insert into public.user_entity_links (user_id, from_id, to_id, role, created_at)
  select v_owner, el.from_id, el.to_id, el.role, el.created_at
  from public.entity_links el
  where exists (select 1 from public.user_entities u1 where u1.user_id = v_owner and u1.id = el.from_id)
    and exists (select 1 from public.user_entities u2 where u2.user_id = v_owner and u2.id = el.to_id)
  on conflict do nothing;

  insert into public.user_entity_history (user_id, id, operation, manifest, created_at, undone_at)
  select v_owner, eh.id, eh.operation, eh.manifest, eh.created_at, eh.undone_at
  from public.entity_history eh
  where not exists (select 1 from public.user_entity_history ueh where ueh.user_id = v_owner and ueh.id = eh.id)
  on conflict (user_id, id) do nothing;

  delete from public.user_entities ue
  where ue.kind = 'organization'
    and not exists (select 1 from public.user_entity_links l where l.user_id = ue.user_id and (l.from_id = ue.id or l.to_id = ue.id))
    and not exists (select 1 from public.user_entity_aliases a where a.user_id = ue.user_id and a.entity_id = ue.id);
end;
$$;

-- 6. Hard pre-drop parity assertions across ALL users (active & deleted logged_events) and ALL brands.
do $$
declare
  v_missing_events bigint;
  v_missing_brands bigint;
begin
  with refs as (
    select user_id, id as event_id, venue_id as ref_id from public.logged_events where venue_id is not null
    union all
    select user_id, id, place_id from public.logged_events where place_id is not null
    union all
    select user_id, id, series_id from public.logged_events where series_id is not null
    union all
    select user_id, id, unnest(companion_ids) from public.logged_events where companion_ids is not null
    union all
    select user_id, id, unnest(person_ids) from public.logged_events where person_ids is not null
  )
  select count(*) into v_missing_events
  from refs r
  left join public.user_entities ue on ue.user_id = r.user_id and ue.id = r.ref_id
  where ue.id is null;

  if v_missing_events > 0 then
    raise exception 'P1b abort: % logged_events reference(s) across users are missing from user_entities', v_missing_events;
  end if;

  select count(*) into v_missing_brands
  from (
    select organization_id as oid from public.brands where organization_id is not null
    union all
    select unnest(organization_ids) from public.brands where organization_ids is not null
  ) b
  where not exists (select 1 from public.organizations o where o.id = b.oid);

  if v_missing_brands > 0 then
    raise exception 'P1b abort: % brands organizer reference(s) are missing from public.organizations', v_missing_brands;
  end if;
end;
$$;

-- 7. Remove legacy public.entities fallback from check_event_record_ids() and pin search_path.
create or replace function public.check_event_record_ids()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  rid uuid;
begin
  foreach rid in array array[new.venue_id, new.place_id, new.series_id]
  loop
    if rid is not null
       and not exists (select 1 from public.user_entities u where u.user_id = new.user_id and u.id = rid) then
      raise exception 'Event % points at a record that does not exist (%).', new.id, rid;
    end if;
  end loop;
  if new.person_ids is not null and cardinality(new.person_ids) > 0 then
    if exists (
      select 1 from unnest(new.person_ids) p
      where not exists (select 1 from public.user_entities u where u.user_id = new.user_id and u.id = p and u.kind = 'person')
    ) then
      raise exception 'Event % lists a person that is not one of this user''s people.', new.id;
    end if;
  end if;
  return new;
end;
$$;

-- 8. Simplify canonical artist RPCs to always use user_entities* (no p_user_id is null legacy branches).
CREATE OR REPLACE FUNCTION public.canonical_artist_lock(p_entry jsonb, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
declare
  c jsonb := p_entry -> 'canonical';
  v_owner_ids uuid[] := array(select (x ->> 'id')::uuid
                                from jsonb_array_elements(coalesce(c #> '{owner,before}', '[]') || coalesce(c #> '{owner,after}', '[]')) x);
  v_touched uuid[] := array(select elem::uuid from jsonb_array_elements_text(coalesce(c -> 'ownerTouched', '[]')) elem);
  v_event_ids text[] := array(select x ->> 'id'
                                from jsonb_array_elements(coalesce(c #> '{events,before}', '[]') || coalesce(c #> '{events,after}', '[]')) x);
  v_uid uuid := coalesce(p_user_id, public.owner_user_id());
begin
  perform 1 from canonical_artists a where a.key = any(canonical_artist_keys(p_entry)) order by a.key for update;
  perform 1 from user_entities e
   where e.user_id = v_uid and (e.id = any(v_owner_ids) or e.id = any(v_touched))
   order by e.id for update;
  perform 1 from logged_events e
   where e.id = any(v_event_ids) and e.user_id = v_uid
   order by e.id for update;
end;
$function$;

revoke all on function public.canonical_artist_lock(jsonb, uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.canonical_artist_state(p_entry jsonb, p_source text, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
declare
  c jsonb := p_entry -> 'canonical';
  v_keys text[] := canonical_artist_keys(p_entry);
  v_touched uuid[] := array(select elem::uuid from jsonb_array_elements_text(coalesce(c -> 'ownerTouched', '[]')) elem);
  v_all_perf jsonb;
  v_all_own jsonb;
  v_all_ali jsonb;
  v_all_oal jsonb;
  v_all_olk jsonb;
  v_all_evt jsonb;
  v_perf_ids uuid[];
  v_owner_ids uuid[];
  v_alias_keys text[];
  v_event_ids text[];
  v_art jsonb;
  v_perf jsonb;
  v_ali jsonb;
  v_own jsonb;
  v_oal jsonb;
  v_olk jsonb;
  v_evt jsonb;
  v_uid uuid := coalesce(p_user_id, public.owner_user_id());
begin
  if p_source not in ('db', 'before', 'after') then
    raise exception 'Unknown state source.' using errcode = '22023';
  end if;

  v_all_perf := coalesce(c #> '{performances,before}', '[]') || coalesce(c #> '{performances,after}', '[]');
  v_all_own := coalesce(c #> '{owner,before}', '[]') || coalesce(c #> '{owner,after}', '[]');
  v_all_ali := coalesce(c #> '{aliases,before}', '[]') || coalesce(c #> '{aliases,after}', '[]');
  v_all_oal := coalesce(c #> '{ownerAliases,before}', '[]') || coalesce(c #> '{ownerAliases,after}', '[]');
  v_all_olk := coalesce(c #> '{ownerLinks,before}', '[]') || coalesce(c #> '{ownerLinks,after}', '[]');
  v_all_evt := coalesce(c #> '{events,before}', '[]') || coalesce(c #> '{events,after}', '[]');
  v_perf_ids := array(select (x ->> 'id')::uuid from jsonb_array_elements(v_all_perf) x);
  v_owner_ids := array(select (x ->> 'id')::uuid from jsonb_array_elements(v_all_own) x);
  v_alias_keys := array(select distinct (x ->> 'alias') from jsonb_array_elements(v_all_ali) x);
  v_event_ids := array(select x ->> 'id' from jsonb_array_elements(v_all_evt) x);

  select coalesce(jsonb_agg(s.j order by s.j ->> 'key'), '[]'::jsonb) into v_art
  from (
    select canonical_json_artist(a) as j
      from canonical_artists a
     where p_source = 'db' and a.key = any(v_keys)
    union all
    select canonical_json_artist(r)
      from jsonb_populate_recordset(null::canonical_artists, coalesce(c #> array['artists', p_source], '[]')) r
  ) s;

  select coalesce(jsonb_agg(s.j order by s.j ->> 'id'), '[]'::jsonb) into v_perf
  from (
    select canonical_json_perf(p) as j
      from performances p
     where p_source = 'db' and (p.id = any(v_perf_ids) or p.artist_key = any(v_keys))
    union all
    select canonical_json_perf(r)
      from jsonb_populate_recordset(null::performances, coalesce(c #> array['performances', p_source], '[]')) r
  ) s;

  select coalesce(jsonb_agg(s.j order by s.j ->> 'alias'), '[]'::jsonb) into v_ali
  from (
    select jsonb_build_object('alias', l.alias_normalized, 'name', l.canonical_name) as j
      from artist_aliases l
     where p_source = 'db' and l.alias_normalized = any(v_alias_keys)
    union all
    select jsonb_build_object('alias', x ->> 'alias', 'name', x ->> 'name')
      from jsonb_array_elements(coalesce(c #> array['aliases', p_source], '[]')) x
  ) s;

  select coalesce(jsonb_agg(s.j order by s.j ->> 'id'), '[]'::jsonb) into v_own
  from (
    select canonical_json_user_entity(e) as j
      from user_entities e
     where p_source = 'db' and e.user_id = v_uid and e.kind = 'artist'
       and (e.id = any(v_owner_ids) or e.name_normalized = any(v_keys))
    union all
    select canonical_json_user_entity(r)
      from jsonb_populate_recordset(null::user_entities, coalesce(c #> array['owner', p_source], '[]')) r
  ) s;

  -- Owner aliases and links: the rows of the touched owner records. Events: the seen text of the rows the rewrite changes.
  select coalesce(jsonb_agg(s.j order by s.j::text), '[]'::jsonb) into v_oal
  from (
    select jsonb_build_object('entity_id', a.entity_id, 'kind', a.kind, 'alias', a.companion_token) as j
      from user_entity_aliases a
     where p_source = 'db' and a.user_id = v_uid and a.entity_id = any(v_touched)
    union all
    select jsonb_build_object('entity_id', x ->> 'entity_id', 'kind', x ->> 'kind', 'alias', x ->> 'alias')
      from jsonb_array_elements(coalesce(c #> array['ownerAliases', p_source], '[]')) x
  ) s;

  select coalesce(jsonb_agg(s.j order by s.j::text), '[]'::jsonb) into v_olk
  from (
    select jsonb_build_object('from_id', l.from_id, 'to_id', l.to_id, 'role', l.role) as j
      from user_entity_links l
     where p_source = 'db' and l.user_id = v_uid and (l.from_id = any(v_touched) or l.to_id = any(v_touched))
    union all
    select jsonb_build_object('from_id', x ->> 'from_id', 'to_id', x ->> 'to_id', 'role', x ->> 'role')
      from jsonb_array_elements(coalesce(c #> array['ownerLinks', p_source], '[]')) x
  ) s;

  select coalesce(jsonb_agg(s.j order by s.j::text), '[]'::jsonb) into v_evt
  from (
    select jsonb_build_object('id', e.id, 'seen', e.seen) as j
      from logged_events e
     where p_source = 'db' and e.id = any(v_event_ids) and e.user_id = v_uid
    union all
    select jsonb_build_object('id', x ->> 'id', 'seen', x -> 'seen')
      from jsonb_array_elements(coalesce(c #> array['events', p_source], '[]')) x
  ) s;

  return jsonb_build_object(
    'artists', v_art, 'performances', v_perf, 'aliases', v_ali, 'owner', v_own,
    'ownerAliases', v_oal, 'ownerLinks', v_olk, 'events', v_evt
  );
end;
$function$;

revoke all on function public.canonical_artist_state(jsonb, text, uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.canonical_artist_write(p_entry jsonb, p_from text, p_to text, p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
declare
  c jsonb := p_entry -> 'canonical';
  v_touched uuid[] := array(select elem::uuid from jsonb_array_elements_text(coalesce(c -> 'ownerTouched', '[]')) elem);
  v_owned int;
  v_events int;
  v_uid uuid := coalesce(p_user_id, public.owner_user_id());
begin
  update canonical_artists set mbid = null
   where key in (select x ->> 'key' from jsonb_array_elements(coalesce(c #> array['artists', p_from], '[]')) x)
     and mbid is not null;
  delete from performances
   where id in (select (x ->> 'id')::uuid from jsonb_array_elements(coalesce(c #> array['performances', p_from], '[]')) x);
  delete from canonical_artists
   where key in (select x ->> 'key' from jsonb_array_elements(coalesce(c #> array['artists', p_from], '[]')) x);
  delete from artist_aliases
   where alias_normalized in (select x ->> 'alias' from jsonb_array_elements(coalesce(c #> array['aliases', p_from], '[]')) x);

  insert into canonical_artists (key, name, mbid, resolved_at, alter_ego_of)
  select r.key, r.name, r.mbid, r.resolved_at, r.alter_ego_of
    from jsonb_populate_recordset(null::canonical_artists, coalesce(c #> array['artists', p_to], '[]')) r;

  insert into performances (id, edition_id, artist_key, name, days, stages, status, billing, confidence, sources,
                            slot_id, alias, b2b, "set", guests, verification)
  select r.id, r.edition_id, r.artist_key, r.name, r.days, r.stages, r.status, r.billing, r.confidence, r.sources,
         r.slot_id, r.alias, r.b2b, r."set", coalesce(r.guests, '[]'::jsonb), coalesce(r.verification, 'verified')
    from jsonb_populate_recordset(null::performances, coalesce(c #> array['performances', p_to], '[]')) r;

  insert into artist_aliases (alias_normalized, canonical_name)
  select x ->> 'alias', x ->> 'name'
    from jsonb_array_elements(coalesce(c #> array['aliases', p_to], '[]')) x;

  update user_entities t
     set kind = r.kind, name = r.name, name_normalized = r.name_normalized,
         attrs = r.attrs, merged_into_id = r.merged_into_id, updated_at = now()
    from jsonb_populate_recordset(null::user_entities, coalesce(c #> array['owner', p_to], '[]')) r
   where t.user_id = v_uid and t.id = r.id;
  get diagnostics v_owned = row_count;
  if v_owned <> jsonb_array_length(coalesce(c #> array['owner', p_to], '[]')) then
    raise exception 'Preview is out of date; review it again' using errcode = 'P0409';
  end if;

  delete from user_entity_aliases where user_id = v_uid and entity_id = any(v_touched);
  insert into user_entity_aliases (user_id, entity_id, kind, companion_token)
  select v_uid, (x ->> 'entity_id')::uuid, x ->> 'kind', x ->> 'alias'
    from jsonb_array_elements(coalesce(c #> array['ownerAliases', p_to], '[]')) x;

  delete from user_entity_links where user_id = v_uid and (from_id = any(v_touched) or to_id = any(v_touched));
  insert into user_entity_links (user_id, from_id, to_id, role, created_at)
  select v_uid, (x ->> 'from_id')::uuid, (x ->> 'to_id')::uuid, x ->> 'role',
         coalesce((x ->> 'created_at')::timestamptz, now())
    from jsonb_array_elements(coalesce(c #> array['ownerLinks', p_to], '[]')) x;

  update logged_events e
     set seen = x -> 'seen', updated_at = now()
    from jsonb_array_elements(coalesce(c #> array['events', p_to], '[]')) x
   where e.id = (x ->> 'id') and e.user_id = v_uid;
  get diagnostics v_events = row_count;
  if v_events <> jsonb_array_length(coalesce(c #> array['events', p_to], '[]')) then
    raise exception 'Preview is out of date; review it again' using errcode = 'P0409';
  end if;
end;
$function$;

revoke all on function public.canonical_artist_write(jsonb, text, text, uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.canonical_apply_artist_change(p_fingerprint text, p_entry jsonb, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
declare
  c jsonb := p_entry -> 'canonical';
  v_path text;
  v_op text := p_entry ->> 'operation';
  v_id uuid := (p_entry ->> 'id')::uuid;
  v_activity int;
  v_uid uuid := coalesce(p_user_id, public.owner_user_id());
begin
  perform canonical_assert_owner(p_user_id);

  if v_op not in ('canonical-rename', 'canonical-merge', 'canonical-alias-add', 'canonical-alias-remove') then
    raise exception 'Not a canonical artist operation.' using errcode = '22023';
  end if;
  if v_id is null or jsonb_typeof(c) is distinct from 'object' then
    raise exception 'The change has no id or canonical block.' using errcode = '22023';
  end if;
  foreach v_path in array array['{artists,before}', '{artists,after}', '{performances,before}', '{performances,after}',
                                '{aliases,before}', '{aliases,after}', '{owner,before}', '{owner,after}',
                                '{ownerAliases,before}', '{ownerAliases,after}', '{ownerLinks,before}', '{ownerLinks,after}',
                                '{events,before}', '{events,after}', '{activity}'] loop
    if jsonb_typeof(coalesce(c #> v_path::text[], '[]')) <> 'array' then
      raise exception 'Each side of the change must be a list.' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(coalesce(c -> 'ownerTouched', '[]')) <> 'array' then
    raise exception 'The touched owner records must be a list.' using errcode = '22023';
  end if;

  -- Lock the touched rows so concurrent applies or Undos on the same records wait.
  perform canonical_artist_lock(p_entry, p_user_id);

  -- Fingerprint and plan check: the current rows must equal the plan's "before" side and match the fingerprint.
  if canonical_artist_state(p_entry, 'db', p_user_id) is distinct from canonical_artist_state(p_entry, 'before', p_user_id)
     or md5(canonical_artist_state(p_entry, 'db', p_user_id)::text) is distinct from p_fingerprint then
    raise exception 'Preview is out of date; review it again' using errcode = 'P0409';
  end if;

  -- History first, in this same transaction: the entry holds what Undo needs.
  insert into user_entity_history (user_id, id, operation, manifest, created_at)
  values (v_uid, v_id, v_op, p_entry, coalesce((p_entry ->> 'createdAt')::timestamptz, now()));

  perform canonical_artist_write(p_entry, 'before', 'after', p_user_id);

  -- Activity rows for the seen-text rewrite, written after it in this transaction. Owner: the owner's id.
  insert into activity_log (user_id, event_id, action, field, before_value, after_value, sensitive, created_at)
  select v_uid, x ->> 'event_id', x ->> 'action', x ->> 'field',
         nullif(x -> 'before', 'null'::jsonb), nullif(x -> 'after', 'null'::jsonb), (x ->> 'sensitive')::boolean,
         coalesce((p_entry ->> 'createdAt')::timestamptz, now())
    from jsonb_array_elements(coalesce(c -> 'activity', '[]'::jsonb)) x;
  get diagnostics v_activity = row_count;
  if v_activity <> jsonb_array_length(coalesce(c -> 'activity', '[]'::jsonb)) then
    raise exception 'Preview is out of date; review it again' using errcode = 'P0409';
  end if;

  return jsonb_build_object('id', v_id, 'operation', v_op);
end;
$function$;

revoke all on function public.canonical_apply_artist_change(text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.canonical_apply_artist_change(text, jsonb, uuid) to service_role;

CREATE OR REPLACE FUNCTION public.canonical_undo_artist_change(p_history_id uuid, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
declare
  v_entry jsonb;
  v_undone timestamptz;
  v_undo_activity jsonb;
  v_activity int;
  v_uid uuid := coalesce(p_user_id, public.owner_user_id());
begin
  perform canonical_assert_owner(p_user_id);

  select h.manifest, h.undone_at into v_entry, v_undone
    from user_entity_history h where h.user_id = v_uid and h.id = p_history_id for update;
  if not found then
    raise exception 'No such change.' using errcode = 'P0002';
  end if;
  if jsonb_typeof(v_entry -> 'canonical') is distinct from 'object' then
    raise exception 'That change is not a canonical artist change.' using errcode = '22023';
  end if;
  if v_undone is not null then
    raise exception 'That change was already undone.' using errcode = 'P0409';
  end if;

  perform canonical_artist_lock(v_entry, p_user_id);

  -- Check the current after-state before restoring the before-state.
  if canonical_artist_state(v_entry, 'db', p_user_id) is distinct from canonical_artist_state(v_entry, 'after', p_user_id) then
    raise exception 'Those records changed after this. Undo the later change first.' using errcode = 'P0409';
  end if;

  perform canonical_artist_write(v_entry, 'after', 'before', p_user_id);

  -- Activity rows for the seen text put back, as the TypeScript undo logs them: the text before the undo
  -- ("before") and the restored text ("after"), for each event whose seen text differs. Built from the entry,
  -- which the after-state check above has just confirmed matches the database.
  select coalesce(jsonb_agg(jsonb_build_object('event_id', a.id, 'action', 'update', 'field', 'seen',
                                                 'before', a.seen, 'after', b.seen, 'sensitive', false)), '[]'::jsonb)
    into v_undo_activity
    from (select x ->> 'id' as id, x -> 'seen' as seen from jsonb_array_elements(coalesce(v_entry #> '{canonical,events,after}', '[]'::jsonb)) x) a
    join (select x ->> 'id' as id, x -> 'seen' as seen from jsonb_array_elements(coalesce(v_entry #> '{canonical,events,before}', '[]'::jsonb)) x) b
      on b.id = a.id
   where a.seen is distinct from b.seen;

  insert into activity_log (user_id, event_id, action, field, before_value, after_value, sensitive, created_at)
  select v_uid, x ->> 'event_id', x ->> 'action', x ->> 'field',
         nullif(x -> 'before', 'null'::jsonb), nullif(x -> 'after', 'null'::jsonb), (x ->> 'sensitive')::boolean, now()
    from jsonb_array_elements(v_undo_activity) x;
  get diagnostics v_activity = row_count;
  if v_activity <> jsonb_array_length(v_undo_activity) then
    raise exception 'Preview is out of date; review it again' using errcode = 'P0409';
  end if;

  update user_entity_history set undone_at = now() where user_id = v_uid and id = p_history_id;
  return jsonb_build_object('id', p_history_id, 'undone', true);
end;
$function$;

revoke all on function public.canonical_undo_artist_change(uuid, uuid) from public, anon, authenticated;
grant execute on function public.canonical_undo_artist_change(uuid, uuid) to service_role;

CREATE OR REPLACE FUNCTION public.canonical_artist_cleanup(p_rows jsonb, p_dry_run boolean DEFAULT true, p_actor text DEFAULT 'system:artist-cleanup'::text, p_reason text DEFAULT 'Artist entity cleanup'::text, p_owner_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
declare
  v_row jsonb;
  v_line int;
  v_artist text;
  v_artist_key text;
  v_mbid text;
  v_status text;
  v_invalid_reason text;
  v_canonical_artist text;
  v_canonical_key text;
  v_canonical_target_key text;
  v_canonical_new_key text;
  v_set_qual text;
  v_combo_alias text;
  v_alter_ego_of text;
  v_alter_ego_key text;
  v_alter_ego_target_key text;

  v_src public.canonical_artists%rowtype;
  v_tgt public.canonical_artists%rowtype;
  v_parent public.canonical_artists%rowtype;
  v_split_item jsonb;
  v_split_name text;
  v_split_key_raw text;
  v_split_norm_key text;
  v_split_resolved_keys text[];
  v_split_resolved_names text[];
  v_b2b_keys text[];
  v_slot_id text;

  v_perf public.performances%rowtype;
  v_existing_perf public.performances%rowtype;
  v_genre public.artist_genres%rowtype;
  v_before jsonb;
  v_after jsonb;

  v_counts jsonb := jsonb_build_object(
    'invalid_non_artist', 0,
    'merge_duplicate', 0,
    'remap_set', 0,
    'split_multi_artist', 0,
    'rename', 0,
    'link_alter_ego', 0
  );
  v_total_rows int := 0;
  v_perfs_migrated int := 0;
  v_perfs_deduped int := 0;
  v_new_artists int := 0;
  v_parent_stubs int := 0;
  v_owner_events_updated int := 0;
  v_failed jsonb := '[]'::jsonb;
  v_report jsonb;

  v_deprecated_keys text[] := '{}'::text[];
  v_invalid_norms text[] := '{}'::text[];
  v_remaining_deprecated int := 0;
  v_orphaned_perfs int := 0;
  v_missing_blocklist int := 0;

  v_evt record;
  v_new_seen jsonb;
  v_seen_elem jsonb;
  v_seen_changed boolean;
  v_seen_slot text;
  v_idx int;
  v_ent_id uuid;
  v_tgt_ent_id uuid;
  v_univ_key text;
  v_univ_name text;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array';
  end if;

  begin
    -- Upfront snapshot of pre-rename artist names/keys so artist:<Original> targets resolve
    -- even when another row in the same batch renames that artist.
    create temp table _orig_artists (
      key text primary key,
      name text not null,
      mbid text
    ) on commit drop;

    insert into _orig_artists (key, name, mbid)
    select a.key, a.name, a.mbid from public.canonical_artists a;

    -- Universe fallback: acts in seen_act_names(), artist_genres, or owner's user_entities that lack a canonical_artists row.
    create temp table _universe_keys (
      key text primary key,
      name text not null
    ) on commit drop;

    insert into _universe_keys (key, name)
    select s.artist_key, s.name from public.seen_act_names() s
    on conflict (key) do nothing;

    insert into _universe_keys (key, name)
    select g.artist_key, min(g.name)
    from public.artist_genres g
    where coalesce(trim(g.name), '') <> ''
    group by g.artist_key
    on conflict (key) do nothing;

    insert into _universe_keys (key, name)
    select e.name_normalized, min(e.name)
    from public.user_entities e
    where e.user_id = coalesce(p_owner_user_id, public.owner_user_id())
      and e.kind = 'artist' and e.merged_into_id is null
    group by e.name_normalized
    on conflict (key) do nothing;

    -- Process rows in strict 6-stage order.
    for v_row in
      select value
      from jsonb_array_elements(p_rows) with ordinality as t(value, ord)
      order by
        case value->>'status'
          when 'invalid_non_artist' then 1
          when 'merge_duplicate' then 2
          when 'remap_set' then 3
          when 'split_multi_artist' then 4
          when 'rename' then 5
          when 'link_alter_ego' then 6
          else 99
        end,
        coalesce((value->>'line')::int, ord::int)
    loop
      v_total_rows := v_total_rows + 1;
      v_line := coalesce((v_row->>'line')::int, 0);
      v_artist := coalesce(v_row->>'artist', '');
      v_artist_key := coalesce(v_row->>'artistKey', '');
      v_mbid := nullif(trim(coalesce(v_row->>'mbid', '')), '');
      v_status := coalesce(v_row->>'status', '');
      v_invalid_reason := nullif(trim(coalesce(v_row->>'invalidReason', '')), '');
      v_canonical_artist := coalesce(v_row->>'canonicalArtist', '');
      v_canonical_key := coalesce(v_row->>'canonicalKey', '');
      v_canonical_target_key := coalesce(v_row->>'canonicalTargetKey', '');
      v_canonical_new_key := coalesce(v_row->>'canonicalNewKey', '');
      v_set_qual := nullif(trim(coalesce(v_row->>'setQualifier', '')), '');
      v_combo_alias := nullif(trim(coalesce(v_row->>'comboAlias', '')), '');
      v_alter_ego_of := nullif(trim(coalesce(v_row->>'alterEgoOf', '')), '');
      v_alter_ego_key := coalesce(v_row->>'alterEgoOfKey', '');
      v_alter_ego_target_key := coalesce(v_row->>'alterEgoTargetKey', '');

      if v_counts ? v_status then
        v_counts := jsonb_set(v_counts, array[v_status], to_jsonb(((v_counts->>v_status)::int) + 1));
      end if;

      -- 1. Resolve source row: MBID first, then exact name (preserving \xa0), then normalized key.
      v_src := null;
      if v_mbid is not null then
        select * into v_src from public.canonical_artists where mbid = v_mbid limit 1;
      end if;
      if v_src.key is null then
        select * into v_src from public.canonical_artists where name = v_artist limit 1;
      end if;
      if v_src.key is null and v_artist_key <> '' then
        select * into v_src from public.canonical_artists where key = v_artist_key limit 1;
      end if;

      -- =====================================================================
      -- 1) invalid_non_artist
      -- =====================================================================
      if v_status = 'invalid_non_artist' then
        v_invalid_norms := array_append(v_invalid_norms, coalesce(nullif(v_artist_key, ''), lower(trim(v_artist))));
        insert into public.extraction_blocklist (domain, normalized, rejections, reason)
        values ('*', coalesce(nullif(v_artist_key, ''), lower(trim(v_artist))), 1, v_invalid_reason)
        on conflict (domain, normalized) do update
          set rejections = public.extraction_blocklist.rejections + 1,
              reason = coalesce(excluded.reason, public.extraction_blocklist.reason);

        if v_src.key is not null then
          v_deprecated_keys := array_append(v_deprecated_keys, v_src.key);
          delete from public.performances where artist_key = v_src.key;
          for v_genre in select * from public.artist_genres where artist_key = v_src.key loop
            v_before := to_jsonb(v_genre);
            delete from public.artist_genres where artist_key = v_genre.artist_key and source = v_genre.source;
            insert into public.artist_genre_changes (artist_key, source, actor, reason, before, after)
            values (v_genre.artist_key, v_genre.source, p_actor, p_reason || ' (invalid_non_artist)', v_before, null);
          end loop;
          update public.canonical_artists set alter_ego_of = null where alter_ego_of = v_src.key;
          delete from public.canonical_artists where key = v_src.key;
        end if;

        -- Owner personal log follow-through (remove bogus seen entries).
        for v_evt in
          select id, seen from public.logged_events
          where deleted_at is null
            and jsonb_typeof(seen) = 'array'
            and (p_owner_user_id is null or user_id = p_owner_user_id)
        loop
          v_new_seen := '[]'::jsonb;
          v_seen_changed := false;
          for v_seen_elem in select * from jsonb_array_elements(v_evt.seen) loop
            if (v_src.key is not null and v_seen_elem->>'key' = v_src.key)
               or (v_artist_key <> '' and v_seen_elem->>'key' = v_artist_key)
               or v_seen_elem->>'name' = v_artist then
              v_seen_changed := true;
            else
              v_new_seen := v_new_seen || jsonb_build_array(v_seen_elem);
            end if;
          end loop;
          if v_seen_changed then
            update public.logged_events set seen = v_new_seen where id = v_evt.id;
            v_owner_events_updated := v_owner_events_updated + 1;
          end if;
        end loop;

      -- =====================================================================
      -- 2) merge_duplicate & 3) remap_set
      -- =====================================================================
      elsif v_status in ('merge_duplicate', 'remap_set') then
        v_tgt := null;
        if v_canonical_key like 'mbid:%' then
          select * into v_tgt from public.canonical_artists where mbid = substr(v_canonical_key, 6) limit 1;
        elsif v_canonical_key like 'artist:%' then
          select a.* into v_tgt
          from _orig_artists o
          join public.canonical_artists a on a.key = o.key
          where o.name = substr(v_canonical_key, 8)
          limit 1;
          if v_tgt.key is null and v_canonical_target_key <> '' then
            select * into v_tgt from public.canonical_artists where key = v_canonical_target_key limit 1;
          end if;
          if v_tgt.key is null then
            v_univ_key := null;
            select u.key, u.name into v_univ_key, v_univ_name
            from _universe_keys u
            where u.name = substr(v_canonical_key, 8) or (v_canonical_target_key <> '' and u.key = v_canonical_target_key)
            limit 1;
            if v_univ_key is not null then
              insert into public.canonical_artists (key, name) values (v_univ_key, v_univ_name)
              on conflict (key) do nothing;
              select * into v_tgt from public.canonical_artists where key = v_univ_key limit 1;
            end if;
          end if;
        end if;

        if v_tgt.key is null then
          v_failed := v_failed || jsonb_build_array(jsonb_build_object(
            'line', v_line, 'artist', v_artist, 'status', v_status,
            'targetKey', v_canonical_key, 'reason', 'Target artist not found'
          ));
          continue;
        end if;

        -- Save spelling alias / remap rule.
        if v_artist_key <> '' and v_artist_key <> v_tgt.key then
          insert into public.artist_aliases (alias_normalized, canonical_name)
          values (v_artist_key, v_tgt.name)
          on conflict (alias_normalized) do update set canonical_name = excluded.canonical_name;
        end if;

        if v_src.key is not null and v_src.key <> v_tgt.key then
          v_deprecated_keys := array_append(v_deprecated_keys, v_src.key);

          -- Transfer MBID on merge_duplicate only if target lacks one.
          if v_status = 'merge_duplicate' and v_src.mbid is not null and v_tgt.mbid is null then
            update public.canonical_artists set mbid = null where key = v_src.key;
            update public.canonical_artists set mbid = v_src.mbid where key = v_tgt.key;
          end if;

          -- Migrate performances and deduplicate collisions on (edition_id, target.key).
          for v_perf in select * from public.performances where artist_key = v_src.key loop
            select * into v_existing_perf
            from public.performances
            where edition_id = v_perf.edition_id and artist_key = v_tgt.key
              and coalesce(slot_id, '') = coalesce(v_perf.slot_id, '')
            limit 1;

            if v_existing_perf.id is not null then
              update public.performances set
                days = array(select distinct d from unnest(coalesce(v_existing_perf.days, '{}') || coalesce(v_perf.days, '{}')) d order by d),
                stages = array(select distinct s from unnest(coalesce(v_existing_perf.stages, '{}') || coalesce(v_perf.stages, '{}')) s),
                billing = coalesce(v_existing_perf.billing, v_perf.billing),
                sources = coalesce(v_existing_perf.sources, '[]'::jsonb) || coalesce(v_perf.sources, '[]'::jsonb),
                "set" = case
                  when v_status = 'remap_set' then coalesce(nullif(v_existing_perf."set", ''), v_set_qual, v_perf."set")
                  else coalesce(nullif(v_existing_perf."set", ''), v_perf."set")
                end
              where id = v_existing_perf.id;
              delete from public.performances where id = v_perf.id;
              v_perfs_deduped := v_perfs_deduped + 1;
            else
              update public.performances set
                artist_key = v_tgt.key,
                name = v_tgt.name,
                "set" = case
                  when v_status = 'remap_set' then coalesce(v_set_qual, v_perf."set")
                  else v_perf."set"
                end
              where id = v_perf.id;
              v_perfs_migrated := v_perfs_migrated + 1;
            end if;
          end loop;


          -- Genre handling: merge_duplicate copies only where target lacks that source; remap_set never copies.
          for v_genre in select * from public.artist_genres where artist_key = v_src.key loop
            if v_status = 'merge_duplicate'
               and not exists (select 1 from public.artist_genres g2 where g2.artist_key = v_tgt.key and g2.source = v_genre.source) then
              insert into public.artist_genres (artist_key, source, name, mbid, genres, source_url, inputs, checked_at)
              values (v_tgt.key, v_genre.source, v_tgt.name, coalesce(v_tgt.mbid, v_genre.mbid), v_genre.genres, v_genre.source_url, v_genre.inputs, v_genre.checked_at);
              select to_jsonb(g) into v_after from public.artist_genres g where g.artist_key = v_tgt.key and g.source = v_genre.source;
              insert into public.artist_genre_changes (artist_key, source, actor, reason, before, after)
              values (v_tgt.key, v_genre.source, p_actor, p_reason || ' (merge_duplicate copy)', null, v_after);
            end if;
            v_before := to_jsonb(v_genre);
            delete from public.artist_genres where artist_key = v_genre.artist_key and source = v_genre.source;
            insert into public.artist_genre_changes (artist_key, source, actor, reason, before, after)
            values (v_genre.artist_key, v_genre.source, p_actor, p_reason || ' (' || v_status || ')', v_before, null);
          end loop;

          update public.artist_aliases set canonical_name = v_tgt.name where canonical_name = v_src.name;
          update public.canonical_artists set alter_ego_of = v_tgt.key where alter_ego_of = v_src.key;
          delete from public.canonical_artists where key = v_src.key;
        end if;

        -- Owner personal log follow-through.
        for v_evt in
          select id, seen from public.logged_events
          where deleted_at is null
            and jsonb_typeof(seen) = 'array'
            and (p_owner_user_id is null or user_id = p_owner_user_id)
        loop
          v_new_seen := '[]'::jsonb;
          v_seen_changed := false;
          for v_seen_elem in select * from jsonb_array_elements(v_evt.seen) loop
            if (v_src.key is not null and v_seen_elem->>'key' = v_src.key)
               or (v_artist_key <> '' and v_seen_elem->>'key' = v_artist_key)
               or v_seen_elem->>'name' = v_artist then
              v_seen_changed := true;
              v_seen_elem := jsonb_set(v_seen_elem, '{key}', to_jsonb(v_tgt.key));
              v_seen_elem := jsonb_set(v_seen_elem, '{name}', to_jsonb(v_tgt.name));
              if v_status = 'remap_set' and v_set_qual is not null then
                v_seen_elem := jsonb_set(v_seen_elem, '{set}', to_jsonb(coalesce(nullif(v_seen_elem->>'set', ''), v_set_qual)));
              end if;
            end if;
            v_new_seen := v_new_seen || jsonb_build_array(v_seen_elem);
          end loop;
          if v_seen_changed then
            update public.logged_events set seen = v_new_seen where id = v_evt.id;
            v_owner_events_updated := v_owner_events_updated + 1;
          end if;
        end loop;

      -- =====================================================================
      -- 4) split_multi_artist
      -- =====================================================================
      elsif v_status = 'split_multi_artist' then
        v_split_resolved_keys := '{}'::text[];
        v_split_resolved_names := '{}'::text[];

        for v_split_item in select * from jsonb_array_elements(coalesce(v_row->'splitItems', '[]'::jsonb)) loop
          v_split_name := coalesce(v_split_item->>'name', '');
          v_split_key_raw := coalesce(v_split_item->>'key', '');
          v_split_norm_key := coalesce(v_split_item->>'normalizedKey', '');
          v_tgt := null;

          if v_split_key_raw like 'mbid:%' then
            select * into v_tgt from public.canonical_artists where mbid = substr(v_split_key_raw, 6) limit 1;
          elsif v_split_key_raw like 'artist:%' then
            select a.* into v_tgt
            from _orig_artists o
            join public.canonical_artists a on a.key = o.key
            where o.name = substr(v_split_key_raw, 8)
            limit 1;
            if v_tgt.key is null and v_split_norm_key <> '' then
              select * into v_tgt from public.canonical_artists where key = v_split_norm_key limit 1;
            end if;
          elsif v_split_key_raw = 'NEW' then
            select * into v_tgt from public.canonical_artists where key = v_split_norm_key limit 1;
            if v_tgt.key is null and v_split_norm_key <> '' then
              insert into public.canonical_artists (key, name)
              values (v_split_norm_key, v_split_name)
              returning * into v_tgt;
              v_new_artists := v_new_artists + 1;
            end if;
          end if;

          if v_tgt.key is null then
            v_failed := v_failed || jsonb_build_array(jsonb_build_object(
              'line', v_line, 'artist', v_artist, 'status', v_status,
              'targetKey', v_split_key_raw, 'reason', 'Split constituent not found: ' || v_split_name
            ));
          else
            v_split_resolved_keys := array_append(v_split_resolved_keys, v_tgt.key);
            v_split_resolved_names := array_append(v_split_resolved_names, v_tgt.name);
          end if;
        end loop;

        if array_length(v_split_resolved_keys, 1) is null or array_length(v_split_resolved_keys, 1) < 2 then
          continue;
        end if;

        if v_src.key is not null then
          v_deprecated_keys := array_append(v_deprecated_keys, v_src.key);

          for v_perf in select * from public.performances where artist_key = v_src.key loop
            v_slot_id := coalesce(nullif(v_perf.slot_id, ''), gen_random_uuid()::text);
            for v_idx in 1..array_length(v_split_resolved_keys, 1) loop
              v_b2b_keys := array(
                select x from unnest(v_split_resolved_keys) with ordinality as t(x, i)
                where i <> v_idx
              );
              select * into v_existing_perf
              from public.performances
              where edition_id = v_perf.edition_id
                and artist_key = v_split_resolved_keys[v_idx]
                and coalesce(slot_id, '') = v_slot_id
              limit 1;

              if v_existing_perf.id is not null then
                update public.performances set
                  alias = coalesce(nullif(v_existing_perf.alias, ''), v_combo_alias),
                  "set" = coalesce(nullif(v_existing_perf."set", ''), v_set_qual, v_perf."set")
                where id = v_existing_perf.id;
                v_perfs_deduped := v_perfs_deduped + 1;
              else
                insert into public.performances (
                  id, edition_id, artist_key, name, days, stages, status, billing, confidence, sources, slot_id, alias, b2b, "set", verification
                ) values (
                  gen_random_uuid(), v_perf.edition_id, v_split_resolved_keys[v_idx], v_split_resolved_names[v_idx],
                  v_perf.days, v_perf.stages, v_perf.status, v_perf.billing, v_perf.confidence, v_perf.sources,
                  v_slot_id, v_combo_alias, v_b2b_keys, coalesce(v_set_qual, v_perf."set"), v_perf.verification
                );
                v_perfs_migrated := v_perfs_migrated + 1;
              end if;
            end loop;
            delete from public.performances where id = v_perf.id;
          end loop;

          for v_genre in select * from public.artist_genres where artist_key = v_src.key loop
            v_before := to_jsonb(v_genre);
            delete from public.artist_genres where artist_key = v_genre.artist_key and source = v_genre.source;
            insert into public.artist_genre_changes (artist_key, source, actor, reason, before, after)
            values (v_genre.artist_key, v_genre.source, p_actor, p_reason || ' (split_multi_artist)', v_before, null);
          end loop;
          update public.canonical_artists set alter_ego_of = null where alter_ego_of = v_src.key;
          delete from public.canonical_artists where key = v_src.key;
        end if;

        -- Owner personal log follow-through (expand split seen entry into N paired B2B entries).
        for v_evt in
          select id, seen from public.logged_events
          where deleted_at is null
            and jsonb_typeof(seen) = 'array'
            and (p_owner_user_id is null or user_id = p_owner_user_id)
        loop
          v_new_seen := '[]'::jsonb;
          v_seen_changed := false;
          for v_seen_elem in select * from jsonb_array_elements(v_evt.seen) loop
            if (v_src.key is not null and v_seen_elem->>'key' = v_src.key)
               or (v_artist_key <> '' and v_seen_elem->>'key' = v_artist_key)
               or v_seen_elem->>'name' = v_artist then
              v_seen_changed := true;
              v_seen_slot := coalesce(nullif(v_seen_elem->>'slotId', ''), gen_random_uuid()::text);
              for v_idx in 1..array_length(v_split_resolved_keys, 1) loop
                v_b2b_keys := array(
                  select x from unnest(v_split_resolved_keys) with ordinality as t(x, i)
                  where i <> v_idx
                );
                v_new_seen := v_new_seen || jsonb_build_array(
                  jsonb_strip_nulls(
                    v_seen_elem
                    || jsonb_build_object(
                      'key', v_split_resolved_keys[v_idx],
                      'name', v_split_resolved_names[v_idx],
                      'slotId', v_seen_slot,
                      'b2b', to_jsonb(v_b2b_keys),
                      'alias', coalesce(v_combo_alias, v_seen_elem->>'alias'),
                      'set', coalesce(v_set_qual, v_seen_elem->>'set')
                    )
                  )
                );
              end loop;
            else
              v_new_seen := v_new_seen || jsonb_build_array(v_seen_elem);
            end if;
          end loop;
          if v_seen_changed then
            update public.logged_events set seen = v_new_seen where id = v_evt.id;
            v_owner_events_updated := v_owner_events_updated + 1;
          end if;
        end loop;

      -- =====================================================================
      -- 5) rename
      -- =====================================================================
      elsif v_status = 'rename' then
        if v_src.key is null then
          v_univ_key := null;
          select u.key, u.name into v_univ_key, v_univ_name
          from _universe_keys u
          where u.name = v_artist or (v_artist_key <> '' and u.key = v_artist_key)
          limit 1;
          if v_univ_key is null then
            v_failed := v_failed || jsonb_build_array(jsonb_build_object(
              'line', v_line, 'artist', v_artist, 'status', v_status,
              'targetKey', v_canonical_artist, 'reason', 'Source artist not found'
            ));
            continue;
          end if;
          -- Universe-only rename (seen_act_names / artist_genres / owner entity, no canonical_artists row).
          if v_canonical_new_key <> '' and v_canonical_new_key <> v_univ_key then
            for v_genre in select * from public.artist_genres where artist_key = v_univ_key loop
              if not exists (select 1 from public.artist_genres g2 where g2.artist_key = v_canonical_new_key and g2.source = v_genre.source) then
                insert into public.artist_genres (artist_key, source, name, mbid, genres, source_url, inputs, checked_at)
                values (v_canonical_new_key, v_genre.source, v_canonical_artist, v_genre.mbid, v_genre.genres, v_genre.source_url, v_genre.inputs, v_genre.checked_at);
                select to_jsonb(g) into v_after from public.artist_genres g where g.artist_key = v_canonical_new_key and g.source = v_genre.source;
                insert into public.artist_genre_changes (artist_key, source, actor, reason, before, after)
                values (v_canonical_new_key, v_genre.source, p_actor, p_reason || ' (rename move)', null, v_after);
              end if;
              v_before := to_jsonb(v_genre);
              delete from public.artist_genres where artist_key = v_genre.artist_key and source = v_genre.source;
              insert into public.artist_genre_changes (artist_key, source, actor, reason, before, after)
              values (v_genre.artist_key, v_genre.source, p_actor, p_reason || ' (rename)', v_before, null);
            end loop;
          end if;
          if v_artist_key <> '' and v_artist_key <> coalesce(nullif(v_canonical_new_key, ''), v_univ_key) then
            insert into public.artist_aliases (alias_normalized, canonical_name)
            values (v_artist_key, v_canonical_artist)
            on conflict (alias_normalized) do update set canonical_name = excluded.canonical_name;
          end if;
          update public.artist_aliases set canonical_name = v_canonical_artist where canonical_name = v_artist;
          for v_evt in
            select id, seen from public.logged_events
            where deleted_at is null
              and jsonb_typeof(seen) = 'array'
              and (p_owner_user_id is null or user_id = p_owner_user_id)
          loop
            v_new_seen := '[]'::jsonb;
            v_seen_changed := false;
            for v_seen_elem in select * from jsonb_array_elements(v_evt.seen) loop
              if v_seen_elem->>'key' = v_univ_key
                 or (v_artist_key <> '' and v_seen_elem->>'key' = v_artist_key)
                 or v_seen_elem->>'name' = v_artist then
                v_seen_changed := true;
                v_seen_elem := jsonb_set(v_seen_elem, '{key}', to_jsonb(coalesce(nullif(v_canonical_new_key, ''), v_univ_key)));
                v_seen_elem := jsonb_set(v_seen_elem, '{name}', to_jsonb(v_canonical_artist));
                if v_set_qual is not null then
                  v_seen_elem := jsonb_set(v_seen_elem, '{set}', to_jsonb(coalesce(nullif(v_seen_elem->>'set', ''), v_set_qual)));
                end if;
              end if;
              v_new_seen := v_new_seen || jsonb_build_array(v_seen_elem);
            end loop;
            if v_seen_changed then
              update public.logged_events set seen = v_new_seen where id = v_evt.id;
              v_owner_events_updated := v_owner_events_updated + 1;
            end if;
          end loop;
          if v_alter_ego_of is not null then
            insert into public.canonical_artists (key, name)
            values (coalesce(nullif(v_canonical_new_key, ''), v_univ_key), v_canonical_artist)
            on conflict (key) do nothing;
            select * into v_src from public.canonical_artists where key = coalesce(nullif(v_canonical_new_key, ''), v_univ_key) limit 1;
          else
            continue;
          end if;
        end if;

        if v_canonical_new_key = v_src.key or v_canonical_new_key = '' then
          update public.canonical_artists set name = v_canonical_artist where key = v_src.key;
          if v_set_qual is not null then
            update public.performances
            set "set" = coalesce(nullif("set", ''), v_set_qual)
            where artist_key = v_src.key;
          end if;
        else
          -- Key changed (e.g. Manilla Killa -> Manila Killa, Kepler -> Kep1er).
          select * into v_tgt from public.canonical_artists where key = v_canonical_new_key limit 1;
          if v_tgt.key is null then
            -- Free MBID on source before inserting renamed row.
            if v_src.mbid is not null then
              update public.canonical_artists set mbid = null where key = v_src.key;
            end if;
            insert into public.canonical_artists (key, name, mbid, resolved_at, alter_ego_of)
            values (v_canonical_new_key, v_canonical_artist, v_src.mbid, v_src.resolved_at, v_src.alter_ego_of)
            returning * into v_tgt;
          else
            if v_src.mbid is not null and v_tgt.mbid is null then
              update public.canonical_artists set mbid = null where key = v_src.key;
              update public.canonical_artists set mbid = v_src.mbid where key = v_tgt.key;
            end if;
          end if;

          for v_perf in select * from public.performances where artist_key = v_src.key loop
            select * into v_existing_perf
            from public.performances
            where edition_id = v_perf.edition_id and artist_key = v_tgt.key
              and coalesce(slot_id, '') = coalesce(v_perf.slot_id, '')
            limit 1;
            if v_existing_perf.id is not null then
              update public.performances set
                days = array(select distinct d from unnest(coalesce(v_existing_perf.days, '{}') || coalesce(v_perf.days, '{}')) d order by d),
                stages = array(select distinct s from unnest(coalesce(v_existing_perf.stages, '{}') || coalesce(v_perf.stages, '{}')) s),
                sources = coalesce(v_existing_perf.sources, '[]'::jsonb) || coalesce(v_perf.sources, '[]'::jsonb),
                "set" = coalesce(nullif(v_existing_perf."set", ''), v_set_qual, v_perf."set")
              where id = v_existing_perf.id;
              delete from public.performances where id = v_perf.id;
              v_perfs_deduped := v_perfs_deduped + 1;
            else
              update public.performances set
                artist_key = v_tgt.key,
                name = v_canonical_artist,
                "set" = coalesce(v_set_qual, v_perf."set")
              where id = v_perf.id;
              v_perfs_migrated := v_perfs_migrated + 1;
            end if;
          end loop;


          for v_genre in select * from public.artist_genres where artist_key = v_src.key loop
            if not exists (select 1 from public.artist_genres g2 where g2.artist_key = v_tgt.key and g2.source = v_genre.source) then
              insert into public.artist_genres (artist_key, source, name, mbid, genres, source_url, inputs, checked_at)
              values (v_tgt.key, v_genre.source, v_canonical_artist, coalesce(v_tgt.mbid, v_genre.mbid), v_genre.genres, v_genre.source_url, v_genre.inputs, v_genre.checked_at);
              select to_jsonb(g) into v_after from public.artist_genres g where g.artist_key = v_tgt.key and g.source = v_genre.source;
              insert into public.artist_genre_changes (artist_key, source, actor, reason, before, after)
              values (v_tgt.key, v_genre.source, p_actor, p_reason || ' (rename move)', null, v_after);
            end if;
            v_before := to_jsonb(v_genre);
            delete from public.artist_genres where artist_key = v_genre.artist_key and source = v_genre.source;
            insert into public.artist_genre_changes (artist_key, source, actor, reason, before, after)
            values (v_genre.artist_key, v_genre.source, p_actor, p_reason || ' (rename)', v_before, null);
          end loop;

          update public.canonical_artists set alter_ego_of = v_tgt.key where alter_ego_of = v_src.key;
          delete from public.canonical_artists where key = v_src.key;
          v_src := v_tgt;
        end if;

        -- Store old Artist string as redirect alias.
        if v_artist_key <> '' and v_artist_key <> v_src.key then
          insert into public.artist_aliases (alias_normalized, canonical_name)
          values (v_artist_key, v_canonical_artist)
          on conflict (alias_normalized) do update set canonical_name = excluded.canonical_name;
        end if;
        update public.artist_aliases set canonical_name = v_canonical_artist where canonical_name = v_artist;

        -- Owner personal log follow-through.
        for v_evt in
          select id, seen from public.logged_events
          where deleted_at is null
            and jsonb_typeof(seen) = 'array'
            and (p_owner_user_id is null or user_id = p_owner_user_id)
        loop
          v_new_seen := '[]'::jsonb;
          v_seen_changed := false;
          for v_seen_elem in select * from jsonb_array_elements(v_evt.seen) loop
            if (v_artist_key <> '' and v_seen_elem->>'key' = v_artist_key)
               or v_seen_elem->>'name' = v_artist then
              v_seen_changed := true;
              v_seen_elem := jsonb_set(v_seen_elem, '{key}', to_jsonb(v_src.key));
              v_seen_elem := jsonb_set(v_seen_elem, '{name}', to_jsonb(v_canonical_artist));
              if v_set_qual is not null then
                v_seen_elem := jsonb_set(v_seen_elem, '{set}', to_jsonb(coalesce(nullif(v_seen_elem->>'set', ''), v_set_qual)));
              end if;
            end if;
            v_new_seen := v_new_seen || jsonb_build_array(v_seen_elem);
          end loop;
          if v_seen_changed then
            update public.logged_events set seen = v_new_seen where id = v_evt.id;
            v_owner_events_updated := v_owner_events_updated + 1;
          end if;
        end loop;

        -- Also link alter ego if Alter_Ego_Of is populated on this rename row.
        if v_alter_ego_of is not null then
          v_parent := null;
          if v_alter_ego_key like 'mbid:%' then
            select * into v_parent from public.canonical_artists where mbid = substr(v_alter_ego_key, 6) limit 1;
          elsif v_alter_ego_key like 'artist:%' then
            select a.* into v_parent
            from _orig_artists o
            join public.canonical_artists a on a.key = o.key
            where o.name = substr(v_alter_ego_key, 8)
            limit 1;
            if v_parent.key is null and v_alter_ego_target_key <> '' then
              select * into v_parent from public.canonical_artists where key = v_alter_ego_target_key limit 1;
            end if;
          elsif v_alter_ego_key = 'NEW' then
            select * into v_parent from public.canonical_artists where key = v_alter_ego_target_key limit 1;
            if v_parent.key is null and v_alter_ego_target_key <> '' then
              insert into public.canonical_artists (key, name)
              values (v_alter_ego_target_key, v_alter_ego_of)
              returning * into v_parent;
              v_parent_stubs := v_parent_stubs + 1;
            end if;
          end if;
          if v_parent.key is null then
            v_failed := v_failed || jsonb_build_array(jsonb_build_object(
              'line', v_line, 'artist', v_artist, 'status', v_status,
              'targetKey', v_alter_ego_key, 'reason', 'Alter-ego parent not found: ' || v_alter_ego_of
            ));
          else
            update public.canonical_artists set alter_ego_of = v_parent.key where key = v_src.key;
          end if;
        end if;

      -- =====================================================================
      -- 6) link_alter_ego
      -- =====================================================================
      elsif v_status = 'link_alter_ego' then
        if v_src.key is null then
          v_univ_key := null;
          select u.key, u.name into v_univ_key, v_univ_name
          from _universe_keys u
          where u.name = v_artist or (v_artist_key <> '' and u.key = v_artist_key)
          limit 1;
          if v_univ_key is not null then
            insert into public.canonical_artists (key, name) values (v_univ_key, v_univ_name)
            on conflict (key) do nothing;
            select * into v_src from public.canonical_artists where key = v_univ_key limit 1;
          end if;
        end if;
        if v_src.key is null then
          v_failed := v_failed || jsonb_build_array(jsonb_build_object(
            'line', v_line, 'artist', v_artist, 'status', v_status,
            'targetKey', v_artist, 'reason', 'Alter-ego artist not found'
          ));
          continue;
        end if;

        v_parent := null;
        if v_alter_ego_key like 'mbid:%' then
          select * into v_parent from public.canonical_artists where mbid = substr(v_alter_ego_key, 6) limit 1;
        elsif v_alter_ego_key like 'artist:%' then
          select a.* into v_parent
          from _orig_artists o
          join public.canonical_artists a on a.key = o.key
          where o.name = substr(v_alter_ego_key, 8)
          limit 1;
          if v_parent.key is null and v_alter_ego_target_key <> '' then
            select * into v_parent from public.canonical_artists where key = v_alter_ego_target_key limit 1;
          end if;
        elsif v_alter_ego_key = 'NEW' then
          select * into v_parent from public.canonical_artists where key = v_alter_ego_target_key limit 1;
          if v_parent.key is null and v_alter_ego_target_key <> '' then
            insert into public.canonical_artists (key, name)
            values (v_alter_ego_target_key, v_alter_ego_of)
            returning * into v_parent;
            v_parent_stubs := v_parent_stubs + 1;
          end if;
        end if;

        if v_parent.key is null then
          v_failed := v_failed || jsonb_build_array(jsonb_build_object(
            'line', v_line, 'artist', v_artist, 'status', v_status,
            'targetKey', v_alter_ego_key, 'reason', 'Alter-ego parent not found: ' || v_alter_ego_of
          ));
        else
          update public.canonical_artists set alter_ego_of = v_parent.key where key = v_src.key;
        end if;
      end if;
    end loop;

    -- Owner personal entity records follow-through (merge/rename in user_entities).
    if coalesce(p_owner_user_id, public.owner_user_id()) is not null then
      -- Update owner's user_entities rows for renamed/merged/invalid artists where applicable.
      for v_row in select value from jsonb_array_elements(p_rows) value loop
        v_status := coalesce(v_row->>'status', '');
        v_artist_key := coalesce(v_row->>'artistKey', '');
        v_canonical_artist := coalesce(v_row->>'canonicalArtist', '');
        v_canonical_new_key := coalesce(v_row->>'canonicalNewKey', '');
        if v_status = 'rename' and v_artist_key <> '' and v_canonical_artist <> '' then
          select id into v_ent_id from public.user_entities
          where user_id = coalesce(p_owner_user_id, public.owner_user_id()) and kind = 'artist' and merged_into_id is null and name_normalized = v_artist_key
          limit 1;
          if v_ent_id is not null then
            select id into v_tgt_ent_id from public.user_entities
            where user_id = coalesce(p_owner_user_id, public.owner_user_id()) and kind = 'artist' and merged_into_id is null and name_normalized = v_canonical_new_key
            limit 1;
            if v_tgt_ent_id is null then
              update public.user_entities
              set name = v_canonical_artist, name_normalized = v_canonical_new_key, updated_at = now()
              where id = v_ent_id;
            elsif v_tgt_ent_id <> v_ent_id then
              update public.user_entities set merged_into_id = v_tgt_ent_id, updated_at = now() where id = v_ent_id;
            end if;
          end if;
        end if;
      end loop;
    end if;

    -- Post-commit assertions.
    if coalesce(array_length(v_deprecated_keys, 1), 0) > 0 then
      select count(*) into v_remaining_deprecated
      from public.canonical_artists where key = any(v_deprecated_keys);
    end if;

    select count(*) into v_orphaned_perfs
    from public.performances p
    left join public.canonical_artists a on a.key = p.artist_key
    where a.key is null;

    if coalesce(array_length(v_invalid_norms, 1), 0) > 0 then
      select count(*) into v_missing_blocklist
      from (select distinct x from unnest(v_invalid_norms) x) req
      left join public.extraction_blocklist b on b.domain = '*' and b.normalized = req.x
      where b.normalized is null;
    end if;

    v_report := jsonb_build_object(
      'dryRun', p_dry_run,
      'counts', v_counts,
      'totalRows', v_total_rows,
      'performancesMigrated', v_perfs_migrated,
      'performancesDeduped', v_perfs_deduped,
      'newArtistsInserted', v_new_artists,
      'parentStubsInserted', v_parent_stubs,
      'ownerEventsUpdated', v_owner_events_updated,
      'failedResolutions', v_failed,
      'assertions', jsonb_build_object(
        'remainingDeprecatedActive', v_remaining_deprecated,
        'orphanedPerformances', v_orphaned_perfs,
        'missingBlocklistEntries', v_missing_blocklist
      )
    );

    if p_dry_run then
      raise exception using errcode = 'P0099';
    end if;

    return v_report;
  exception
    when sqlstate 'P0099' then
      return v_report;
  end;
end;
$function$;
revoke all on function public.canonical_artist_cleanup(jsonb, boolean, text, text, uuid) from public, anon, authenticated;
grant execute on function public.canonical_artist_cleanup(jsonb, boolean, text, text, uuid) to service_role;

-- 9. Drop legacy single-tenant helper and tables.
drop function if exists public.canonical_json_entity(public.entities);
drop table if exists public.entity_aliases;
drop table if exists public.entity_links;
drop table if exists public.entity_history;
drop table if exists public.entities;

-- =============================================================================
-- Migration 0093: Pass 2 P2.2 Step A — Normalize logged_events.seen into
-- public.logged_event_sets with RLS, two partial unique indexes, deduped
-- backfill, SECURITY INVOKER views, and all 5 SQL RPCs updated.
--
-- Keeps public.logged_events.seen in dual-write sync for zero-downtime deploy
-- and rollback safety. A follow-up Step B migration drops logged_events.seen
-- after live soak.
--
-- Safe to run once on live data. Applied by Supabase GitHub integration on merge.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Table, RLS, grants, and indexes
-- -----------------------------------------------------------------------------
create table if not exists public.logged_event_sets (
  id uuid primary key default gen_random_uuid(),
  logged_event_id text not null references public.logged_events(id) on delete cascade,
  user_id uuid not null default public.owner_user_id() references auth.users(id) on delete cascade,
  artist_id uuid null,
  artist_key text not null,
  custom_artist_name text not null,
  billed_alias text null,
  set_qualifier text null,
  role text null check (role is null or role in ('headliner', 'support')),
  role_source text null check (role_source is null or role_source in ('you', 'lineup')),
  favourite boolean not null default false,
  solo boolean not null default false,
  solo_set text null,
  source text not null default 'you' check (source in ('you', 'lineup')),
  slot_id text null,
  b2b text[] not null default '{}',
  guests jsonb not null default '[]'::jsonb,
  position int not null default 0,
  created_at timestamptz not null default now()
);

alter table public.logged_event_sets enable row level security;

drop policy if exists own_rows on public.logged_event_sets;
create policy own_rows on public.logged_event_sets
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.logged_event_sets from public, anon;
grant select, insert, update, delete on public.logged_event_sets to authenticated, service_role;

create index if not exists logged_event_sets_event_pos_idx
  on public.logged_event_sets (logged_event_id, position);

create index if not exists logged_event_sets_user_event_idx
  on public.logged_event_sets (user_id, logged_event_id);

create index if not exists logged_event_sets_artist_key_idx
  on public.logged_event_sets (artist_key);

create unique index if not exists logged_event_sets_solo_uidx
  on public.logged_event_sets (logged_event_id, artist_key, coalesce(lower(btrim(set_qualifier)), ''))
  where slot_id is null;

create unique index if not exists logged_event_sets_slotted_uidx
  on public.logged_event_sets (logged_event_id, slot_id, artist_key)
  where slot_id is not null;

-- -----------------------------------------------------------------------------
-- 2. Helper functions
-- -----------------------------------------------------------------------------
create or replace function public.logged_event_sets_as_json(p_event_id text)
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select coalesce(
    jsonb_agg(
      jsonb_strip_nulls(jsonb_build_object(
        'id', s.id::text,
        'key', s.artist_key,
        'name', s.custom_artist_name,
        'from', s.source,
        'alias', nullif(s.billed_alias, ''),
        'role', s.role,
        'roleFrom', s.role_source,
        'favourite', case when s.favourite then true else null end,
        'set', nullif(s.set_qualifier, ''),
        'b2b', case when cardinality(s.b2b) > 0 then to_jsonb(s.b2b) else null end,
        'slotId', nullif(s.slot_id, ''),
        'solo', case when s.solo then true else null end,
        'soloSet', nullif(s.solo_set, ''),
        'artistId', s.artist_id::text,
        'guests', case when jsonb_typeof(s.guests) = 'array' and jsonb_array_length(s.guests) > 0 then s.guests else null end
      ))
      order by s.position, s.id
    ),
    '[]'::jsonb
  )
  from public.logged_event_sets s
  where s.logged_event_id = p_event_id;
$$;

revoke all on function public.logged_event_sets_as_json(text) from public, anon;
grant execute on function public.logged_event_sets_as_json(text) to authenticated, service_role;

create or replace function public.sync_logged_event_sets(
  p_event_id text,
  p_user_id uuid,
  p_seen jsonb
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := coalesce(p_user_id, public.owner_user_id());
begin
  delete from public.logged_event_sets where logged_event_id = p_event_id;

  if p_seen is null or jsonb_typeof(p_seen) <> 'array' or jsonb_array_length(p_seen) = 0 then
    return;
  end if;

  with raw_elems as (
    select
      p_event_id as logged_event_id,
      v_uid as user_id,
      (ord - 1)::int as pos,
      case
        when (elem->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          then (elem->>'id')::uuid
        else gen_random_uuid()
      end as id,
      case
        when (elem->>'artistId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          then (elem->>'artistId')::uuid
        else null
      end as artist_id,
      btrim(replace(coalesce(elem->>'key', ''), chr(160), ' ')) as artist_key,
      btrim(replace(coalesce(elem->>'name', ''), chr(160), ' ')) as custom_artist_name,
      nullif(btrim(replace(coalesce(elem->>'alias', ''), chr(160), ' ')), '') as billed_alias,
      nullif(btrim(replace(coalesce(elem->>'set', ''), chr(160), ' ')), '') as set_qualifier,
      case when elem->>'role' in ('headliner', 'support') then elem->>'role' else null end as role,
      case when elem->>'roleFrom' in ('you', 'lineup') then elem->>'roleFrom' else null end as role_source,
      coalesce((elem->>'favourite')::boolean, false) as favourite,
      coalesce((elem->>'solo')::boolean, false) as solo,
      nullif(btrim(replace(coalesce(elem->>'soloSet', ''), chr(160), ' ')), '') as solo_set,
      case when elem->>'from' in ('you', 'lineup') then elem->>'from' else 'you' end as source,
      nullif(btrim(coalesce(elem->>'slotId', '')), '') as slot_id,
      case
        when jsonb_typeof(elem->'b2b') = 'array'
          then coalesce(array(select btrim(x) from jsonb_array_elements_text(elem->'b2b') x where btrim(x) <> ''), '{}'::text[])
        else '{}'::text[]
      end as b2b,
      case
        when jsonb_typeof(elem->'guests') = 'array' then elem->'guests'
        else '[]'::jsonb
      end as guests
    from jsonb_array_elements(p_seen) with ordinality as t(elem, ord)
    where jsonb_typeof(elem) = 'object'
      and btrim(replace(coalesce(elem->>'key', ''), chr(160), ' ')) <> ''
      and btrim(replace(coalesce(elem->>'name', ''), chr(160), ' ')) <> ''
  ),
  filtered as (
    select r.*,
           coalesce(array(select x from unnest(r.b2b) x order by x), '{}'::text[]) as b2b_sorted
    from raw_elems r
  ),
  without_orphan_b2b as (
    select f.*
    from filtered f
    where not (
      f.slot_id is null
      and cardinality(f.b2b) > 0
      and exists (
        select 1
        from filtered s
        where s.slot_id is not null
          and s.artist_key = f.artist_key
          and cardinality(s.b2b) > 0
          and s.b2b_sorted = f.b2b_sorted
      )
    )
  ),
  deduped as (
    select
      logged_event_id,
      user_id,
      (array_agg(id order by (custom_artist_name <> upper(custom_artist_name)) desc, (source = 'you') desc, pos asc))[1] as id,
      (array_agg(artist_id order by (artist_id is not null) desc, pos asc))[1] as artist_id,
      artist_key,
      (array_agg(custom_artist_name order by (custom_artist_name <> upper(custom_artist_name)) desc, (source = 'you') desc, pos asc))[1] as custom_artist_name,
      (array_agg(billed_alias order by (billed_alias is not null) desc, pos asc))[1] as billed_alias,
      (array_agg(set_qualifier order by (set_qualifier is not null) desc, pos asc))[1] as set_qualifier,
      (array_agg(role order by (role is not null) desc, (role_source = 'you') desc, pos asc))[1] as role,
      (array_agg(role_source order by (role_source is not null) desc, (role_source = 'you') desc, pos asc))[1] as role_source,
      bool_or(favourite) as favourite,
      bool_or(solo) as solo,
      (array_agg(solo_set order by (solo_set is not null) desc, pos asc))[1] as solo_set,
      (array_agg(source order by (source = 'you') desc, pos asc))[1] as source,
      slot_id,
      coalesce(
      array(
        select jsonb_array_elements_text(
          (array_agg(to_jsonb(b2b) order by cardinality(b2b) desc, pos asc))[1]
        )
      ),
      '{}'::text[]
    ) as b2b,
      coalesce(
        (array_agg(guests order by jsonb_array_length(guests) desc, pos asc) filter (where jsonb_array_length(guests) > 0))[1],
        '[]'::jsonb
      ) as guests,
      min(pos) as min_pos
    from without_orphan_b2b
    group by
      logged_event_id,
      user_id,
      (slot_id is null),
      coalesce(slot_id, ''),
      slot_id,
      artist_key,
      case when slot_id is null then coalesce(lower(btrim(set_qualifier)), '') else '' end
  )
  insert into public.logged_event_sets (
    id, logged_event_id, user_id, artist_id, artist_key, custom_artist_name,
    billed_alias, set_qualifier, role, role_source, favourite, solo, solo_set,
    source, slot_id, b2b, guests, position
  )
  select
    case
      when row_number() over (partition by id order by min_pos, artist_key) = 1
        and not exists (select 1 from public.logged_event_sets ex where ex.id = deduped.id)
        then id
      else gen_random_uuid()
    end,
    logged_event_id, user_id, artist_id, artist_key, custom_artist_name,
    billed_alias, set_qualifier, role, role_source, favourite, solo, solo_set,
    source, slot_id, b2b, guests,
    (row_number() over (order by min_pos, artist_key, id) - 1)::int
  from deduped;
end;
$$;

revoke all on function public.sync_logged_event_sets(text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.sync_logged_event_sets(text, uuid, jsonb) to service_role;

-- -----------------------------------------------------------------------------
-- 3. Backfill and deduplicate all existing logged_events.seen (active + deleted)
-- -----------------------------------------------------------------------------
with raw_elems as (
  select
    le.id as logged_event_id,
    le.user_id,
    (ord - 1)::int as pos,
    case
      when (elem->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (elem->>'id')::uuid
      else gen_random_uuid()
    end as id,
    case
      when (elem->>'artistId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (elem->>'artistId')::uuid
      else null
    end as artist_id,
    btrim(replace(coalesce(elem->>'key', ''), chr(160), ' ')) as artist_key,
    btrim(replace(coalesce(elem->>'name', ''), chr(160), ' ')) as custom_artist_name,
    nullif(btrim(replace(coalesce(elem->>'alias', ''), chr(160), ' ')), '') as billed_alias,
    case
      when btrim(replace(coalesce(elem->>'set', ''), chr(160), ' ')) = 'WWholesome Riddim Set'
        then 'Wholesome Riddim Set'
      else nullif(btrim(replace(coalesce(elem->>'set', ''), chr(160), ' ')), '')
    end as set_qualifier,
    case when elem->>'role' in ('headliner', 'support') then elem->>'role' else null end as role,
    case when elem->>'roleFrom' in ('you', 'lineup') then elem->>'roleFrom' else null end as role_source,
    coalesce((elem->>'favourite')::boolean, false) as favourite,
    coalesce((elem->>'solo')::boolean, false) as solo,
    nullif(btrim(replace(coalesce(elem->>'soloSet', ''), chr(160), ' ')), '') as solo_set,
    case when elem->>'from' in ('you', 'lineup') then elem->>'from' else 'you' end as source,
    nullif(btrim(coalesce(elem->>'slotId', '')), '') as slot_id,
    case
      when jsonb_typeof(elem->'b2b') = 'array'
        then coalesce(array(select btrim(x) from jsonb_array_elements_text(elem->'b2b') x where btrim(x) <> ''), '{}'::text[])
      else '{}'::text[]
    end as b2b,
    case
      when jsonb_typeof(elem->'guests') = 'array' then elem->'guests'
      else '[]'::jsonb
    end as guests
  from public.logged_events le,
       jsonb_array_elements(le.seen) with ordinality as t(elem, ord)
  where jsonb_typeof(le.seen) = 'array'
    and jsonb_array_length(le.seen) > 0
    and jsonb_typeof(elem) = 'object'
    and btrim(replace(coalesce(elem->>'key', ''), chr(160), ' ')) <> ''
    and btrim(replace(coalesce(elem->>'name', ''), chr(160), ' ')) <> ''
),
filtered as (
  select r.*,
         coalesce(array(select x from unnest(r.b2b) x order by x), '{}'::text[]) as b2b_sorted
  from raw_elems r
),
-- Drop orphan slot_id IS NULL B2B duplicates (e.g. Kaskade at Sun Soaked 10321d62)
-- while keeping legitimate solo + B2B festival appearances (e.g. Zedd, KI/KI).
without_orphan_b2b as (
  select f.*
  from filtered f
  where not (
    f.slot_id is null
    and cardinality(f.b2b) > 0
    and exists (
      select 1
      from filtered s
      where s.logged_event_id = f.logged_event_id
        and s.slot_id is not null
        and s.artist_key = f.artist_key
        and cardinality(s.b2b) > 0
        and s.b2b_sorted = f.b2b_sorted
    )
  )
),
deduped as (
  select
    logged_event_id,
    user_id,
    (array_agg(id order by (custom_artist_name <> upper(custom_artist_name)) desc, (source = 'you') desc, pos asc))[1] as id,
    (array_agg(artist_id order by (artist_id is not null) desc, pos asc))[1] as artist_id,
    artist_key,
    (array_agg(custom_artist_name order by (custom_artist_name <> upper(custom_artist_name)) desc, (source = 'you') desc, pos asc))[1] as custom_artist_name,
    (array_agg(billed_alias order by (billed_alias is not null) desc, pos asc))[1] as billed_alias,
    (array_agg(set_qualifier order by (set_qualifier is not null) desc, pos asc))[1] as set_qualifier,
    (array_agg(role order by (role is not null) desc, (role_source = 'you') desc, pos asc))[1] as role,
    (array_agg(role_source order by (role_source is not null) desc, (role_source = 'you') desc, pos asc))[1] as role_source,
    bool_or(favourite) as favourite,
    bool_or(solo) as solo,
    (array_agg(solo_set order by (solo_set is not null) desc, pos asc))[1] as solo_set,
    (array_agg(source order by (source = 'you') desc, pos asc))[1] as source,
    slot_id,
    coalesce(
      array(
        select jsonb_array_elements_text(
          (array_agg(to_jsonb(b2b) order by cardinality(b2b) desc, pos asc))[1]
        )
      ),
      '{}'::text[]
    ) as b2b,
    coalesce(
      (array_agg(guests order by jsonb_array_length(guests) desc, pos asc) filter (where jsonb_array_length(guests) > 0))[1],
      '[]'::jsonb
    ) as guests,
    min(pos) as min_pos
  from without_orphan_b2b
  group by
    logged_event_id,
    user_id,
    (slot_id is null),
    coalesce(slot_id, ''),
    slot_id,
    artist_key,
    case when slot_id is null then coalesce(lower(btrim(set_qualifier)), '') else '' end
)
insert into public.logged_event_sets (
  id, logged_event_id, user_id, artist_id, artist_key, custom_artist_name,
  billed_alias, set_qualifier, role, role_source, favourite, solo, solo_set,
  source, slot_id, b2b, guests, position
)
select
  case
    when row_number() over (partition by id order by logged_event_id, min_pos, artist_key) = 1
      then id
    else gen_random_uuid()
  end,
  logged_event_id, user_id, artist_id, artist_key, custom_artist_name,
  billed_alias, set_qualifier, role, role_source, favourite, solo, solo_set,
  source, slot_id, b2b, guests,
  (row_number() over (partition by logged_event_id order by min_pos, artist_key, id) - 1)::int
from deduped;

-- Sync logged_events.seen once (without touching updated_at) so legacy JSONB
-- and logged_event_sets_as_json() share identical UUIDs and deduped rows.
update public.logged_events le
set seen = public.logged_event_sets_as_json(le.id)
where exists (select 1 from public.logged_event_sets s where s.logged_event_id = le.id)
  and le.seen is distinct from public.logged_event_sets_as_json(le.id);

-- Pre-commit parity assertion.
do $$
declare
  v_missing bigint;
  v_mismatch bigint;
begin
  select count(*) into v_missing
  from public.logged_events le
  where jsonb_typeof(le.seen) = 'array'
    and jsonb_array_length(le.seen) > 0
    and not exists (select 1 from public.logged_event_sets s where s.logged_event_id = le.id);

  if v_missing > 0 then
    raise exception 'P2.2 abort: % logged_events row(s) with seen entries are missing from logged_event_sets', v_missing;
  end if;

  select count(*) into v_mismatch
  from public.logged_events le
  where jsonb_typeof(le.seen) = 'array'
    and jsonb_array_length(le.seen) > 0
    and le.seen is distinct from public.logged_event_sets_as_json(le.id);

  if v_mismatch > 0 then
    raise exception 'P2.2 abort: % logged_events row(s) diverge from logged_event_sets_as_json()', v_mismatch;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. SECURITY INVOKER views
-- -----------------------------------------------------------------------------
create or replace view public.logged_events_slim
with (security_invoker = true) as
select
  id,
  user_id,
  name,
  year,
  month,
  start_date,
  end_date,
  venue,
  city,
  region,
  country,
  lineup_job_id,
  edition_id,
  public.logged_event_sets_as_json(id) as seen,
  kind,
  format,
  series,
  series_slug,
  weekend,
  attendance,
  weather,
  days_attended,
  companions,
  rating,
  ticket_price,
  ticket_currency,
  notes,
  person_ids,
  overrides,
  venue_id,
  place_id,
  series_id,
  companion_ids,
  created_at,
  updated_at,
  deleted_at,
  case
    when coalesce(details->>'status', '') in ('choose', 'candidates') then details
    else jsonb_strip_nulls(jsonb_build_object(
      'status', coalesce(details->>'status', 'pending'),
      'candidates', '[]'::jsonb,
      'notes', '[]'::jsonb,
      'autoLinked', details->'autoLinked'
    ))
  end as details,
  exists (
    select 1
    from jsonb_each(coalesce(sources, '{}'::jsonb)) as kv(k, v)
    where kv.k <> 'ticketPrice' and kv.v->>'sourceType' = 'email'
  ) as from_email,
  (
    start_date is not null
    and coalesce(details->>'status', '') in ('matched', 'resolved')
    and jsonb_typeof(details->'candidates') = 'array'
    and jsonb_array_length(details->'candidates') > 0
    and (
      (details->'candidates'->0->>'startDate') = start_date::text
      or (
        (details->'candidates'->0->>'startDate') is not null
        and (details->'candidates'->0->>'endDate') is not null
        and (details->'candidates'->0->>'startDate') <= start_date::text
        and start_date::text <= (details->'candidates'->0->>'endDate')
      )
    )
    and exists (
      select 1
      from jsonb_array_elements(coalesce(details->'candidates'->0->'sources', '[]'::jsonb)) as src
      where coalesce(src->'fields', '[]'::jsonb) ? 'startDate'
    )
  ) as date_confirmed
from public.logged_events
where deleted_at is null;

revoke all on public.logged_events_slim from public, anon;
grant select on public.logged_events_slim to authenticated, service_role;

create or replace view public.active_logged_event_sets
with (security_invoker = true) as
select s.*
from public.logged_event_sets s
join public.logged_events e on e.id = s.logged_event_id
where e.deleted_at is null;

revoke all on public.active_logged_event_sets from public, anon;
grant select on public.active_logged_event_sets to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Update all 5 SQL RPCs touching seen
-- -----------------------------------------------------------------------------

-- 5a. seen_act_names()
create or replace function public.seen_act_names()
returns table(artist_key text, name text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select btrim(s.artist_key) as artist_key, min(btrim(s.custom_artist_name)) as name
  from public.logged_event_sets s
  join public.logged_events e on e.id = s.logged_event_id
  where e.deleted_at is null
    and coalesce(btrim(s.artist_key), '') <> ''
    and coalesce(btrim(s.custom_artist_name), '') <> ''
    and s.custom_artist_name not like 'v1:%'
  group by btrim(s.artist_key);
$$;

revoke all on function public.seen_act_names() from public, anon, authenticated;
grant execute on function public.seen_act_names() to service_role;

-- 5b. canonical_community_counts()
create or replace function public.canonical_community_counts()
returns table(name_key text, member_count integer)
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
  select pairs.name_key, count(distinct pairs.user_id)::int
  from (
    select e.user_id,
           coalesce(
             nullif(public.artist_key_fold(s.artist_key), ''),
             public.artist_key_fold(
               regexp_replace(replace(extensions.unaccent(s.custom_artist_name), '&', ' and '), '[^a-zA-Z0-9]+', ' ', 'g')
             )
           ) as name_key
    from public.logged_event_sets s
    join public.logged_events e on e.id = s.logged_event_id
    where e.deleted_at is null
      and btrim(s.custom_artist_name) <> ''
      and s.custom_artist_name not like 'v1:%'
  ) pairs
  where pairs.name_key <> ''
  group by pairs.name_key;
$$;

revoke all on function public.canonical_community_counts() from public, anon, authenticated;
grant execute on function public.canonical_community_counts() to service_role;

-- 5c. canonical_artist_state()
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
    select jsonb_build_object('id', e.id, 'seen', public.logged_event_sets_as_json(e.id)) as j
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

-- 5d. canonical_artist_write()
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
  v_ev jsonb;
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

  for v_ev in select value from jsonb_array_elements(coalesce(c #> array['events', p_to], '[]')) loop
    perform public.sync_logged_event_sets(v_ev ->> 'id', v_uid, v_ev -> 'seen');
  end loop;
end;
$function$;

revoke all on function public.canonical_artist_write(jsonb, text, text, uuid) from public, anon, authenticated;

-- 5e. canonical_artist_cleanup()
CREATE OR REPLACE FUNCTION public.canonical_artist_cleanup(
  p_rows jsonb,
  p_dry_run boolean DEFAULT true,
  p_actor text DEFAULT 'system:artist-cleanup'::text,
  p_reason text DEFAULT 'Artist entity cleanup'::text,
  p_owner_user_id uuid DEFAULT NULL::uuid
)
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

  v_set record;
  v_existing_set_id uuid;
  v_target_set_qual text;
  v_affected_events text[];
  v_evt_id text;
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
    create temp table _orig_artists (
      key text primary key,
      name text not null,
      mbid text
    ) on commit drop;

    insert into _orig_artists (key, name, mbid)
    select a.key, a.name, a.mbid from public.canonical_artists a;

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

        with deleted_sets as (
          delete from public.logged_event_sets s
          using public.logged_events e
          where s.logged_event_id = e.id
            and e.deleted_at is null
            and (p_owner_user_id is null or e.user_id = p_owner_user_id)
            and (
              (v_src.key is not null and s.artist_key = v_src.key)
              or (v_artist_key <> '' and s.artist_key = v_artist_key)
              or s.custom_artist_name = v_artist
            )
          returning s.logged_event_id
        )
        select coalesce(array_agg(distinct logged_event_id), '{}'::text[])
          into v_affected_events
        from deleted_sets;

        foreach v_evt_id in array v_affected_events loop
          update public.logged_events set seen = public.logged_event_sets_as_json(v_evt_id) where id = v_evt_id;
          v_owner_events_updated := v_owner_events_updated + 1;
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

        if v_artist_key <> '' and v_artist_key <> v_tgt.key then
          insert into public.artist_aliases (alias_normalized, canonical_name)
          values (v_artist_key, v_tgt.name)
          on conflict (alias_normalized) do update set canonical_name = excluded.canonical_name;
        end if;

        if v_src.key is not null and v_src.key <> v_tgt.key then
          v_deprecated_keys := array_append(v_deprecated_keys, v_src.key);

          if v_status = 'merge_duplicate' and v_src.mbid is not null and v_tgt.mbid is null then
            update public.canonical_artists set mbid = null where key = v_src.key;
            update public.canonical_artists set mbid = v_src.mbid where key = v_tgt.key;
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

        v_affected_events := '{}'::text[];
        for v_set in
          select s.*
          from public.logged_event_sets s
          join public.logged_events e on e.id = s.logged_event_id
          where e.deleted_at is null
            and (p_owner_user_id is null or e.user_id = p_owner_user_id)
            and (
              (v_src.key is not null and s.artist_key = v_src.key)
              or (v_artist_key <> '' and s.artist_key = v_artist_key)
              or s.custom_artist_name = v_artist
            )
        loop
          v_target_set_qual := case
            when v_status = 'remap_set' and v_set_qual is not null
              then coalesce(nullif(v_set.set_qualifier, ''), v_set_qual)
            else v_set.set_qualifier
          end;

          select s2.id into v_existing_set_id
          from public.logged_event_sets s2
          where s2.logged_event_id = v_set.logged_event_id
            and s2.id <> v_set.id
            and s2.artist_key = v_tgt.key
            and (
              (v_set.slot_id is null and s2.slot_id is null and coalesce(lower(btrim(s2.set_qualifier)), '') = coalesce(lower(btrim(v_target_set_qual)), ''))
              or (v_set.slot_id is not null and s2.slot_id = v_set.slot_id)
            )
          limit 1;

          if v_existing_set_id is not null then
            update public.logged_event_sets set
              favourite = favourite or v_set.favourite,
              solo = solo or v_set.solo,
              role = coalesce(role, v_set.role),
              role_source = coalesce(role_source, v_set.role_source)
            where id = v_existing_set_id;
            delete from public.logged_event_sets where id = v_set.id;
          else
            update public.logged_event_sets set
              artist_key = v_tgt.key,
              custom_artist_name = v_tgt.name,
              set_qualifier = v_target_set_qual
            where id = v_set.id;
          end if;

          if not (v_set.logged_event_id = any(v_affected_events)) then
            v_affected_events := array_append(v_affected_events, v_set.logged_event_id);
          end if;
        end loop;

        foreach v_evt_id in array v_affected_events loop
          update public.logged_events set seen = public.logged_event_sets_as_json(v_evt_id) where id = v_evt_id;
          v_owner_events_updated := v_owner_events_updated + 1;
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

        v_affected_events := '{}'::text[];
        for v_set in
          select s.*
          from public.logged_event_sets s
          join public.logged_events e on e.id = s.logged_event_id
          where e.deleted_at is null
            and (p_owner_user_id is null or e.user_id = p_owner_user_id)
            and (
              (v_src.key is not null and s.artist_key = v_src.key)
              or (v_artist_key <> '' and s.artist_key = v_artist_key)
              or s.custom_artist_name = v_artist
            )
        loop
          v_seen_slot := coalesce(nullif(v_set.slot_id, ''), gen_random_uuid()::text);
          delete from public.logged_event_sets where id = v_set.id;
          for v_idx in 1..array_length(v_split_resolved_keys, 1) loop
            v_b2b_keys := array(
              select x from unnest(v_split_resolved_keys) with ordinality as t(x, i)
              where i <> v_idx
            );
            insert into public.logged_event_sets (
              id, logged_event_id, user_id, artist_id, artist_key, custom_artist_name,
              billed_alias, set_qualifier, role, role_source, favourite, solo, solo_set,
              source, slot_id, b2b, guests, position
            ) values (
              gen_random_uuid(),
              v_set.logged_event_id, v_set.user_id, v_set.artist_id,
              v_split_resolved_keys[v_idx], v_split_resolved_names[v_idx],
              coalesce(v_combo_alias, v_set.billed_alias),
              coalesce(v_set_qual, v_set.set_qualifier),
              v_set.role, v_set.role_source, v_set.favourite, v_set.solo, v_set.solo_set,
              v_set.source, v_seen_slot, v_b2b_keys, v_set.guests, v_set.position
            )
            on conflict do nothing;
          end loop;
          if not (v_set.logged_event_id = any(v_affected_events)) then
            v_affected_events := array_append(v_affected_events, v_set.logged_event_id);
          end if;
        end loop;

        foreach v_evt_id in array v_affected_events loop
          update public.logged_events set seen = public.logged_event_sets_as_json(v_evt_id) where id = v_evt_id;
          v_owner_events_updated := v_owner_events_updated + 1;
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

          v_affected_events := '{}'::text[];
          for v_set in
            select s.*
            from public.logged_event_sets s
            join public.logged_events e on e.id = s.logged_event_id
            where e.deleted_at is null
              and (p_owner_user_id is null or e.user_id = p_owner_user_id)
              and (
                s.artist_key = v_univ_key
                or (v_artist_key <> '' and s.artist_key = v_artist_key)
                or s.custom_artist_name = v_artist
              )
          loop
            v_target_set_qual := case
              when v_set_qual is not null then coalesce(nullif(v_set.set_qualifier, ''), v_set_qual)
              else v_set.set_qualifier
            end;
            select s2.id into v_existing_set_id
            from public.logged_event_sets s2
            where s2.logged_event_id = v_set.logged_event_id
              and s2.id <> v_set.id
              and s2.artist_key = coalesce(nullif(v_canonical_new_key, ''), v_univ_key)
              and (
                (v_set.slot_id is null and s2.slot_id is null and coalesce(lower(btrim(s2.set_qualifier)), '') = coalesce(lower(btrim(v_target_set_qual)), ''))
                or (v_set.slot_id is not null and s2.slot_id = v_set.slot_id)
              )
            limit 1;
            if v_existing_set_id is not null then
              update public.logged_event_sets set
                favourite = favourite or v_set.favourite,
                solo = solo or v_set.solo,
                role = coalesce(role, v_set.role),
                role_source = coalesce(role_source, v_set.role_source)
              where id = v_existing_set_id;
              delete from public.logged_event_sets where id = v_set.id;
            else
              update public.logged_event_sets set
                artist_key = coalesce(nullif(v_canonical_new_key, ''), v_univ_key),
                custom_artist_name = v_canonical_artist,
                set_qualifier = v_target_set_qual
              where id = v_set.id;
            end if;
            if not (v_set.logged_event_id = any(v_affected_events)) then
              v_affected_events := array_append(v_affected_events, v_set.logged_event_id);
            end if;
          end loop;
          foreach v_evt_id in array v_affected_events loop
            update public.logged_events set seen = public.logged_event_sets_as_json(v_evt_id) where id = v_evt_id;
            v_owner_events_updated := v_owner_events_updated + 1;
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
          select * into v_tgt from public.canonical_artists where key = v_canonical_new_key limit 1;
          if v_tgt.key is null then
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

        if v_artist_key <> '' and v_artist_key <> v_src.key then
          insert into public.artist_aliases (alias_normalized, canonical_name)
          values (v_artist_key, v_canonical_artist)
          on conflict (alias_normalized) do update set canonical_name = excluded.canonical_name;
        end if;
        update public.artist_aliases set canonical_name = v_canonical_artist where canonical_name = v_artist;

        v_affected_events := '{}'::text[];
        for v_set in
          select s.*
          from public.logged_event_sets s
          join public.logged_events e on e.id = s.logged_event_id
          where e.deleted_at is null
            and (p_owner_user_id is null or e.user_id = p_owner_user_id)
            and (
              (v_artist_key <> '' and s.artist_key = v_artist_key)
              or s.custom_artist_name = v_artist
            )
        loop
          v_target_set_qual := case
            when v_set_qual is not null then coalesce(nullif(v_set.set_qualifier, ''), v_set_qual)
            else v_set.set_qualifier
          end;
          select s2.id into v_existing_set_id
          from public.logged_event_sets s2
          where s2.logged_event_id = v_set.logged_event_id
            and s2.id <> v_set.id
            and s2.artist_key = v_src.key
            and (
              (v_set.slot_id is null and s2.slot_id is null and coalesce(lower(btrim(s2.set_qualifier)), '') = coalesce(lower(btrim(v_target_set_qual)), ''))
              or (v_set.slot_id is not null and s2.slot_id = v_set.slot_id)
            )
          limit 1;
          if v_existing_set_id is not null then
            update public.logged_event_sets set
              favourite = favourite or v_set.favourite,
              solo = solo or v_set.solo,
              role = coalesce(role, v_set.role),
              role_source = coalesce(role_source, v_set.role_source)
            where id = v_existing_set_id;
            delete from public.logged_event_sets where id = v_set.id;
          else
            update public.logged_event_sets set
              artist_key = v_src.key,
              custom_artist_name = v_canonical_artist,
              set_qualifier = v_target_set_qual
            where id = v_set.id;
          end if;
          if not (v_set.logged_event_id = any(v_affected_events)) then
            v_affected_events := array_append(v_affected_events, v_set.logged_event_id);
          end if;
        end loop;
        foreach v_evt_id in array v_affected_events loop
          update public.logged_events set seen = public.logged_event_sets_as_json(v_evt_id) where id = v_evt_id;
          v_owner_events_updated := v_owner_events_updated + 1;
        end loop;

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

    if coalesce(p_owner_user_id, public.owner_user_id()) is not null then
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

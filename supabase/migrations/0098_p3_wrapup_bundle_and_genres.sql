-- Pass 2 P3 PR 1 (additive phase): P2 wrap-up, hybrid read RPC get_member_events_bundle,
-- and genre hierarchy cleanup (folding genre_umbrellas into genre_relations).
-- Safe deploy ordering: does NOT drop source_documents.body, genre_umbrellas, or genres.parent.
-- Those drops wait until the R2 drain finishes (body) and the updated Worker is live.

-- 1. P2 wrap-up: remove bogus overrides activity_log rows emitted before overrides was ignored.
delete from public.activity_log
where field = 'overrides'
  and before_value is null
  and after_value = '{}'::jsonb;

-- 2. P3.7: allow authenticated members to read shared brands (required for SECURITY INVOKER bundle RPC).
grant select on table public.brands to authenticated;
drop policy if exists members_read on public.brands;
create policy members_read on public.brands
  for select
  to authenticated
  using (true);

-- 3. P3.7: hybrid read RPC bundling slim logged_events + grouped logged_event_sets +
-- edition headers (with event_series & brands) + canonical_venues format/setting +
-- tour siblings + lineup facts + lookup job summaries (without candidate JSONB).
-- Display title, override precedence, and Day N formatting stay in shared TypeScript.
create or replace function public.get_member_events_bundle(p_user_id uuid default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := case
    when auth.role() = 'authenticated' then auth.uid()
    else p_user_id
  end;
  v_events jsonb := '[]'::jsonb;
  v_edition_ids text[] := '{}';
  v_venue_ids text[] := '{}';
  v_tour_slugs text[] := '{}';
  v_job_ids text[] := '{}';
  v_headers jsonb := '[]'::jsonb;
  v_venue_formats jsonb := '[]'::jsonb;
  v_tour_siblings jsonb := '[]'::jsonb;
  v_lineup_facts jsonb := '[]'::jsonb;
  v_jobs jsonb := '[]'::jsonb;
begin
  -- Active slim events with ONE grouped logged_event_sets aggregation (no per-row scalar call).
  with sets_by_event as (
    select
      s.logged_event_id,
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
      ) as seen
    from public.logged_event_sets s
    where v_user_id is null or s.user_id = v_user_id
    group by s.logged_event_id
  ),
  ev_rows as (
    select
      le.id,
      le.user_id,
      le.name,
      le.year,
      le.month,
      le.start_date,
      le.end_date,
      le.venue,
      le.city,
      le.region,
      le.country,
      le.lineup_job_id,
      le.edition_id,
      coalesce(sb.seen, '[]'::jsonb) as seen,
      le.kind,
      le.format,
      le.series,
      le.series_slug,
      le.weekend,
      le.attendance,
      le.weather,
      le.days_attended,
      le.companions,
      le.rating,
      le.ticket_price,
      le.ticket_currency,
      le.notes,
      le.person_ids,
      le.overrides,
      le.venue_id,
      le.place_id,
      le.series_id,
      le.companion_ids,
      le.created_at,
      le.updated_at,
      le.deleted_at,
      case
        when coalesce(le.details->>'status', '') in ('choose', 'candidates') then le.details
        else jsonb_strip_nulls(jsonb_build_object(
          'status', coalesce(le.details->>'status', 'pending'),
          'candidates', '[]'::jsonb,
          'notes', '[]'::jsonb,
          'autoLinked', le.details->'autoLinked'
        ))
      end as details,
      (coalesce(le.captured->>'source', '') = 'email') as from_email,
      coalesce((le.captured->>'dateConfirmed')::boolean, false) as date_confirmed
    from public.logged_events le
    left join sets_by_event sb on sb.logged_event_id = le.id
    where le.deleted_at is null
      and (v_user_id is null or le.user_id = v_user_id)
  )
  select
    coalesce(jsonb_agg(to_jsonb(ev_rows)), '[]'::jsonb),
    coalesce(array_agg(distinct edition_id) filter (where edition_id is not null), '{}'),
    coalesce(array_agg(distinct lineup_job_id) filter (where lineup_job_id is not null), '{}')
  into v_events, v_edition_ids, v_job_ids
  from ev_rows;

  if cardinality(v_edition_ids) > 0 then
    with hdr as (
      select
        e.id,
        e.key,
        e.series_slug,
        e.year,
        e.name,
        e.start_date,
        e.end_date,
        e.venue,
        e.city,
        e.region,
        e.country,
        e.weekends,
        e.status,
        e.venue_id,
        e.subject_key,
        e.has_lineup,
        e.confirmed_at,
        e.updated_at,
        e.fact_source_note,
        e.subtitle,
        e.format,
        e.format_reason,
        e.house_rules,
        e.cancelled,
        case when s.slug is null then null else jsonb_build_object(
          'name', s.name,
          'brand', s.brand,
          'brand_id', s.brand_id,
          'qualifier', s.qualifier,
          'aliases', s.aliases,
          'kind', s.kind,
          'city', s.city,
          'region', s.region,
          'country', s.country,
          'artist_keys', s.artist_keys,
          'brands', case when b.id is null then null else jsonb_build_object(
            'name', b.name,
            'artist_keys', b.artist_keys
          ) end
        ) end as event_series,
        s.kind as _series_kind
      from public.event_editions e
      left join public.event_series s on s.slug = e.series_slug
      left join public.brands b on b.id = s.brand_id
      where e.id = any(v_edition_ids)
    )
    select
      coalesce(jsonb_agg(to_jsonb(hdr) - '_series_kind'), '[]'::jsonb),
      coalesce(array_agg(distinct venue_id) filter (where venue_id is not null), '{}'),
      coalesce(array_agg(distinct series_slug) filter (where _series_kind = 'tour' and series_slug is not null), '{}')
    into v_headers, v_venue_ids, v_tour_slugs
    from hdr;

    select coalesce(jsonb_agg(jsonb_build_object(
      'edition_id', f.edition_id,
      'act_count', f.act_count,
      'has_clashfinder', f.has_clashfinder
    )), '[]'::jsonb)
    into v_lineup_facts
    from public.edition_lineup_facts(v_edition_ids) f;
  end if;

  if cardinality(v_venue_ids) > 0 then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', cv.id,
      'default_format', cv.default_format,
      'setting', cv.setting
    )), '[]'::jsonb)
    into v_venue_formats
    from public.canonical_venues cv
    where cv.id = any(v_venue_ids)
      and (cv.default_format is not null or cv.setting is not null);
  end if;

  if cardinality(v_tour_slugs) > 0 then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id,
      'series_slug', e.series_slug,
      'start_date', e.start_date,
      'city', e.city,
      'venue', e.venue,
      'format', e.format,
      'cancelled', e.cancelled
    ) order by e.start_date asc nulls last, e.id asc), '[]'::jsonb)
    into v_tour_siblings
    from public.event_editions e
    where e.series_slug = any(v_tour_slugs)
      and e.status <> 'draft';
  end if;

  if cardinality(v_job_ids) > 0 then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', j.id,
      'event_id', j.event_id,
      'status', j.status,
      'waiting_reason', j.waiting_reason,
      'next_attempt_at', j.next_attempt_at,
      'act_count', case
        when j.status = 'needs_review' and jsonb_typeof(j.candidate->'performers') = 'array'
          then jsonb_array_length(j.candidate->'performers')
        else 0
      end
    )), '[]'::jsonb)
    into v_jobs
    from public.lookup_jobs j
    where j.id = any(v_job_ids)
      and (v_user_id is null or j.user_id = v_user_id);
  end if;

  return jsonb_build_object(
    'events', v_events,
    'headers', v_headers,
    'venueFormats', v_venue_formats,
    'tourSiblings', v_tour_siblings,
    'lineupFacts', v_lineup_facts,
    'jobs', v_jobs
  );
end;
$$;

revoke all on function public.get_member_events_bundle(uuid) from public, anon;
grant execute on function public.get_member_events_bundle(uuid) to authenticated, service_role;

-- 4. P3.6 (additive): fold genre_umbrellas into genre_relations (type = 'umbrella').
-- Keeps public.genre_umbrellas in sync during the transition window.
alter table public.genre_relations drop constraint if exists genre_relations_type_check;
alter table public.genre_relations add constraint genre_relations_type_check
  check (type = any (array['secondary_parent'::text, 'adjacent'::text, 'derived_from'::text, 'umbrella'::text]));

insert into public.genre_relations (source_key, target_key, type, weight, origin)
select gu.genre_key, gu.umbrella_key, 'umbrella', 1, 'curated'
from public.genre_umbrellas gu
where gu.genre_key <> gu.umbrella_key
on conflict (source_key, target_key, type) do nothing;

create or replace function public.genre_vocabulary_images(p_keys text[])
returns jsonb
language sql
stable
set search_path to 'public', 'pg_temp'
as $function$
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'key', g.key,
             'name', g.name,
             'level', g.level,
             'aliases', coalesce((select jsonb_agg(jsonb_build_object('key', a.alias_key, 'alias', a.alias) order by a.alias_key)
                                    from public.genre_aliases a where a.genre_key = g.key), '[]'::jsonb),
             'umbrellas', coalesce((select jsonb_agg(r.target_key order by r.target_key)
                                      from public.genre_relations r where r.source_key = g.key and r.type = 'umbrella'), '[]'::jsonb),
             'relations', coalesce((select jsonb_agg(jsonb_build_object('target', r.target_key, 'type', r.type,
                                                                        'weight', r.weight, 'origin', r.origin)
                                                     order by r.target_key, r.type)
                                      from public.genre_relations r where r.source_key = g.key and r.type <> 'umbrella'), '[]'::jsonb))
           || case when g.parent is null then '{}'::jsonb else jsonb_build_object('parent', g.parent) end
           || case when g.primary_parent_key is null then '{}'::jsonb else jsonb_build_object('primaryParent', g.primary_parent_key) end
           || case when g.specificity_tier is null then '{}'::jsonb else jsonb_build_object('tier', g.specificity_tier) end
           order by g.key), '[]'::jsonb)
  from public.genres g
  where g.key = any(p_keys);
$function$;

create or replace function public.genre_vocabulary_write(p_after jsonb, p_operation text, p_actor text, p_reason text, p_summary text)
returns genre_changes
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  r jsonb; a jsonb; u jsonb; rel jsonb;
  v_key text; v_image jsonb; v_alias_key text; v_alias text; v_umbrella text; v_target text; v_parent text;
  v_keys text[]; v_deleted text[]; v_full text[]; v_touched text[];
  v_before jsonb; v_after jsonb; v_change public.genre_changes;
begin
  if jsonb_typeof(p_after) is distinct from 'array' then
    raise exception 'genre_vocabulary_write: p_after must be an array';
  end if;
  if p_actor is null or not (p_actor = 'owner' or p_actor like 'system:%') then
    raise exception 'genre_vocabulary_write: actor must be owner or system:<job>';
  end if;
  if p_operation is null or p_operation not in ('rename','alias-add','alias-remove','merge','parent','umbrella-add',
       'umbrella-remove','spelling','create','undo','taxonomy-import','relations-import','relation-add',
       'relation-remove','relation-weight','family') then
    raise exception 'genre_vocabulary_write: unknown operation %', p_operation;
  end if;
  if coalesce(btrim(p_reason), '') = '' or coalesce(btrim(p_summary), '') = '' then
    raise exception 'genre_vocabulary_write: a reason and a summary are required';
  end if;

  perform pg_advisory_xact_lock(hashtext('public.genre_vocabulary_write'));

  select array_agg(x->>'key'),
         array_agg(x->>'key') filter (where jsonb_typeof(x->'image') is distinct from 'object'),
         array_agg(x->>'key') filter (where jsonb_typeof(x->'image') = 'object' and (x->'image') ? 'level')
    into v_keys, v_deleted, v_full
    from jsonb_array_elements(p_after) x;
  v_keys := coalesce(v_keys, '{}'); v_deleted := coalesce(v_deleted, '{}'); v_full := coalesce(v_full, '{}');
  if exists (select 1 from unnest(v_keys) k where coalesce(btrim(k), '') = '') then
    raise exception 'genre_vocabulary_write: every entry needs a key';
  end if;
  if (select count(*) from unnest(v_keys)) <> (select count(distinct k) from unnest(v_keys) k) then
    raise exception 'genre_vocabulary_write: a genre key is listed twice';
  end if;

  -- Touched: the listed genres, and any genre that loses an umbrella, a parent or a relation to a deleted one.
  select coalesce(array_agg(distinct k), '{}') into v_touched from (
    select unnest(v_keys) as k
    union select gr.source_key from public.genre_relations gr where gr.target_key = any(v_deleted)
    union select g.key from public.genres g where g.primary_parent_key = any(v_deleted)
  ) t;
  perform 1 from public.genres g where g.key = any(v_touched) order by g.key for update;
  v_before := public.genre_vocabulary_images(v_touched);

  delete from public.genre_aliases where genre_key = any(v_keys);
  delete from public.genre_umbrellas where genre_key = any(v_keys);
  delete from public.genre_relations where source_key = any(v_keys) and type = 'umbrella';
  delete from public.genre_relations where source_key = any(v_full) and type <> 'umbrella';
  delete from public.genres where key = any(v_deleted);

  -- Pass 1: every genre with an image, before any link or parent, so links between listed genres resolve.
  for r in select * from jsonb_array_elements(p_after) loop
    v_image := r->'image';
    continue when jsonb_typeof(v_image) is distinct from 'object';
    v_key := r->>'key';
    if coalesce(btrim(v_image->>'name'), '') = '' then
      raise exception 'genre_vocabulary_write: genre % needs a name', v_key;
    end if;
    if exists (select 1 from public.genre_aliases ga where ga.alias_key = v_key) then
      raise exception 'genre_vocabulary_write: % is already another genre''s alias', v_key;
    end if;
    if v_image ? 'level' then
      insert into public.genres (key, name, parent, level, specificity_tier)
      values (v_key, btrim(v_image->>'name'), nullif(btrim(v_image->>'parent'), ''),
              v_image->>'level', nullif(btrim(v_image->>'tier'), ''))
      on conflict (key) do update
        set name = excluded.name, parent = excluded.parent, level = excluded.level,
            specificity_tier = excluded.specificity_tier, primary_parent_key = null, updated_at = now();
    else
      insert into public.genres (key, name, parent)
      values (v_key, btrim(v_image->>'name'), nullif(btrim(v_image->>'parent'), ''))
      on conflict (key) do update
        set name = excluded.name, parent = excluded.parent, updated_at = now();
    end if;
  end loop;

  -- Pass 2: primary parents, aliases, umbrellas and relations.
  for r in select * from jsonb_array_elements(p_after) loop
    v_image := r->'image';
    continue when jsonb_typeof(v_image) is distinct from 'object';
    v_key := r->>'key';

    if v_image ? 'level' then
      v_parent := nullif(btrim(v_image->>'primaryParent'), '');
      if v_parent is not null then
        if not exists (select 1 from public.genres g where g.key = v_parent) then
          raise exception 'genre_vocabulary_write: parent % of % does not exist', v_parent, v_key;
        end if;
        update public.genres set primary_parent_key = v_parent where key = v_key;
      end if;
    end if;

    for a in select * from jsonb_array_elements(coalesce(v_image->'aliases', '[]'::jsonb)) loop
      v_alias_key := coalesce(a->>'alias_key', a->>'key');
      v_alias := btrim(a->>'alias');
      if coalesce(btrim(v_alias_key), '') = '' or coalesce(v_alias, '') = '' then
        raise exception 'genre_vocabulary_write: an alias of % needs a key and a spelling', v_key;
      end if;
      if exists (select 1 from public.genres g where g.key = v_alias_key) then
        raise exception 'genre_vocabulary_write: alias key % is already a genre key', v_alias_key;
      end if;
      if exists (select 1 from public.genre_aliases ga where ga.alias_key = v_alias_key) then
        raise exception 'genre_vocabulary_write: alias key % is already an alias of another genre', v_alias_key;
      end if;
      insert into public.genre_aliases (alias_key, alias, genre_key) values (v_alias_key, v_alias, v_key);
    end loop;

    for u in select * from jsonb_array_elements(coalesce(v_image->'umbrellas', '[]'::jsonb)) loop
      v_umbrella := u #>> '{}';
      if v_umbrella = v_key then
        raise exception 'genre_vocabulary_write: % cannot sit under itself', v_key;
      end if;
      if not exists (select 1 from public.genres g where g.key = v_umbrella) then
        raise exception 'genre_vocabulary_write: umbrella % is not a genre', v_umbrella;
      end if;
      insert into public.genre_relations (source_key, target_key, type, weight, origin)
      values (v_key, v_umbrella, 'umbrella', 1, 'curated')
      on conflict (source_key, target_key, type) do nothing;
      insert into public.genre_umbrellas (genre_key, umbrella_key) values (v_key, v_umbrella)
      on conflict do nothing;
    end loop;

    continue when not (v_image ? 'level');
    for rel in select * from jsonb_array_elements(coalesce(v_image->'relations', '[]'::jsonb)) loop
      v_target := btrim(rel->>'target');
      if not exists (select 1 from public.genres g where g.key = v_target) then
        raise exception 'genre_vocabulary_write: relation target % of % does not exist', v_target, v_key;
      end if;
      insert into public.genre_relations (source_key, target_key, type, weight, origin)
      values (v_key, v_target, rel->>'type', (rel->>'weight')::numeric, rel->>'origin');
    end loop;
  end loop;

  -- Level rules, for every parent link that touches a listed genre (as child or as parent).
  if exists (
    select 1 from public.genres c join public.genres p on p.key = c.primary_parent_key
     where (c.key = any(v_keys) or p.key = any(v_keys))
       and not ((c.level = 'genre' and p.level = 'family') or (c.level = 'family' and p.level = 'macro'))
  ) then
    raise exception 'genre_vocabulary_write: a genre sits under a family and a family under a macro; a macro has no parent';
  end if;

  -- Relation rules, for every non-umbrella relation that touches a listed genre.
  if exists (
    select 1 from public.genre_relations gr
      join public.genres s on s.key = gr.source_key
      join public.genres t on t.key = gr.target_key
     where gr.type <> 'umbrella'
       and (gr.source_key = any(v_keys) or gr.target_key = any(v_keys))
       and not (
         (gr.type = 'secondary_parent' and s.level = 'genre' and t.level = 'family') or
         (gr.type in ('adjacent','derived_from') and s.level = 'genre' and t.level = 'genre'))
  ) then
    raise exception 'genre_vocabulary_write: secondary_parent runs genre to family; adjacent and derived_from run genre to genre';
  end if;
  if exists (
    select 1 from public.genre_relations x join public.genre_relations y
      on y.source_key = x.target_key and y.target_key = x.source_key and y.type = 'adjacent'
     where x.type = 'adjacent' and (x.source_key = any(v_keys) or x.target_key = any(v_keys))
  ) then
    raise exception 'genre_vocabulary_write: an adjacent pair is stored once, not in both directions';
  end if;
  for v_key, v_target in
    select gr.source_key, gr.target_key from public.genre_relations gr
     where gr.type = 'derived_from' and gr.source_key = any(v_keys)
  loop
    if exists (
      with recursive up(k) as (
        select v_target
        union
        select gr.target_key from public.genre_relations gr join up on gr.source_key = up.k and gr.type = 'derived_from'
      )
      select 1 from up where up.k = v_key
    ) then
      raise exception 'genre_vocabulary_write: % derived from % makes a loop', v_key, v_target;
    end if;
  end loop;

  -- A system actor never adds, removes or changes a 'curated' non-umbrella relation (the owner's own links).
  if p_actor like 'system:%' and (
    select coalesce(jsonb_agg(c order by c), '[]'::jsonb) from (
      select jsonb_build_object('s', b->>'key', 't', rr->>'target', 'y', rr->>'type', 'w', (rr->>'weight')::numeric) c
        from jsonb_array_elements(v_before) b, jsonb_array_elements(coalesce(b->'relations', '[]'::jsonb)) rr
       where rr->>'origin' = 'curated') x
  ) is distinct from (
    select coalesce(jsonb_agg(c order by c), '[]'::jsonb) from (
      select jsonb_build_object('s', gr.source_key, 't', gr.target_key, 'y', gr.type, 'w', gr.weight) c
        from public.genre_relations gr
       where gr.origin = 'curated' and gr.type <> 'umbrella' and gr.source_key = any(v_touched)) x
  ) then
    raise exception 'genre_vocabulary_write: a system job never changes a curated relation';
  end if;

  -- Umbrella loops (now read from genre_relations where type = 'umbrella').
  for v_key, v_umbrella in
    select gr.source_key, gr.target_key
      from public.genre_relations gr
     where gr.type = 'umbrella' and gr.source_key = any(v_keys)
  loop
    if exists (
      with recursive up(k) as (
        select v_umbrella
        union
        select gr.target_key from public.genre_relations gr join up on gr.source_key = up.k and gr.type = 'umbrella'
      )
      select 1 from up where up.k = v_key
    ) then
      raise exception 'genre_vocabulary_write: putting % under % makes an umbrella loop', v_key, v_umbrella;
    end if;
  end loop;

  v_after := public.genre_vocabulary_images(v_touched);
  insert into public.genre_changes (actor, operation, reason, summary, before, after)
  values (p_actor, p_operation, p_reason, p_summary, v_before, v_after)
  returning * into v_change;
  return v_change;
end $function$;

revoke all on function public.genre_vocabulary_write(jsonb, text, text, text, text) from public, anon, authenticated;
grant execute on function public.genre_vocabulary_write(jsonb, text, text, text, text) to service_role;

-- Pass 2 final wrap-up (post-0098 drops):
-- Drops public.genre_umbrellas (folded into genre_relations type = 'umbrella' in 0098)
-- and public.genres.parent (macro parent now derived dynamically via deriveMacroParent()).
-- Does NOT drop source_documents.body (R2 cron still draining: 226/306 rows remaining as of 2026-12-25).

-- 1. Defensive parity check before dropping public.genre_umbrellas.
do $$
declare
  v_missing bigint;
begin
  if to_regclass('public.genre_umbrellas') is not null then
    insert into public.genre_relations (source_key, target_key, type, weight, origin)
    select gu.genre_key, gu.umbrella_key, 'umbrella', 1, 'curated'
    from public.genre_umbrellas gu
    where gu.genre_key <> gu.umbrella_key
    on conflict (source_key, target_key, type) do nothing;

    select count(*) into v_missing
    from public.genre_umbrellas gu
    where gu.genre_key <> gu.umbrella_key
      and not exists (
        select 1 from public.genre_relations gr
        where gr.source_key = gu.genre_key
          and gr.target_key = gu.umbrella_key
          and gr.type = 'umbrella'
      );
    if v_missing > 0 then
      raise exception '0099: % genre_umbrellas rows missing from genre_relations', v_missing;
    end if;
  end if;
end;
$$;

-- 2. Update genre_vocabulary_images to stop reading g.parent.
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
           || case when g.primary_parent_key is null then '{}'::jsonb else jsonb_build_object('primaryParent', g.primary_parent_key) end
           || case when g.specificity_tier is null then '{}'::jsonb else jsonb_build_object('tier', g.specificity_tier) end
           order by g.key), '[]'::jsonb)
  from public.genres g
  where g.key = any(p_keys);
$function$;

-- 3. Update genre_vocabulary_write to remove genre_umbrellas and genres.parent DML.
-- Keeps 'parent' in p_operation allowlist for historical undo compatibility.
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
      insert into public.genres (key, name, level, specificity_tier)
      values (v_key, btrim(v_image->>'name'), v_image->>'level', nullif(btrim(v_image->>'tier'), ''))
      on conflict (key) do update
        set name = excluded.name, level = excluded.level,
            specificity_tier = excluded.specificity_tier, primary_parent_key = null, updated_at = now();
    else
      insert into public.genres (key, name)
      values (v_key, btrim(v_image->>'name'))
      on conflict (key) do update
        set name = excluded.name, updated_at = now();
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

  -- Umbrella loops (stored in genre_relations where type = 'umbrella').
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

-- 4. Drop superseded umbrella table and legacy genres.parent column.
drop table if exists public.genre_umbrellas;
alter table public.genres drop column if exists parent;

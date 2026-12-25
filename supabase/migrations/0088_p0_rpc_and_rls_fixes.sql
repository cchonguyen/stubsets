-- Pass 1 P0 RPC & security fixes (items #2-#9).
-- Items #1 (reader_settle breaker outcome) and #10 (SECURITY DEFINER EXECUTE revokes)
-- are already mitigated in production and intentionally omitted here.
-- Every function keeps a fixed search_path and preserves its exact EXECUTE grant scope.

-- #2: Avoid 32-bit integer overflow in quota_ledger.used (micro-dollar spend counters).
alter table public.quota_ledger alter column used type bigint;

create or replace function public.reader_preflight(p_args jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_now timestamptz := (p_args->>'now')::timestamptz;
  v_breaker_key text := p_args->>'breaker_key';
  v_cooldown timestamptz := (p_args->>'cooldown_until')::timestamptz;
  v_midnight timestamptz := (p_args->>'next_midnight')::timestamptz;
  v_month_start timestamptz := (p_args->>'next_month')::timestamptz;
  v_worst bigint := (p_args->>'worst_micro')::bigint;
  v_job_key text := 'reader:job:' || (p_args->>'job_key');
  v_exh timestamptz;
  v_used bigint;
  v_job_used bigint;
  v_q jsonb := p_args->'quota';
  v_q_key text;
  v_q_used bigint;
  v_q_exh timestamptz;
  v_u_key text;
  v_u_used bigint;
  v_u_daily int;
  v_reserve int;
  v_owner uuid;
  v_until timestamptz;
begin
  perform pg_advisory_xact_lock(7316004); -- serialises guards and settles so counters cannot be raced

  -- 1 kill switch
  if not coalesce((p_args->>'enabled')::boolean, false) then
    return jsonb_build_object('ok', false, 'kind', 'refuse', 'reason', 'kill_switch', 'retry_at', v_cooldown, 'scope', 'global');
  end if;

  -- 2 breaker open
  select exhausted_until into v_exh from quota_ledger where key = v_breaker_key;
  if v_exh is not null and v_exh > v_now then
    return jsonb_build_object('ok', false, 'kind', 'refuse', 'reason', 'breaker_open', 'retry_at', v_exh, 'scope', 'global');
  end if;

  -- 3 unpinned model (only when the provider was chosen explicitly)
  if coalesce((p_args->>'provider_explicit')::boolean, false) and (p_args->>'model') ~* '-latest\y' then
    return jsonb_build_object('ok', false, 'kind', 'refuse', 'reason', 'unpinned_model', 'retry_at', v_cooldown, 'scope', 'global');
  end if;

  -- 5 input size: a result, never a breaker change
  if (p_args->>'input_chars')::bigint > (p_args->>'max_input_chars')::bigint then
    return jsonb_build_object('ok', false, 'kind', 'input_too_large');
  end if;

  -- 6 calls per job: parks only this job
  select used into v_job_used from quota_ledger where key = v_job_key;
  v_job_used := coalesce(v_job_used, 0);
  if v_job_used >= (p_args->>'max_calls_per_job')::int then
    return jsonb_build_object('ok', false, 'kind', 'refuse', 'reason', 'job_cap', 'retry_at', v_midnight, 'scope', 'job');
  end if;

  -- 7 daily spend cap
  select used into v_used from quota_ledger where key = p_args->>'day_key';
  if coalesce(v_used, 0) + v_worst > (p_args->>'max_spend_day_micro')::bigint then
    insert into quota_ledger (key, used, exhausted_until) values (v_breaker_key, 0, v_midnight)
      on conflict (key) do update set exhausted_until = excluded.exhausted_until;
    return jsonb_build_object('ok', false, 'kind', 'refuse', 'reason', 'spend_day', 'retry_at', v_midnight, 'scope', 'global');
  end if;

  -- 8 monthly spend cap
  select used into v_used from quota_ledger where key = p_args->>'month_key';
  if coalesce(v_used, 0) + v_worst > (p_args->>'max_spend_month_micro')::bigint then
    insert into quota_ledger (key, used, exhausted_until) values (v_breaker_key, 0, v_month_start)
      on conflict (key) do update set exhausted_until = excluded.exhausted_until;
    return jsonb_build_object('ok', false, 'kind', 'refuse', 'reason', 'spend_month', 'retry_at', v_month_start, 'scope', 'global');
  end if;

  -- 9 provider calls per day, member caps and per-minute limit (last, so counters advance only for calls that will be made)
  if v_q is not null and jsonb_typeof(v_q) = 'object' then
    v_q_key := v_q->>'key';
    select used, exhausted_until into v_q_used, v_q_exh from quota_ledger where key = v_q_key;
    v_q_used := coalesce(v_q_used, 0);

    v_u_key := v_q->>'user_key';
    if v_u_key is not null then
      select used into v_u_used from quota_ledger where key = v_u_key;
      v_u_used := coalesce(v_u_used, 0);
      v_u_daily := coalesce((v_q->>'user_daily')::int, 0);
      v_reserve := coalesce((v_q->>'owner_reserve')::int, 0);
      if v_u_daily > 0 and v_u_used >= v_u_daily then
        return jsonb_build_object('ok', false, 'kind', 'refuse', 'reason', 'user_daily', 'retry_at', v_midnight, 'scope', 'user');
      end if;
      if v_reserve > 0 then
        select user_id into v_owner from members where role = 'owner';
        if (v_q->>'user_id')::uuid is distinct from v_owner
           and v_q_used >= (v_q->>'daily_limit')::int - v_reserve then
          return jsonb_build_object('ok', false, 'kind', 'refuse', 'reason', 'owner_reserve', 'retry_at', v_midnight, 'scope', 'user');
        end if;
      end if;
    end if;

    -- a global refusal here opens the breaker with the same reason the TypeScript guard used: calls_cap
    if not coalesce((v_q->>'ignore_pause')::boolean, false) and v_q_exh is not null and v_q_exh > v_now then
      v_until := v_q_exh;
    elsif v_q_used >= (v_q->>'daily_limit')::int then
      v_until := v_midnight;
      insert into quota_ledger (key, used, exhausted_until) values (v_q_key, v_q_used, v_until)
        on conflict (key) do update set exhausted_until = excluded.exhausted_until;
    elsif nullif(v_q->>'minute_blocked_until', '') is not null then
      v_until := (v_q->>'minute_blocked_until')::timestamptz;
    end if;
    if v_until is not null then
      insert into quota_ledger (key, used, exhausted_until) values (v_breaker_key, 0, v_until)
        on conflict (key) do update set exhausted_until = excluded.exhausted_until;
      return jsonb_build_object('ok', false, 'kind', 'refuse', 'reason', 'calls_cap', 'retry_at', v_until, 'scope', 'global');
    end if;

    insert into quota_ledger (key, used, exhausted_until) values (v_q_key, v_q_used + 1, null)
      on conflict (key) do update set used = excluded.used, exhausted_until = null;
    if v_u_key is not null then
      insert into quota_ledger (key, used) values (v_u_key, v_u_used + 1)
        on conflict (key) do update set used = excluded.used;
    end if;
  end if;

  -- the job counter advances only for a call that will be made
  insert into quota_ledger (key, used) values (v_job_key, v_job_used + 1)
    on conflict (key) do update set used = excluded.used;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.reader_preflight(jsonb) from public, anon, authenticated;
grant execute on function public.reader_preflight(jsonb) to service_role;

create or replace function public.reader_settle(p_args jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_cost bigint := coalesce((p_args->>'cost_micro')::bigint, 0);
  v_outcome text := p_args->>'outcome';
  v_breaker_key text := p_args->>'breaker_key';
  v_until timestamptz := (p_args->>'breaker_until')::timestamptz;
  v_used bigint;
  r jsonb := p_args->'row';
begin
  perform pg_advisory_xact_lock(7316004);

  if coalesce((p_args->>'record_ledger')::boolean, false) then
    -- owner view: every provider call this UTC month, whatever its outcome
    insert into quota_ledger (key, used) values (p_args->>'calls_month_key', 1)
      on conflict (key) do update set used = quota_ledger.used + 1;
    if v_cost > 0 then
      insert into quota_ledger (key, used) values (p_args->>'day_key', v_cost)
        on conflict (key) do update set used = quota_ledger.used + v_cost;
      insert into quota_ledger (key, used) values (p_args->>'month_key', v_cost)
        on conflict (key) do update set used = quota_ledger.used + v_cost;
    end if;

    -- breaker: success resets the failure count; quota opens it until the provider's retry time;
    -- any other failure counts toward the trip threshold
    if v_outcome = 'success' then
      update quota_ledger set used = 0 where key = v_breaker_key and used <> 0;
    elsif v_outcome = 'quota' then
      insert into quota_ledger (key, used, exhausted_until) values (v_breaker_key, 0, v_until)
        on conflict (key) do update set exhausted_until = excluded.exhausted_until;
    else
      select used into v_used from quota_ledger where key = v_breaker_key;
      v_used := coalesce(v_used, 0) + 1;
      if v_used >= (p_args->>'breaker_failures')::int then
        insert into quota_ledger (key, used, exhausted_until) values (v_breaker_key, v_used, v_until)
          on conflict (key) do update set used = excluded.used, exhausted_until = excluded.exhausted_until;
      else
        insert into quota_ledger (key, used) values (v_breaker_key, v_used)
          on conflict (key) do update set used = excluded.used;
      end if;
    end if;
  end if;

  if r is not null and r ? 'id' then
    insert into ai_calls (
      id, created_at, feature, job_id, event_id, user_id, provider, model, source_document_id,
      input_chars, input_tokens, output_tokens, est_cost_usd, duration_ms, outcome, error_code,
      guard_reason, names_returned, names_verbatim, names_rejected
    ) values (
      (r->>'id')::uuid, (r->>'created_at')::timestamptz, r->>'feature',
      (r->>'job_id')::uuid, (r->>'event_id')::uuid, (r->>'user_id')::uuid,
      r->>'provider', r->>'model', (r->>'source_document_id')::uuid,
      (r->>'input_chars')::int, (r->>'input_tokens')::int, (r->>'output_tokens')::int,
      (r->>'est_cost_usd')::numeric, (r->>'duration_ms')::int, r->>'outcome', r->>'error_code',
      r->>'guard_reason', (r->>'names_returned')::int, (r->>'names_verbatim')::int, (r->>'names_rejected')::int
    ) on conflict (id) do nothing;
  end if;
end;
$function$;

revoke all on function public.reader_settle(jsonb) from public, anon, authenticated;
grant execute on function public.reader_settle(jsonb) to service_role;

-- #3: Preserve canonical_artists.alter_ego_of and performances.verification in atomic artist writes/fingerprints.
create or replace function public.canonical_json_artist(a public.canonical_artists)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $function$
  select jsonb_build_object(
    'key', a.key,
    'name', a.name,
    'mbid', a.mbid,
    'resolved_at', a.resolved_at,
    'alter_ego_of', a.alter_ego_of
  );
$function$;

create or replace function public.canonical_json_perf(p public.performances)
returns jsonb
language sql
stable
set search_path = public, pg_temp
as $function$
  select jsonb_build_object(
    'id', p.id, 'edition_id', p.edition_id, 'artist_key', p.artist_key, 'name', p.name,
    'days', p.days, 'stages', p.stages, 'status', p.status, 'billing', p.billing,
    'confidence', p.confidence, 'sources', p.sources, 'slot_id', p.slot_id,
    'alias', p.alias, 'b2b', p.b2b, 'set', p."set",
    'guests', coalesce(p.guests, '[]'::jsonb),
    'verification', coalesce(p.verification, 'verified')
  );
$function$;

create or replace function public.canonical_artist_write(p_entry jsonb, p_from text, p_to text, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  c jsonb := p_entry -> 'canonical';
  v_touched uuid[] := array(select elem::uuid from jsonb_array_elements_text(coalesce(c -> 'ownerTouched', '[]')) elem);
  v_owned int;
  v_events int;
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

  if p_user_id is null then
    update entities t
       set kind = r.kind, name = r.name, name_normalized = r.name_normalized,
           attrs = r.attrs, merged_into_id = r.merged_into_id, updated_at = now()
      from jsonb_populate_recordset(null::entities, coalesce(c #> array['owner', p_to], '[]')) r
     where t.id = r.id;
  else
    update user_entities t
       set kind = r.kind, name = r.name, name_normalized = r.name_normalized,
           attrs = r.attrs, merged_into_id = r.merged_into_id, updated_at = now()
      from jsonb_populate_recordset(null::user_entities, coalesce(c #> array['owner', p_to], '[]')) r
     where t.user_id = p_user_id and t.id = r.id;
  end if;
  get diagnostics v_owned = row_count;
  if v_owned <> jsonb_array_length(coalesce(c #> array['owner', p_to], '[]')) then
    raise exception 'Preview is out of date; review it again' using errcode = 'P0409';
  end if;

  if p_user_id is null then
    delete from entity_aliases where entity_id = any(v_touched);
    insert into entity_aliases (entity_id, kind, alias_normalized)
    select (x ->> 'entity_id')::uuid, x ->> 'kind', x ->> 'alias'
      from jsonb_array_elements(coalesce(c #> array['ownerAliases', p_to], '[]')) x;

    delete from entity_links where from_id = any(v_touched) or to_id = any(v_touched);
    insert into entity_links (from_id, to_id, role, created_at)
    select (x ->> 'from_id')::uuid, (x ->> 'to_id')::uuid, x ->> 'role',
           coalesce((x ->> 'created_at')::timestamptz, now())
      from jsonb_array_elements(coalesce(c #> array['ownerLinks', p_to], '[]')) x;
  else
    delete from user_entity_aliases where user_id = p_user_id and entity_id = any(v_touched);
    insert into user_entity_aliases (user_id, entity_id, kind, companion_token)
    select p_user_id, (x ->> 'entity_id')::uuid, x ->> 'kind', x ->> 'alias'
      from jsonb_array_elements(coalesce(c #> array['ownerAliases', p_to], '[]')) x;

    delete from user_entity_links where user_id = p_user_id and (from_id = any(v_touched) or to_id = any(v_touched));
    insert into user_entity_links (user_id, from_id, to_id, role, created_at)
    select p_user_id, (x ->> 'from_id')::uuid, (x ->> 'to_id')::uuid, x ->> 'role',
           coalesce((x ->> 'created_at')::timestamptz, now())
      from jsonb_array_elements(coalesce(c #> array['ownerLinks', p_to], '[]')) x;
  end if;

  update logged_events e
     set seen = x -> 'seen', updated_at = now()
    from jsonb_array_elements(coalesce(c #> array['events', p_to], '[]')) x
   where e.id = (x ->> 'id') and (p_user_id is null or e.user_id = p_user_id);
  get diagnostics v_events = row_count;
  if v_events <> jsonb_array_length(coalesce(c #> array['events', p_to], '[]')) then
    raise exception 'Preview is out of date; review it again' using errcode = 'P0409';
  end if;
end;
$function$;

revoke all on function public.canonical_artist_write(jsonb, text, text, uuid) from public, anon, authenticated, service_role;

-- #4: merge_editions() re-points edition_inferences (resolving active unique-index collisions)
--     and ingest_traces, and defensively deduplicates edition_external_ids before update.
create or replace function public.merge_editions(keep_id text, drop_id text, p_actor text default 'system'::text, p_reason text default null::text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_keep public.event_editions%rowtype;
  v_drop public.event_editions%rowtype;
  n_events int;
  n_attendance int;
  n_perf_moved int;
  n_perf_dup int;
  n_ext int;
  n_jobs int;
  n_review int;
  n_tour_moved int;
  n_tour_dup int;
  n_inf_replaced int;
  n_inf_moved int;
  n_traces int;
  v_summary jsonb;
begin
  if keep_id is null or drop_id is null or keep_id = '' or drop_id = '' then
    raise exception 'merge_editions: both ids are required';
  end if;
  if keep_id = drop_id then
    raise exception 'merge_editions: keep_id and drop_id are the same edition';
  end if;

  perform 1 from public.event_editions where id in (keep_id, drop_id) order by id for update;
  select * into v_keep from public.event_editions where id = keep_id;
  if not found then
    raise exception 'merge_editions: edition % not found', keep_id;
  end if;
  select * into v_drop from public.event_editions where id = drop_id;
  if not found then
    raise exception 'merge_editions: edition % not found', drop_id;
  end if;

  update public.logged_events set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_events = row_count;

  update public.attendance set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_attendance = row_count;

  delete from public.performances d
  where d.edition_id = drop_id
    and exists (
      select 1 from public.performances k
      where k.edition_id = keep_id
        and (
          (k.artist_key = d.artist_key and coalesce(k.slot_id, '') = coalesce(d.slot_id, ''))
          or (
            (d.b2b is null or coalesce(array_length(d.b2b, 1), 0) = 0)
            and (k.b2b is null or coalesce(array_length(k.b2b, 1), 0) = 0)
            and lower(trim(k.artist_key)) = lower(trim(d.artist_key))
          )
        )
    );
  get diagnostics n_perf_dup = row_count;
  update public.performances set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_perf_moved = row_count;

  delete from public.edition_external_ids d
  where d.edition_id = drop_id
    and exists (
      select 1 from public.edition_external_ids k
      where k.edition_id = keep_id and k.source = d.source and k.external_id = d.external_id
    );
  update public.edition_external_ids set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_ext = row_count;

  update public.lookup_jobs set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_jobs = row_count;

  update public.review_queue set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_review = row_count;

  -- Mark colliding active inferences on the dropped edition replaced before re-pointing to keep_id.
  update public.edition_inferences d
  set status = 'replaced',
      resolved_at = now(),
      resolved_by = coalesce(nullif(p_actor, ''), 'system'),
      resolved_reason = 'Superseded by edition merge'
  where d.edition_id = drop_id
    and d.status = 'active'
    and exists (
      select 1 from public.edition_inferences k
      where k.edition_id = keep_id
        and k.status = 'active'
        and k.field = d.field
        and coalesce(k.subject, '') = coalesce(d.subject, '')
    );
  get diagnostics n_inf_replaced = row_count;

  update public.edition_inferences set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_inf_moved = row_count;

  update public.ingest_traces set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_traces = row_count;

  delete from public.tour_edition_links d
  where d.edition_id = drop_id
    and exists (
      select 1 from public.tour_edition_links k
      where k.edition_id = keep_id and k.series_slug = d.series_slug
    );
  get diagnostics n_tour_dup = row_count;
  update public.tour_edition_links set edition_id = keep_id where edition_id = drop_id;
  get diagnostics n_tour_moved = row_count;

  v_summary := jsonb_build_object(
    'keep_id', keep_id, 'drop_id', drop_id,
    'events_moved', n_events, 'attendance_moved', n_attendance,
    'performances_moved', n_perf_moved, 'performances_duplicate_dropped', n_perf_dup,
    'external_ids_moved', n_ext, 'lookup_jobs_moved', n_jobs, 'review_rows_moved', n_review,
    'inferences_moved', n_inf_moved, 'inferences_replaced', n_inf_replaced,
    'traces_moved', n_traces,
    'tour_links_moved', n_tour_moved, 'tour_links_duplicate_dropped', n_tour_dup);

  insert into public.edition_changes (edition_id, actor, reason, before, after)
  values (keep_id, coalesce(nullif(p_actor, ''), 'system'), p_reason,
          jsonb_build_object('merged_edition', to_jsonb(v_drop)),
          jsonb_build_object('merged_into', keep_id) || v_summary);

  delete from public.event_editions where id = drop_id;

  return v_summary;
end;
$function$;

revoke all on function public.merge_editions(text, text, text, text) from public, anon, authenticated;
grant execute on function public.merge_editions(text, text, text, text) to service_role;

-- #5: merge_canonical_series() updates all 5 FK tables and merges newer taxonomy columns.
create or replace function public.merge_canonical_series(p_keep_slug text, p_drop_slug text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_keep public.event_series%rowtype;
  v_drop public.event_series%rowtype;
  v_merged_kind text;
  v_merged_aliases text[];
  v_merged_brand text;
  v_merged_brand_id uuid;
  v_merged_qualifier text;
  v_merged_coverage_status text;
  v_merged_artist_keys text[];
  v_merged_city text;
  v_merged_region text;
  v_merged_country text;
  v_merged_lineup_url text;
  v_merged_priority text[];
  v_merged_cf jsonb;
  n_editions int;
begin
  if p_keep_slug is null or p_drop_slug is null or btrim(p_keep_slug) = '' or btrim(p_drop_slug) = '' then
    raise exception 'merge_canonical_series: both slugs are required';
  end if;
  if p_keep_slug = p_drop_slug then
    raise exception 'merge_canonical_series: keep and drop slugs are the same';
  end if;

  perform 1 from public.event_series where slug in (p_keep_slug, p_drop_slug) order by slug for update;

  select * into v_keep from public.event_series where slug = p_keep_slug;
  if not found then
    raise exception 'merge_canonical_series: series % not found', p_keep_slug;
  end if;

  select * into v_drop from public.event_series where slug = p_drop_slug;
  if not found then
    raise exception 'merge_canonical_series: series % not found', p_drop_slug;
  end if;

  select coalesce(array_agg(x order by ord), '{}'::text[])
  into v_merged_aliases
  from (
    select distinct on (lower(btrim(val))) btrim(val) as x, ord
    from unnest(
      coalesce(v_keep.aliases, '{}'::text[])
      || coalesce(v_drop.aliases, '{}'::text[])
      || case
           when lower(btrim(v_drop.name)) <> lower(btrim(v_keep.name)) then array[v_drop.name]
           else '{}'::text[]
         end
    ) with ordinality as t(val, ord)
    where btrim(val) <> ''
    order by lower(btrim(val)), ord
  ) sub;

  select coalesce(array_agg(x order by ord), '{}'::text[])
  into v_merged_artist_keys
  from (
    select distinct on (val) val as x, ord
    from unnest(coalesce(v_keep.artist_keys, '{}'::text[]) || coalesce(v_drop.artist_keys, '{}'::text[]))
      with ordinality as t(val, ord)
    where val is not null and btrim(val) <> ''
    order by val, ord
  ) sub;

  v_merged_kind := coalesce(v_keep.kind, v_drop.kind);
  v_merged_brand_id := coalesce(v_keep.brand_id, v_drop.brand_id);
  v_merged_brand := coalesce(nullif(btrim(v_keep.brand), ''), nullif(btrim(v_drop.brand), ''));
  v_merged_qualifier := coalesce(nullif(btrim(v_keep.qualifier), ''), nullif(btrim(v_drop.qualifier), ''));
  v_merged_coverage_status := case
    when v_keep.coverage_status = 'verified_complete' or v_drop.coverage_status = 'verified_complete' then 'verified_complete'
    when v_keep.coverage_status = 'partial' or v_drop.coverage_status = 'partial' then 'partial'
    else coalesce(v_keep.coverage_status, v_drop.coverage_status, 'draft')
  end;

  if v_merged_kind = 'tour' then
    v_merged_city := null;
    v_merged_region := null;
    v_merged_country := null;
  else
    v_merged_city := coalesce(nullif(btrim(v_keep.city), ''), nullif(btrim(v_drop.city), ''));
    v_merged_region := coalesce(nullif(btrim(v_keep.region), ''), nullif(btrim(v_drop.region), ''));
    v_merged_country := coalesce(nullif(btrim(v_keep.country), ''), nullif(btrim(v_drop.country), ''));
  end if;
  v_merged_lineup_url := coalesce(nullif(btrim(v_keep.lineup_url), ''), nullif(btrim(v_drop.lineup_url), ''));
  v_merged_priority := case
    when v_keep.source_priority is not null and coalesce(array_length(v_keep.source_priority, 1), 0) > 0
      then v_keep.source_priority
    else v_drop.source_priority
  end;
  v_merged_cf := coalesce(v_drop.clashfinder_slugs, '{}'::jsonb) || coalesce(v_keep.clashfinder_slugs, '{}'::jsonb);

  update public.event_series
  set
    kind = v_merged_kind,
    brand = v_merged_brand,
    brand_id = v_merged_brand_id,
    qualifier = v_merged_qualifier,
    coverage_status = v_merged_coverage_status,
    artist_keys = v_merged_artist_keys,
    city = v_merged_city,
    region = v_merged_region,
    country = v_merged_country,
    aliases = v_merged_aliases,
    lineup_url = v_merged_lineup_url,
    source_priority = v_merged_priority,
    clashfinder_slugs = v_merged_cf
  where slug = p_keep_slug;

  update public.event_editions set series_slug = p_keep_slug where series_slug = p_drop_slug;
  get diagnostics n_editions = row_count;

  update public.logged_events set series_slug = p_keep_slug where series_slug = p_drop_slug;
  update public.tour_import_batches set series_slug = p_keep_slug where series_slug = p_drop_slug;

  delete from public.tour_edition_links o
  where o.series_slug = p_drop_slug
    and (
      (o.edition_id is not null and exists (
        select 1 from public.tour_edition_links k
        where k.series_slug = p_keep_slug and k.edition_id = o.edition_id
      ))
      or
      (o.placeholder_key is not null and exists (
        select 1 from public.tour_edition_links k
        where k.series_slug = p_keep_slug and k.placeholder_key = o.placeholder_key
      ))
    );
  update public.tour_edition_links set series_slug = p_keep_slug where series_slug = p_drop_slug;

  insert into public.series_artists (series_slug, artist_key, role, leg_name)
  select p_keep_slug, artist_key, role, leg_name from public.series_artists where series_slug = p_drop_slug
  on conflict do nothing;
  delete from public.series_artists where series_slug = p_drop_slug;

  delete from public.event_series where slug = p_drop_slug;

  return jsonb_build_object(
    'keep_slug', p_keep_slug,
    'drop_slug', p_drop_slug,
    'editions_moved', n_editions,
    'aliases_count', coalesce(array_length(v_merged_aliases, 1), 0)
  );
end;
$function$;

revoke all on function public.merge_canonical_series(text, text) from public, anon, authenticated;
grant execute on function public.merge_canonical_series(text, text) to service_role;

-- #6: Remove stale 'confirmed' enum literal from canonical_artist_edition_counts().
create or replace function public.canonical_artist_edition_counts()
returns table(artist_key text, edition_count integer)
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  select p.artist_key, count(*)::int as edition_count
  from public.performances p
  inner join public.event_editions e on e.id = p.edition_id
  where e.status = 'verified'
  group by p.artist_key;
$function$;

revoke all on function public.canonical_artist_edition_counts() from public, anon, authenticated;
grant execute on function public.canonical_artist_edition_counts() to service_role;

-- #7: Fix tour_suggest() to filter using the venue_aliases similarity term and exclude cancelled editions.
create or replace function public.tour_suggest(
  p_artist_keys text[],
  p_place text,
  p_from date,
  p_to date,
  p_exclude text[],
  p_limit integer
)
returns table(
  edition_id text,
  series_slug text,
  name text,
  start_date date,
  end_date date,
  venue_id text,
  venue text,
  city text,
  region text,
  country text,
  subject_key text,
  place_score real
)
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $function$
  with scored as (
    select
      e.id as edition_id,
      e.series_slug,
      e.name,
      e.start_date,
      e.end_date,
      e.venue_id,
      coalesce(v.name, e.venue) as venue,
      coalesce(v.city, e.city) as city,
      coalesce(v.region, e.region) as region,
      coalesce(v.country, e.country) as country,
      e.subject_key,
      greatest(
        extensions.word_similarity(lower(coalesce(p_place, '')), lower(coalesce(v.name, e.venue, ''))),
        extensions.word_similarity(lower(coalesce(p_place, '')), lower(coalesce(e.city, ''))),
        extensions.word_similarity(lower(coalesce(p_place, '')), lower(e.name)),
        coalesce((
          select max(extensions.word_similarity(lower(coalesce(p_place, '')), a.alias_normalized))
          from public.venue_aliases a
          where a.venue_id = e.venue_id
        ), 0)
      )::real as place_score
    from public.event_editions e
    left join public.canonical_venues v on v.id = e.venue_id
    where e.status <> 'draft'
      and not e.cancelled
      and (
        e.subject_key = any (coalesce(p_artist_keys, '{}'::text[]))
        or exists (
          select 1 from public.performances p
          where p.edition_id = e.id and p.artist_key = any (coalesce(p_artist_keys, '{}'::text[]))
        )
      )
      and (
        (e.start_date between p_from and p_to)
        or (e.end_date is not null and e.start_date <= p_to and e.end_date >= p_from)
      )
      and not (e.id = any (coalesce(p_exclude, '{}'::text[])))
  )
  select
    edition_id, series_slug, name, start_date, end_date,
    venue_id, venue, city, region, country, subject_key, place_score
  from scored
  where place_score >= 0.6
  order by place_score desc, start_date asc, edition_id asc
  limit greatest(coalesce(p_limit, 20), 1);
$function$;

revoke all on function public.tour_suggest(text[], text, date, date, text[], integer) from public, anon, authenticated;
grant execute on function public.tour_suggest(text[], text, date, date, text[], integer) to service_role;

-- #8: Align canonical_community_counts() with stored artist key / diacritic folding.
create or replace function public.canonical_community_counts()
returns table(name_key text, member_count integer)
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $function$
  select pairs.name_key, count(distinct pairs.user_id)::int
  from (
    select e.user_id,
           coalesce(
             nullif(public.artist_key_fold(s->>'key'), ''),
             public.artist_key_fold(
               regexp_replace(replace(extensions.unaccent(s->>'name'), '&', ' and '), '[^a-zA-Z0-9]+', ' ', 'g')
             )
           ) as name_key
    from (
      select user_id, seen
      from public.logged_events
      where deleted_at is null and jsonb_typeof(seen) = 'array'
    ) e
    cross join lateral jsonb_array_elements(e.seen) s
    where s->>'name' is not null
      and btrim(s->>'name') <> ''
      and s->>'name' not like 'v1:%'
  ) pairs
  where pairs.name_key <> ''
  group by pairs.name_key;
$function$;

revoke all on function public.canonical_community_counts() from public, anon, authenticated;
grant execute on function public.canonical_community_counts() to service_role;

-- #9: Revoke direct client grants on the 11 zero-policy tables (service_role only).
revoke all on table
  public.access_requests,
  public.app_settings,
  public.artist_genres,
  public.brand_history,
  public.brands,
  public.entities,
  public.entity_aliases,
  public.entity_history,
  public.entity_links,
  public.members,
  public.source_response_cache
from public, anon, authenticated;

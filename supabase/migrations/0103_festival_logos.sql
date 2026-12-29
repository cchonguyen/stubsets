-- 0103: festival logos on brands and event_series (docs/specs/festival-logos.md).
-- Additive and idempotent. No personal fields.
-- Brand-first inheritance with optional Series override: effectiveLogo = series.logo ?? brand.logo.

alter table public.brands add column if not exists logo_key text;
alter table public.brands add column if not exists logo_width integer;
alter table public.brands add column if not exists logo_height integer;
alter table public.brands add column if not exists logo_treatment text;
alter table public.brands drop constraint if exists brands_logo_treatment_check;
alter table public.brands add constraint brands_logo_treatment_check
  check (logo_treatment is null or logo_treatment in ('full_color', 'mono_dark', 'mono_light'));

alter table public.event_series add column if not exists logo_key text;
alter table public.event_series add column if not exists logo_width integer;
alter table public.event_series add column if not exists logo_height integer;
alter table public.event_series add column if not exists logo_treatment text;
alter table public.event_series drop constraint if exists event_series_logo_treatment_check;
alter table public.event_series add constraint event_series_logo_treatment_check
  check (logo_treatment is null or logo_treatment in ('full_color', 'mono_dark', 'mono_light'));

-- Project series & brand logo fields inside get_member_events_bundle (zero extra subrequests).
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
        e.artist_keys,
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
          'logo_key', s.logo_key,
          'logo_width', s.logo_width,
          'logo_height', s.logo_height,
          'logo_treatment', s.logo_treatment,
          'brands', case when b.id is null then null else jsonb_build_object(
            'name', b.name,
            'artist_keys', b.artist_keys,
            'logo_key', b.logo_key,
            'logo_width', b.logo_width,
            'logo_height', b.logo_height,
            'logo_treatment', b.logo_treatment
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

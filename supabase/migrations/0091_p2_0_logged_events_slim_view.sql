-- =============================================================================
-- Migration 0091: Pass 2 P2.0 — SECURITY INVOKER slim view logged_events_slim.
-- Omits heavy sources (170 KB), captured (84 KB), and input (9.5 KB) blobs and
-- trims details (~214 KB) on non-choose/candidates rows while precomputing
-- from_email and date_confirmed booleans for GET /api/events (~478 KB cut/load).
--
-- Safe to run once on live data. Applied by Supabase GitHub integration on merge.
-- =============================================================================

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
  seen,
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

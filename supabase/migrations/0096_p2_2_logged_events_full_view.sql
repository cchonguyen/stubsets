-- =============================================================================
-- Migration 0096: Pass 2 P2.2 Step B1 — SECURITY INVOKER view logged_events_full.
--
-- Projects every column of public.logged_events (active and soft-deleted) while
-- replacing le.seen with public.logged_event_sets_as_json(le.id), allowing all
-- remaining event readers to cut over before Step B2 drops logged_events.seen.
--
-- Safe to run once on live data. Applied by Supabase GitHub integration on merge.
-- =============================================================================

create or replace view public.logged_events_full
with (security_invoker = true) as
select
  le.id,
  le.user_id,
  le.input,
  le.name,
  le.year,
  le.month,
  le.start_date,
  le.end_date,
  le.venue,
  le.city,
  le.region,
  le.country,
  le.sources,
  le.details,
  le.lineup_job_id,
  le.edition_id,
  public.logged_event_sets_as_json(le.id) as seen,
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
  le.captured,
  le.overrides,
  le.venue_id,
  le.place_id,
  le.series_id,
  le.companion_ids,
  le.created_at,
  le.updated_at,
  le.deleted_at
from public.logged_events le;

revoke all on public.logged_events_full from public, anon;
grant select on public.logged_events_full to authenticated, service_role;

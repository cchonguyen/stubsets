-- Minimal Supabase stub matching .github/workflows/supabase-backup.yml so every
-- migration (extensions, FKs, RLS policies, trigram/unaccent indexes, RPCs) replays cleanly.
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;
set search_path to public, extensions;

create schema if not exists auth;
create table if not exists auth.users (id uuid primary key default gen_random_uuid(), email text);
create or replace function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable
  as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;

do $$ begin
  begin create role authenticated nologin; exception when duplicate_object then null; end;
  begin create role anon nologin; exception when duplicate_object then null; end;
  begin create role service_role nologin bypassrls; exception when duplicate_object then null; end;
end $$;
alter role service_role bypassrls;

grant usage on schema public to authenticated, anon, service_role;
grant usage on schema extensions to authenticated, anon, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
grant all on all tables in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;

-- =============================================================================
-- Migration 0095: Pass 2 P2.4 — Orphan cleanup, edition_change_id uuid, and
-- safe missing foreign keys.
--
-- Notes:
--   * Seen-only artists (dylan matthew, fiora, jonathan mendelsohn, kerli) with
--     owner-curated artist_genres/orbit rows are preserved by stubbing them into
--     canonical_artists; folded key 'røz' is re-keyed to canonical 'roz' (RØZ).
--   * artist_genres.artist_key and artist_orbit_members.artist_key intentionally
--     remain soft references (no hard FK) because owner genres/orbits may be
--     written for seen-only acts from seen_act_names() before a canonical row exists.
--   * activity_log.event_id intentionally remains a soft reference (no FK) so
--     permanently erased events retain grouped history in LogView.tsx.
--   * 0093b (full text -> uuid PK rewrite) is intentionally dropped per spec.
--
-- Safe to run once on live data. Applied by Supabase GitHub integration on merge.
-- =============================================================================

-- 1. Preserve curated data for seen-only artists by stubbing canonical_artists.
insert into public.canonical_artists (key, name)
select s.artist_key, min(s.custom_artist_name)
from public.logged_event_sets s
where s.artist_key in (
  select distinct g.artist_key
  from public.artist_genres g
  left join public.canonical_artists a on a.key = g.artist_key
  where a.key is null
  union
  select distinct m.artist_key
  from public.artist_orbit_members m
  left join public.canonical_artists a on a.key = m.artist_key
  where a.key is null
)
group by s.artist_key
on conflict (key) do nothing;

-- 2. Re-key folded orbit member 'røz' -> 'roz' (RØZ) if canonical 'roz' exists.
do $$
begin
  if exists (select 1 from public.canonical_artists where key = 'roz') then
    update public.artist_orbit_members
    set artist_key = 'roz'
    where artist_key = 'røz'
      and not exists (
        select 1 from public.artist_orbit_members m2
        where m2.orbit_id = public.artist_orbit_members.orbit_id
          and m2.artist_key = 'roz'
      );
    delete from public.artist_orbit_members where artist_key = 'røz';
  end if;
end;
$$;

-- 3. Delete genuinely orphaned artist_genres / artist_orbit_members rows
--    (no canonical_artists row and no logged_event_sets appearance).
delete from public.artist_genres g
where not exists (select 1 from public.canonical_artists a where a.key = g.artist_key)
  and not exists (select 1 from public.logged_event_sets s where s.artist_key = g.artist_key);

delete from public.artist_orbit_members m
where not exists (select 1 from public.canonical_artists a where a.key = m.artist_key)
  and not exists (select 1 from public.logged_event_sets s where s.artist_key = m.artist_key);

-- 4. Null out orphaned tour_changes.import_batch_id references (bracket append-only trigger).
alter table public.tour_changes disable trigger tour_changes_append_only;
update public.tour_changes tc
set import_batch_id = null
where tc.import_batch_id is not null
  and not exists (select 1 from public.tour_import_batches b where b.id = tc.import_batch_id);
alter table public.tour_changes enable trigger tour_changes_append_only;

-- 5. Convert festival_import_changes.edition_change_id from text -> uuid with FK.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'festival_import_changes'
      and column_name = 'edition_change_id'
      and data_type = 'text'
  ) then
    alter table public.festival_import_changes
      alter column edition_change_id type uuid
      using nullif(btrim(edition_change_id), '')::uuid;
  end if;
end;
$$;

alter table public.festival_import_changes
  drop constraint if exists festival_import_changes_edition_change_id_fkey;
alter table public.festival_import_changes
  add constraint festival_import_changes_edition_change_id_fkey
  foreign key (edition_change_id) references public.edition_changes(id) on delete restrict;

create index if not exists festival_import_changes_edition_change_id_idx
  on public.festival_import_changes (edition_change_id)
  where edition_change_id is not null;

-- 6. Add safe missing foreign keys.
alter table public.performer_claims
  drop constraint if exists performer_claims_job_id_fkey;
alter table public.performer_claims
  add constraint performer_claims_job_id_fkey
  foreign key (job_id) references public.lookup_jobs(id) on delete cascade;

alter table public.tour_changes
  drop constraint if exists tour_changes_import_batch_id_fkey;
alter table public.tour_changes
  add constraint tour_changes_import_batch_id_fkey
  foreign key (import_batch_id) references public.tour_import_batches(id) on delete restrict;

create index if not exists tour_changes_import_batch_id_idx
  on public.tour_changes (import_batch_id)
  where import_batch_id is not null;

-- 7. Post-migration parity assertions.
do $$
declare
  v_orphan_tours bigint;
  v_orphan_claims bigint;
  v_orphan_fic bigint;
begin
  select count(*) into v_orphan_tours
  from public.tour_changes tc
  where tc.import_batch_id is not null
    and not exists (select 1 from public.tour_import_batches b where b.id = tc.import_batch_id);

  select count(*) into v_orphan_claims
  from public.performer_claims pc
  where not exists (select 1 from public.lookup_jobs j where j.id = pc.job_id);

  select count(*) into v_orphan_fic
  from public.festival_import_changes fic
  where fic.edition_change_id is not null
    and not exists (select 1 from public.edition_changes ec where ec.id = fic.edition_change_id);

  if v_orphan_tours > 0 or v_orphan_claims > 0 or v_orphan_fic > 0 then
    raise exception 'P2.4 abort: orphans remain (tours=%, claims=%, fic=%)', v_orphan_tours, v_orphan_claims, v_orphan_fic;
  end if;
end;
$$;

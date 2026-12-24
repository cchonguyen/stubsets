-- 0087: canonical artist links on brands and event_series (docs/specs/event-taxonomy-and-hierarchy.md, slice 82.1).
-- Additive and idempotent. No personal fields.
-- brands.artist_keys: optional curating/founding canonical artist keys (e.g., Experts Only -> ['john summit'], Niteharts -> ['isoxo', 'knock2']).
-- event_series.artist_keys: optional headlining canonical artist keys for solo or co-headlined tours.

alter table public.brands add column if not exists artist_keys text[] not null default '{}';
alter table public.event_series add column if not exists artist_keys text[] not null default '{}';

create index if not exists idx_brands_artist_keys on public.brands using gin (artist_keys);
create index if not exists idx_event_series_artist_keys on public.event_series using gin (artist_keys);

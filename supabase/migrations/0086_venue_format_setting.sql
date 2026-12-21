-- 0086: shared default Format and Setting on canonical venues (docs/specs/format-and-badges.md, slice 79.2).
-- Additive and idempotent. No personal fields.
-- default_format: optional key from src/shared/formats.ts, inherited at read time by editions with no format.
-- setting: optional Setting ('indoor' | 'outdoor' | 'rooftop' | 'water'), used when the effective Format implies none.

alter table public.canonical_venues add column if not exists default_format text;
alter table public.canonical_venues add column if not exists setting text;

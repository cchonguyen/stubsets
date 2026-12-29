-- Allow 'artists' and 'logo' operations in public.brand_history to match BrandOperation
-- in src/server/brands/plan.ts ('rename', 'merge', 'organization', 'artists', 'logo').
-- Idempotent and safe to run once on live data.

alter table public.brand_history
  drop constraint if exists brand_history_operation_check;

alter table public.brand_history
  add constraint brand_history_operation_check
  check (operation in ('rename', 'merge', 'organization', 'artists', 'logo'));

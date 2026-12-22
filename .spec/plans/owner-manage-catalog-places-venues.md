# Owner Manage: Merge Catalog Places & Venues

## Goals
For the owner, merge canonical places (from `event_editions`) and canonical venues (from `canonical_venues`) into **Manage → Places** and **Manage → Venues**, showing shared edition counts in the list and opening a clean catalog view (`SharedVenueFormat` + `SharedEditions`) for catalog-only rows. Regular members continue to see only their own `user_entities`.

## Slices

### Slice 79.10 — Merge catalog Places & Venues into Manage for the owner
- Target files:
  - `src/server/lineup/store/types.ts`
  - `src/server/lineup/store/supabaseStore.ts`
  - `src/server/lineup/store/fileStore.ts`
  - `src/server/entities/routes.ts`
  - `src/services/lineupApi.ts`
  - `src/components/ManageEntry.tsx`
  - `src/components/ManageView.tsx`
  - `tests/venueFormatStore.test.ts`
- Verification: `npm run typecheck --silent && npm run lint --silent && npm test --silent`

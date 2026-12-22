# Manage Place Autofill & Owner-Only Shared Editions

## Goals
1. Connect `PlacePicker` (`src/components/manage/PlacePicker.tsx`) to the shared `usePlaceAutofill` hook (`/api/places/cities`) used in edition and series editing so both **Manage → Places** and **Venue → Place** offer live city/map suggestions alongside existing Manage places.
2. Surface **Shared editions** from the canonical catalog (`event_editions`) across Manage detail views (`place`, `venue`, `artist`, `series`) for the **owner** only, while keeping regular members strictly scoped to their own events.

## Slices

### Slice 79.9 — Wire `usePlaceAutofill` into `PlacePicker` and add owner-only shared editions across Manage
- Target files:
  - `src/components/manage/PlacePicker.tsx`
  - `src/server/lineup/store/types.ts`
  - `src/server/lineup/store/supabaseStore.ts`
  - `src/server/lineup/store/fileStore.ts`
  - `src/server/entities/routes.ts`
  - `src/services/lineupApi.ts`
  - `src/components/ManageEntry.tsx`
  - `tests/venueFormatStore.test.ts`
- Verification: `npm run typecheck --silent && npm run lint --silent && npm test --silent`

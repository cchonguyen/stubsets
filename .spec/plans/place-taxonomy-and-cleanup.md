# Place Taxonomy Enforcement & Cleanup Tool

## Goals
1. Enforce consistent global place normalization at write time in `src/server/events/regions.ts` (`Intl.DisplayNames` for all ISO-2 country codes, US/CA region code normalization + missing North American country fill, and dropping redundant `region === city`).
2. Add an owner-only **Place cleanup & merge** tool (`src/server/canon/placeCleanup.ts`, `/api/manage/canonical/place-cleanup`, `/api/manage/canonical/place-merge`) so the owner can normalize/fill partial places across `event_editions` in one click and merge duplicate catalog places (all logged via `writeEdition({ headerOnly: true })` and undoable).

## Slices

### Slice 80.1 — Global place normalization (`tidyPlace`) and owner-only Place cleanup & merge tool
- Target files:
  - `src/server/events/regions.ts`
  - `src/server/entities/manage.ts`
  - `src/server/canon/placeCleanup.ts`
  - `src/server/entities/routes.ts`
  - `src/services/lineupApi.ts`
  - `src/components/ManageView.tsx`
  - `src/components/ManageEntry.tsx`
  - `tests/editionPlaceForm.test.ts`
  - `tests/placeCleanup.test.ts`
- Verification: `npm run typecheck --silent && npm run lint --silent && npm test --silent`

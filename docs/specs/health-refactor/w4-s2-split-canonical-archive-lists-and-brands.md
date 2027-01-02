# Spec: Wave 4, Slice 2 — `CanonicalArchive.tsx` Split (Part 1: Brands, Series & List Views)

**Branch:** `refactor/split-canonical-archive-part1`  
**Type:** Pure Structural Refactor (Zero UI/Behavior Change)  
**Depends On:** Wave 4, Slice 1 (`w4-s1-split-lineup-api-client.md`)

---

## Problem Statement

`src/components/CanonicalArchive.tsx` (~4,050 lines) is the largest frontend file in the repository, containing multiple independent Manage > Archive screens (brands, series list & detail, editions list & detail, edition facts editor, lineup editor, weekend editor, and reload controls) in one file. Breaking it into two clean slices keeps each PR tight and easy to review.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/components/CanonicalArchive.tsx` (slimmed by ~1,500–2,000 lines; keeps all current named exports unchanged)
- `src/components/archive/types.ts` (new: shared `ArchiveSection`, `EditionStatus`, `PortraitFilter`, prop contracts, pure helpers)
- `src/components/archive/ArchiveBrands.tsx` (new: brand list, detail, organizer/logo controls inside Archive)
- `src/components/archive/ArchiveSeries.tsx` (new: series list & filtering)
- `src/components/archive/SeriesDetail.tsx` (new: series detail, aliases, Clashfinder slugs, weekends/editions list, merge modal trigger)
- `src/components/archive/ArchiveEditionsList.tsx` (new: paginated editions list, status filters, search toolbar)

---

## Strict Invariants & Boundaries

- **Zero visual or behavioral change:** Identical DOM structure, class names, design-system tokens (`tests/lint/designSystemDrift.test.ts`), copy, keyboard/focus behavior, and API calls.
- **Zero broken exports:** `CanonicalArchive.tsx` continues exporting `CanonicalArchive`, `ArchiveSection`, `EditionStatus`, `PortraitFilter`, and any helper currently imported by `ManageView.tsx` or tests.
- **Preserve `/demo` isolation:** `npm run build` (`check-demo-isolation.mjs`) must pass cleanly.

---

## Implementation Plan

1. Map all top-level components, subcomponents, and helper functions inside `src/components/CanonicalArchive.tsx`.
2. Extract shared types and pure formatting/filter helpers into `src/components/archive/types.ts`.
3. Extract `ArchiveBrands.tsx`, `ArchiveSeries.tsx`, `SeriesDetail.tsx`, and `ArchiveEditionsList.tsx` verbatim (props passed explicitly; no behavioral rewrites).
4. Wire them back into `CanonicalArchive.tsx` and verify `tests/lint/designSystemDrift.test.ts`, `tests/seriesWeekendsUi.test.ts`, `tests/brandsTab.test.ts`, and `npm run build`.

---

## Acceptance Criteria & Verification

- `npm run typecheck --silent && npm run lint --silent` passes.
- `npm test --silent` passes (`FalseAuto === 0`).
- `npm run build` passes (zero Vite bundle errors, `check-demo-isolation.mjs` clean).
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

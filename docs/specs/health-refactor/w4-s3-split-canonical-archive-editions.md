# Spec: Wave 4, Slice 3 — `CanonicalArchive.tsx` Split (Part 2: Edition Detail, Facts & Lineup Editor)

**Branch:** `refactor/split-canonical-archive-part2`  
**Type:** Pure Structural Refactor (Zero UI/Behavior Change)  
**Depends On:** Wave 4, Slice 2 (`w4-s2-split-canonical-archive-lists-and-brands.md`)

---

## Problem Statement

Completes the decomposition of `src/components/CanonicalArchive.tsx` by extracting the edition detail workspace (edition header/verification controls, `EditionFactsForm`, headlining artist chips, lineup/performance editor, and reload-lineup / Clashfinder picker controls) so `CanonicalArchive.tsx` becomes a lean top-level coordinator (< 400 lines).

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/components/CanonicalArchive.tsx` (final coordinator shell, target <= 400 lines)
- `src/components/archive/EditionDetail.tsx` (new: edition detail workspace coordinating header, facts, lineup, reload, merge, and delete)
- `src/components/archive/EditionFactsForm.tsx` (new: date, venue/place, format, weekend, and `artistKeys` headliner chips form)
- `src/components/archive/EditionLineupPanel.tsx` (new: performances table, add/edit/remove act, billing/set/guests controls)
- `src/components/archive/EditionReloadControls.tsx` (new: Reload lineup / Clashfinder `VersionPicker` / custom link form)

---

## Strict Invariants & Boundaries

- **Zero visual or behavioral change:** Preserve exact API payloads (`headerOnly: true`, `before` snapshots where already passed, `pickBusy` / inline error display), design-system tokens, and accessibility attributes.
- **No unconditional `Content-Type` on GET fetch calls** (`tests/egressReduction.test.ts` scans all of `src/components/`).
- **Zero broken exports** from `CanonicalArchive.tsx`.

---

## Implementation Plan

1. Extract `EditionFactsForm.tsx`, `EditionLineupPanel.tsx`, and `EditionReloadControls.tsx` from the remaining code in `CanonicalArchive.tsx`.
2. Extract `EditionDetail.tsx` composing those sub-panels.
3. Reduce `CanonicalArchive.tsx` to section routing + top-level state coordination.

---

## Acceptance Criteria & Verification

- `src/components/CanonicalArchive.tsx` is <= 400 lines.
- `npm run typecheck --silent && npm run lint --silent` passes (including `designSystemDrift.test.ts`).
- `npm test --silent` passes (`FalseAuto === 0`).
- `npm run build` passes cleanly.
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

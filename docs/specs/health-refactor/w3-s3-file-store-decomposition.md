# Spec: Wave 3, Slice 3 — `fileStore.ts` Modular Decomposition

**Branch:** `refactor/file-store-split`  
**Type:** Pure Structural Refactor (Zero Behavior Change)  
**Depends On:** Wave 3, Slice 2 (`w3-s2-supabase-store-events-genres-ops.md`)

---

## Problem Statement

`src/server/lineup/store/fileStore.ts` is **3,775+ lines**—the third-largest source file in the repo—backing local development and the majority of in-memory/file unit tests. Mirroring the domain module layout established for `supabaseStore.ts` keeps both `LineupStore` implementations easy to navigate and maintain side-by-side.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/server/lineup/store/fileStore.ts` (slimmed composition shell, target <= 400 lines)
- `src/server/lineup/store/file/shared.ts` (new: `FileStoreState`, JSON persistence/atomic write helpers, `forUser()` scoping helpers)
- `src/server/lineup/store/file/catalog.ts` (new: artists, portraits, venues, series, editions, performances, inferences)
- `src/server/lineup/store/file/events.ts` (new: logged events, activity log, email imports, share links, settings)
- `src/server/lineup/store/file/genres.ts` (new: artist genres, vocabulary, orbits, changes)
- `src/server/lineup/store/file/entities.ts` (new: organizations, user entities, canonical history, atomic changes)
- `src/server/lineup/store/file/jobsAndOps.ts` (new: lookup jobs, claims, source documents, cache, quota, review queue, tours, traces)

---

## Strict Invariants & Boundaries

- **Zero behavioral change:** Disk serialization format (`data/` JSON structure), in-memory state mutations, `forUser()` isolation, and error semantics must remain 100% identical.
- **No circular imports:** `file/*.ts` imports only `./shared` and domain types, never `../fileStore`.
- **Zero caller edits:** `FileLineupStore` export name and constructor signature stay identical.
- Zero migrations; zero live API calls.

---

## Implementation Plan

1. Extract the persisted state schema, `read`/`write` disk sync helpers, and user-scope filter helpers into `src/server/lineup/store/file/shared.ts`.
2. Move domain method implementations into the 5 domain files under `src/server/lineup/store/file/`.
3. Delegate from `FileLineupStore` in `fileStore.ts` and verify all 3,148+ tests pass without modifying any test assertions.

---

## Acceptance Criteria & Verification

- `src/server/lineup/store/fileStore.ts` is <= 450 lines.
- `npm run typecheck --silent && npm run lint --silent` passes.
- `npm test --silent` passes (`FalseAuto === 0`) with equal or faster runtime.
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

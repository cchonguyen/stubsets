# Spec: Wave 3, Slice 4 — Split `entities/routes.ts` & `events/routes.ts` into Express Sub-Routers

**Branch:** `refactor/split-entities-events-routers`  
**Type:** Pure Structural Refactor (Zero Behavior Change)  
**Depends On:** Wave 2 Slice 1 (`w2-s1`) and Wave 3 Slice 2 (`w3-s2`)

---

## Problem Statement

`src/server/entities/routes.ts` (1,735 lines) and `src/server/events/routes.ts` (1,243 lines) each bundle dozens of unrelated HTTP endpoints (canonical editions, series, artists, venues, cleanups, proposals, personal CRUD, details lookup, lineup actions, weather, export) in single monolithic router factories, making auth-guard verification and route changes error-prone.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/server/entities/routes.ts` (thin composition barrel exporting `entitiesRouter(deps, finders)`)
- `src/server/entities/routes/` (new sub-routers: `shared.ts`, `editions.ts`, `seriesAndBrands.ts`, `artistsAndCleanup.ts`, `venuesAndPlaces.ts`, `personalEntities.ts`)
- `src/server/events/routes.ts` (thin composition barrel exporting `eventsRouter(deps, runner)` and any existing named exports)
- `src/server/events/routes/` (new sub-routers: `shared.ts`, `crud.ts`, `details.ts`, `setsAndLineup.ts`, `activityAndExport.ts`)
- `tests/egressReduction.test.ts` (update file-path allowlists ONLY for files whose existing allowed call moved into a sub-router—never widen total call counts)

---

## Strict Invariants & Boundaries

- **Exact route precedence & middleware parity:** Express matches routes in registration order. Mount sub-routers in the exact order static paths vs. parameterized `:id` paths are currently registered so no route shadows another (e.g., `/events/trash`, `/events/export`, `/manage/canonical/editions/...`).
- **Zero auth drift:** Every route currently protected by `ownerOnly` MUST keep `ownerOnly` (typed cleanly, zero `as any`).
- **Zero API contract change:** Preserve every HTTP method, path, status code, response JSON shape, `Cache-Control` header, and exported helper signature (including `buildManualRescueEvent` or `EventsRunner` if exported from `events/routes.ts`).
- Zero migrations; zero live API calls.

---

## Implementation Plan

1. **Inventory route registration order & named exports:**
   - Map every route in `src/server/entities/routes.ts` and `src/server/events/routes.ts` in exact top-to-bottom order, noting shared helpers (`fail`, `ownerOnly`, `resolveEvent`, etc.) and any named exports imported by tests.
2. **Extract `src/server/entities/routes/*`:**
   - Move shared route helpers (`ownerOnly`, error mapping, response helpers) into `src/server/entities/routes/shared.ts`.
   - Split endpoints into domain sub-routers mounted in original order inside `src/server/entities/routes.ts`.
3. **Extract `src/server/events/routes/*`:**
   - Move shared helpers (`fail`, event resolution/hydration, telemetry builders) into `src/server/events/routes/shared.ts`.
   - Split endpoints into `crud.ts`, `details.ts`, `setsAndLineup.ts`, and `activityAndExport.ts`, mounted in original order inside `src/server/events/routes.ts` and re-exporting all existing public types/helpers.
4. **Sync `egressReduction.test.ts` allowlists (strictly 1-for-1 path remap, zero increase in allowlist scope).**

---

## Acceptance Criteria & Verification

- Both `src/server/entities/routes.ts` and `src/server/events/routes.ts` are <= 150 lines.
- `npm run typecheck --silent && npm run lint --silent` passes.
- `npm test --silent` passes (all route, auth, canonical, and egress tests green; `FalseAuto === 0`).
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

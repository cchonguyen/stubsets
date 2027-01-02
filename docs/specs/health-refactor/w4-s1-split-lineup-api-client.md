# Spec: Wave 4, Slice 1 — Split `src/services/lineupApi.ts` into Domain API Clients

**Branch:** `refactor/split-lineup-api`  
**Type:** Pure Structural Refactor (Zero Behavior Change)  
**Depends On:** Prerequisites merged (`#1959`, `#1963`, `#1965`)

---

## Problem Statement

`src/services/lineupApi.ts` (1,537 lines) is a single catch-all browser API client mixing HTTP transport, `clientCache` invalidation, diagnostics/resolution-origin caches, events CRUD, enrichment/details, canonical archive management, genres, portraits, logos, imports, tours, and sharing. Splitting it into domain modules behind a backward-compatible barrel simplifies frontend refactors and reduces bundle/context coupling.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/services/lineupApi.ts` (thin re-export barrel preserving 100% of existing exports)
- `src/services/api/http.ts` (new: shared fetch wrapper, error class, JSON/no-Content-Type-on-GET helper, `clientCache` glue, `syncManageCaches`)
- `src/services/api/eventsApi.ts` (new: `eventsApi`, details diagnostics cache, `pendingPickOrigins`, `getDetailsDiagnostics`, `setCandidateResolutionOrigin`)
- `src/services/api/canonicalApi.ts` (new: `canonicalApi`, `entitiesApi`, `toursApi`, `festivalsApi`)
- `src/services/api/genresApi.ts` (new: genre map, vocabulary, CSV preview/apply, orbits)
- `src/services/api/lineupJobsApi.ts` (new: `lineupApi`, lookup jobs, review queue, reader refresh, finder readout)
- `src/services/api/accountAndMediaApi.ts` (new: auth/me, members, vault, share, imports, sheets, portraits, logos)

---

## Strict Invariants & Boundaries

- **Zero behavioral change:** Preserve every URL path, HTTP method, header rule (never attach unconditional `Content-Type` on `GET` requests—enforced by `tests/egressReduction.test.ts`), cache TTL, and invalidation prefix.
- **Zero sample-mode leakage:** `npm run build` (`scripts/check-demo-isolation.mjs`) MUST pass cleanly.
- **Zero caller churn:** Re-export every public symbol and type from `src/services/lineupApi.ts` so no component requires import changes in this slice.

---

## Implementation Plan

1. Inventory all exported values, objects, functions, and types in `src/services/lineupApi.ts`.
2. Extract shared HTTP + cache helpers into `src/services/api/http.ts` (clean DAG, zero circular imports).
3. Move domain API objects and caches into the 5 domain modules under `src/services/api/`.
4. Re-export everything from `src/services/lineupApi.ts`.

---

## Acceptance Criteria & Verification

- `src/services/lineupApi.ts` is <= 100 lines.
- `npm run typecheck --silent && npm run lint --silent` passes.
- `npm test --silent` passes (including `clientCache.test.ts`, `egressReduction.test.ts`, `demo.test.ts`).
- `npm run build` passes (`check-demo-isolation.mjs` clean).
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

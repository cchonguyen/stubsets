# Spec: Wave 2, Slice 1 — Auth & Store Type-Safety Sweep

**Branch:** `refactor/auth-store-type-safety`  
**Type:** Type Safety & Security Boundary Hardening  
**Depends On:** Wave 1, Slice 2 (`w1-s2-postgrest-pagination-and-fake-cap.md`)

---

## Problem Statement

Static audits identified ~217 `as any` / `@ts-ignore` / `TODO` escapes across the codebase, concentrated in security-sensitive and core persistence layers:
1. `src/server/entities/routes.ts` casts `ownerOnly as any` on over a dozen canonical admin mutation routes, silencing Express middleware type checking on owner-only guards.
2. `src/server/entities/linkingStore.ts` accesses private store hooks via `(store as any)[LINKED]`, `(store as any)[UNLINKED_PUT]`, and `(store as any)[BACKFILL_PUT]`.
3. `src/server/events/importRoutes.ts` compares bearer tokens via `Buffer.from(...)` — needs verification that mismatched token lengths check `given.length === expected.length` before `timingSafeEqual` so malformed tokens return `401`, never `500 RangeError`.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/server/entities/routes.ts`
- `src/server/entities/linkingStore.ts`
- `src/server/events/importRoutes.ts` (verify & fix if length check missing)
- `src/server/canon/backfill.ts` (remove `(target.mergeEditions as any)`)
- `src/server/brands/store.ts` (type raw row mappers instead of `rows as any[]`)
- `src/server/auth/requestScope.ts` & `src/server/auth/requestRoutes.ts` (remove `getJson as any` if trivially typeable)
- `tests/events.test.ts` or `tests/importRoutes.test.ts` (bearer length-mismatch 401 test) + `tests/lint/` ratchet test

---

## Strict Invariants & Boundaries

- Zero runtime behavior changes to auth decisions, HTTP status codes (except fixing `500 -> 401` on malformed bearer length if confirmed), or store semantics.
- Do NOT disable or loosen any `tsconfig.json` or `worker/tsconfig.json` strict compiler option.
- Do NOT touch `supabase/migrations/*`, `tests/eval/fixtures/*`, or `.github/workflows/*`.

---

## Implementation Plan

1. **Fix `ownerOnly` Express middleware typing (`src/server/entities/routes.ts`):**
   - Inspect the local `ownerOnly` middleware definition inside `src/server/entities/routes.ts` and type it properly as `RequestHandler` (returning `void` after sending `403`, calling `next()` on success).
   - Remove every `ownerOnly as any` cast across `src/server/entities/routes.ts`.
2. **Type `linkingStore.ts` internal symbol hooks:**
   - Replace `(store as any)[LINKED]`, `(store as any)[UNLINKED_PUT]`, and `(store as any)[BACKFILL_PUT]` with a properly typed `LinkingStoreInternals` interface (`Partial<Record<typeof LINKED, boolean>>` etc.) or private `WeakMap<LineupStore, LinkingHooks>` so `isLinking`, `putEventUnlinked`, and `backfillPut` require zero `as any` casts.
3. **Verify `importRoutes.ts` bearer comparison:**
   - Read lines 15–45 of `src/server/events/importRoutes.ts`.
   - Confirm `given.length === expected.length && timingSafeEqual(given, expected)` (or SHA-256 fixed-length comparison). If missing, fix it and add a unit test sending shorter and longer invalid bearer tokens asserting HTTP `401` (never `500`).
4. **Burn down remaining high-signal `as any` casts in `src/server/`:**
   - Fix `(target.mergeEditions as any)` in `src/server/canon/backfill.ts`, `rows as any[]` in `src/server/brands/store.ts`, and `deps.getJson as any` in `src/server/auth/requestScope.ts` / `requestRoutes.ts`.
   - Add a ratchet assertion (in `tests/lint/` or `tests/egressReduction.test.ts`) locking `ownerOnly as any` to `0` and capping `as any` count in `src/server/` so it never climbs back up.

---

## Acceptance Criteria & Verification

- `npm run typecheck --silent` (both root and `worker/tsconfig.json`) passes with zero errors.
- `npm run lint --silent` passes.
- `npm test --silent` passes (`FalseAuto === 0`).
- Zero occurrences of `ownerOnly as any` across the entire repo.
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

# Spec: Wave 1, Slice 2 — Unpaginated PostgREST Audit & `fakeSupabase` 1,000-Row Cap

**Branch:** `fix/postgrest-pagination-and-fake-cap`  
**Type:** Data Integrity & Test Fidelity Hardening  
**Depends On:** Wave 1, Slice 1 (`w1-s1-hot-path-scan-burndown.md`)

---

## Problem Statement

PostgREST silently caps any `.from(...).select(...)` response at 1,000 rows unless `.range()` pagination or an explicit `.limit()` is applied. Static scans previously surfaced unpaginated `.select()` calls across `src/server/brands/store.ts`, `src/server/festivals/store.ts`, `src/server/auth/members.ts`, and `src/server/lineup/store/supabaseStore.ts`. Meanwhile, `tests/helpers/fakeSupabase.ts` returns all seeded rows regardless of count, masking silent truncation bugs in unit tests.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/server/supabasePagination.ts` (new tiny shared pagination helper, or inside `src/server/lineup/store/`)
- `src/server/brands/store.ts`
- `src/server/festivals/store.ts`
- `src/server/lineup/store/supabaseStore.ts`
- Any other `src/server/**/*.ts` file flagged by the static scan for an unbounded multi-row `.from(...).select(...)`
- `tests/helpers/fakeSupabase.ts`
- `tests/egressReduction.test.ts` (or `tests/postgrestPagination.test.ts`)

---

## Strict Invariants & Boundaries

- Do NOT introduce new full-table scans; prefer narrowing with `.in()` / `.eq()` before paginating.
- Do NOT break existing `fakeSupabase.ts` tests that legitimately seed <= 1,000 rows; only truncate (to 1,000 rows, matching live PostgREST) when a query omits both `.range()` and `.limit()` (and is not `.single()`/`.maybeSingle()`).
- Always include a deterministic `.order(...)` (e.g., primary key) on paginated `.range(from, from + pageSize - 1)` loops so rows cannot be skipped or duplicated across page boundaries.
- Zero migrations; zero live API calls.

---

## Implementation Plan

1. **Automated inventory of all `.from(` queries in `src/server/`:**
   - Scan every `.ts` file under `src/server/` for `.from(` calls (excluding `Array.from` and `Buffer.from`).
   - Categorize each `.select(...)` call as:
     - Bounded by `.single()`, `.maybeSingle()`, `.limit(n)`, `.range(a, b)`, or chunked `.in(pk, slice)` where `slice.length <= 200` and rows-per-key is bounded.
     - Unbounded multi-row `.select(...)` (at risk of silent 1,000-row truncation).
2. **Create shared paginated read helper (`fetchAllPages`):**
   - Implement a small, typed helper accepting a page fetcher `(from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>`, default `pageSize = 1000`, and an optional safety `maxPages` cap to protect Workers subrequest limits.
   - Replace every confirmed unbounded `.select(...)` (including `brands/store.ts` `brands`/`event_series` reads, `festivals/store.ts` batch/change reads, and `supabaseStore.ts` lines around `411`/`415` or elsewhere) with either a bounded `.limit()`/`.in()` or `fetchAllPages` with deterministic `.order()`.
3. **Harden `tests/helpers/fakeSupabase.ts`:**
   - Match live Supabase PostgREST default `max-rows = 1000`: when a `select` query executes without `.range()`, `.limit()`, `.single()`, or `.maybeSingle()`, slice returned rows to `1000`.
   - Confirm all existing 3,148+ tests pass (fixing any test that unintentionally relied on > 1,000 unpaginated rows in `fakeSupabase`).
4. **Add permanent CI ratchet + unit tests:**
   - Add a static guardrail test asserting no `.from(...).select(...)` in `src/server/` omits `.range()`, `.limit()`, `.single()`, `.maybeSingle()`, `.in()` (or explicit allowlist comment for tiny config tables like `app_settings` / `members` with a tight cap).
   - Add a `fakeSupabase` test seeding `1,250` rows verifying that an unpaginated query truncates at `1,000` while `fetchAllPages` returns all `1,250` deterministically.

---

## Acceptance Criteria & Verification

- `npm run typecheck --silent && npm run lint --silent` passes.
- `npm test --silent` passes with `0` failures and `FalseAuto === 0`.
- `DB migration & RLS check` passes on PR (0 skips).
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

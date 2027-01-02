# Spec: Wave 3, Slice 1 — `supabaseStore.ts` Decomposition (Part 1: Shared Base & Catalog Repos)

**Branch:** `refactor/supabase-store-catalog-split`  
**Type:** Pure Structural Refactor (Zero Behavior Change)  
**Depends On:** Wave 1 Slice 2 (`w1-s2`) and Wave 2 Slice 1 (`w2-s1`)

---

## Problem Statement

`src/server/lineup/store/supabaseStore.ts` has grown to **5,008+ lines**—the largest source file in the repository. Every DB query, row mapper, in-isolate cache, and RPC wrapper across 10+ domains lives in one monolithic class, inflating AI-agent context windows, creating merge conflicts across unrelated features, and making SQL/egress audits harder.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/server/lineup/store/supabaseStore.ts` (slimmed by ~2,000+ lines; keeps `SupabaseLineupStore` class & public API identical)
- `src/server/lineup/store/supabase/shared.ts` (new: shared `SupabaseContext`, `check()`, pagination helpers, scoped `from()`, in-isolate caches, common row helpers)
- `src/server/lineup/store/supabase/artists.ts` (new: `canonical_artists`, `artist_aliases`, portraits, not-same, ID collisions)
- `src/server/lineup/store/supabase/venues.ts` (new: `canonical_venues`, `venue_aliases`, catalog place/venue summaries)
- `src/server/lineup/store/supabase/series.ts` (new: `event_series`, `series_aliases`, series artists/weekends)
- `src/server/lineup/store/supabase/editions.ts` (new: `event_editions`, `performances`, edition changes, inferences, merge/upsert)
- `tests/egressReduction.test.ts` (update static file reads that currently inspect only `supabaseStore.ts` so they scan all files under `src/server/lineup/store/supabaseStore.ts` AND `src/server/lineup/store/supabase/*.ts`)

---

## Strict Invariants & Boundaries

- **Zero behavioral change:** Every SQL query, column projection, fallback retry (`PGRST204`/`42703`), cache invalidation across `forUser()` scopes, and error message MUST remain identical.
- **Zero public interface change:** `LineupStore` (`types.ts`) and `new SupabaseLineupStore(db)` constructor/method signatures remain unchanged; no callers outside `src/server/lineup/store/` need edits.
- **Preserve egress guardrails verbatim:** Do NOT weaken `tests/egressReduction.test.ts`—expand its `SELECT *` and `KNOWN_SUPABASE_STORE_LIST_METHODS` checks to walk both `supabaseStore.ts` and `supabase/*.ts` so no query escapes enforcement.
- Zero migrations; zero live API calls.

---

## Implementation Plan

1. **Design composition context (`src/server/lineup/store/supabase/shared.ts`):**
   - Create a lightweight `SupabaseStoreContext` carrying `db`, optional `scope` (`UserScope`), shared in-isolate cache container (so `forUser()` clones share the exact same `artist_aliases`, `organizations`, and R2-backfill-done caches), `scopedFrom(table)`, `check(res, label)`, `ownerUserId()`, and `fetchAllPages`.
2. **Extract 4 catalog domain modules:**
   - Move method implementations and private row mappers for `artists.ts`, `venues.ts`, `series.ts`, and `editions.ts` into clean functions or helper objects taking `SupabaseStoreContext`.
   - Keep thin forwarding methods on `SupabaseLineupStore` in `supabaseStore.ts` so `this` binding, `forUser()`, and `requestScopedStore` Proxy behavior work identically.
3. **Update static store-scanning guardrails (`tests/egressReduction.test.ts`):**
   - Update the `SELECT *` check (`lookup_jobs`, `source_documents`) and `KNOWN_SUPABASE_STORE_LIST_METHODS` check so they inspect both `supabaseStore.ts` and every `.ts` file under `src/server/lineup/store/supabase/`.

---

## Acceptance Criteria & Verification

- `npm run typecheck --silent && npm run lint --silent` passes.
- `npm test --silent` passes (all 3,148+ tests, `FalseAuto === 0`).
- `DB migration & RLS check` passes on Postgres 18 (0 skips).
- `supabaseStore.ts` shrinks by >= 1,800 lines with zero diff in external callers.
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

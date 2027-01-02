# Spec: Wave 3, Slice 2 — `supabaseStore.ts` Decomposition (Part 2: Events, Genres, Entities & Ops)

**Branch:** `refactor/supabase-store-remaining-split`  
**Type:** Pure Structural Refactor (Zero Behavior Change)  
**Depends On:** Wave 3, Slice 1 (`w3-s1-supabase-store-foundation-and-catalog.md`)

---

## Problem Statement

Completes the decomposition of `src/server/lineup/store/supabaseStore.ts` by extracting the remaining ~2,500 lines (personal events, genres/orbits, entities/history, lookup jobs/documents/cache, review queue, tours, and telemetry) into domain modules under `src/server/lineup/store/supabase/`.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/server/lineup/store/supabaseStore.ts` (final slimmed composition shell, target <= 400 lines)
- `src/server/lineup/store/supabase/events.ts` (new: `logged_events`, `logged_events_full`, `logged_events_slim`, `logged_event_sets`, `get_member_events_bundle`, activity log, email imports, share links, user settings)
- `src/server/lineup/store/supabase/genres.ts` (new: `artist_genres`, `genres`, `genre_relations`, `genre_vocabulary_write`, `artist_orbits`, genre/orbit changes)
- `src/server/lineup/store/supabase/entities.ts` (new: `organizations`, `user_entities*`, canonical history, atomic artist/cleanup RPC wrappers)
- `src/server/lineup/store/supabase/jobs.ts` (new: `lookup_jobs`, `performer_claims`, `source_documents`, `source_response_cache`, `quota_ledger`, `review_queue`, extraction blocklist/examples)
- `src/server/lineup/store/supabase/toursAndTelemetry.ts` (new: tour batches/links/changes, `ai_calls`, `ingest_traces`, `app_settings`, `readerRefreshSources`)

---

## Strict Invariants & Boundaries

- **Zero behavioral change:** Identical SQL queries, RPC calls, `forUser()` RLS token routing (`scope.db`), deploy-window fallbacks, and in-isolate cache sharing.
- **No circular imports:** `supabase/*.ts` modules may import from `./shared` and `../types` only—never from `../supabaseStore`.
- **Egress guardrails stay 100% active:** Verify `tests/egressReduction.test.ts` scans all new `supabase/*.ts` files.
- Zero migrations; zero live API calls.

---

## Implementation Plan

1. Move remaining domain methods and row mappers from `supabaseStore.ts` into `events.ts`, `genres.ts`, `entities.ts`, `jobs.ts`, and `toursAndTelemetry.ts`.
2. Ensure `SupabaseLineupStore` delegates cleanly while keeping `forUser()` lightweight (reusing the shared cache bag from `shared.ts`, zero extra allocations per request).
3. Verify `tests/egressReduction.test.ts` (`SELECT *` counts, `list*` method allowlists, `bytesRead` / `rowsRead` tests) and `tests/canonicalAtomicStore.test.ts` pass untouched.

---

## Acceptance Criteria & Verification

- `src/server/lineup/store/supabaseStore.ts` is <= 450 lines; every domain file under `src/server/lineup/store/supabase/` is cohesive and self-contained.
- `npm run typecheck --silent && npm run lint --silent` passes.
- `npm test --silent` passes (`FalseAuto === 0`).
- `DB migration & RLS check` passes on Postgres 18 (0 skips).
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

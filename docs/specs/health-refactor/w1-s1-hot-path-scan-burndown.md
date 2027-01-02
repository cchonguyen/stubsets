# Spec: Wave 1, Slice 1 — Hot-Path Full-Table Scan Burn-Down

**Branch:** `perf/hot-path-scan-burndown`  
**Type:** Performance & Free-Tier Hardening  
**Depends On:** Prerequisites merged (`#1959`, `#1963`, `#1965`)

---

## Problem Statement

`tests/egressReduction.test.ts` currently grandfathers interactive and high-frequency server modules into allowlists for full-table catalog scans (`listArtists`, `listSeries`, `listArtistGenres`, `listEditionHeaders`). As `canonical_artists` (3,370+ rows), `event_editions`, and `artist_genres` grow, scanning full tables inside request paths directly risks Cloudflare Workers Free's 10 ms CPU ceiling (`exceededCpu` 503s) and Supabase Free's 5 GB/mo uncached egress budget.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/server/lineup/seriesResolve.ts` (remove `listSeries()`)
- `src/server/lineup/pipeline.ts` (remove `listArtists()`)
- `src/server/lineup/routes.ts` (remove `listArtists()`)
- `src/server/events/genreCatalog.ts` (remove `listArtists()`)
- `src/server/events/routes.ts` (remove `listEditionHeaders()`)
- `src/server/events/genres.ts` & `src/server/events/genreRoutes.ts` (replace `listArtistGenres()` where subset keys are known)
- `src/server/lineup/store/types.ts`, `supabaseStore.ts`, `fileStore.ts` (ONLY if a narrow targeted getter like `findSeriesByAliases` is genuinely missing)
- `tests/egressReduction.test.ts` (remove migrated files from allowlists and tighten `listReviewItems().find()` / `listArtistGenres().filter()` ratchet ceilings)

---

## Strict Invariants & Boundaries

- Do NOT modify offline eval fixtures (`tests/eval/fixtures/*`), `.github/workflows/harness-*.yml`, `AGENTS.md`, or historical migrations.
- Do NOT add unregistered `list*` methods to `SupabaseLineupStore` (if a new targeted lookup is added, prefer `get*(keys)` / `find*By*()` naming, never a full-table scan).
- Preserve identical API responses, sorting, and fallback behavior for every migrated route.
- Keep `supabaseStore.ts` and `fileStore.ts` 100% behaviorally aligned.
- Zero live external API calls; `.tmp/eval-brave-budget.json` untouched.

---

## Implementation Plan

1. **Audit current allowlisted callers (read-only first):**
   - Inspect every call site of `listArtists()`, `listSeries()`, `listEditionHeaders()`, and `listArtistGenres()` in the target files above.
   - Classify each call into: (a) already has known keys/IDs/slugs and can call `getArtists(keys)`, `getEditionHeaders(ids)`, `getSeries(slug)`, `listEditionsBySeriesSlugs(slugs)`, or `listArtistGenresByKeys(keys)` immediately; or (b) needs a tiny indexed lookup (e.g., series lookup by normalized slug/alias) or legitimately belongs to an owner bulk tool.
2. **Migrate hot-path callers to targeted queries:**
   - **`src/server/lineup/seriesResolve.ts`:** Replace `store.listSeries()` with targeted slug/alias lookup (or `listFestivalSeries()` / indexed query) so Stage 1 & Stage 2 series resolution never downloads the full `event_series` table on every request.
   - **`src/server/lineup/pipeline.ts` & `src/server/lineup/routes.ts`:** Replace `store.listArtists()` with `store.getArtists(keys)` scoped to the job/lineup candidate artist keys.
   - **`src/server/events/genreCatalog.ts`:** Replace `store.listArtists()` with targeted `store.getArtists(keys)` for the requested/seen artist keys.
   - **`src/server/events/routes.ts`:** Replace `store.listEditionHeaders()` with `store.getEditionHeaders(ids)` / `store.getEditionHeader(id)` scoped to the user's linked edition IDs.
   - **`src/server/events/genres.ts` & `src/server/events/genreRoutes.ts`:** Replace `listArtistGenres().filter(...)` and subset-scoped `listArtistGenres()` calls with `listArtistGenresByKeys(keys)`.
3. **Tighten CI ratchets in `tests/egressReduction.test.ts`:**
   - Remove every migrated file from its `allowedFiles` array so CI permanently blocks regressions.
   - Lower the `genreListFilters <= 3` and `reviewListFinds <= 8` ratchet ceilings to match the new post-migration counts.
   - Add `recordingDb()` regression tests asserting `rowsRead` and `bytesRead` ceilings on the migrated paths with a seeded 500+ row catalog.

---

## Acceptance Criteria & Verification

- `npm run typecheck --silent && npm run lint --silent` passes.
- `node --import tsx --test tests/egressReduction.test.ts tests/bulkBudgetReal.test.ts` passes with tightened allowlists.
- `npm test --silent` passes with `0` failures and `FalseAuto === 0`.
- `DB migration & RLS check` passes on PR if `supabaseStore.ts` was touched.
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass (`PR SCOPE: CLEAN`).

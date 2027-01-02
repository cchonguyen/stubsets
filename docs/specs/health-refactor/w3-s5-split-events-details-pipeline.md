# Spec: Wave 3, Slice 5 — Decompose `src/server/events/details.ts` (Stage-1 Pipeline)

**Branch:** `refactor/split-events-details`  
**Type:** Pure Structural Refactor (Zero Behavior Change)  
**Depends On:** Wave 1 Slice 1 (`w1-s1`) and Wave 2 Slice 2 (`w2-s2`)

---

## Problem Statement

`src/server/events/details.ts` (1,800+ lines) combines Stage-1 query building, structured API finders (Ticketmaster, Setlist.fm, Clashfinder, Brave), relevance filtering, candidate scoring/dedup/merging, Tier 0 catalog matching, diagnostics/miss classification, and the queued research runner in a single dense file. Decomposing it isolates each Stage-1 concern for safer enrichment changes and faster future debugging.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/server/events/details.ts` (backward-compatible barrel re-exporting all existing public symbols)
- `src/server/events/details/diagnostics.ts` (new: `DetailsLookupDiagnostics`, `DetailsPasteDiagnostics`, `DetailQueryStats`, `LookupMissReason`, `classifyMissReason`, `createEmptyDeepStats`, `getQueryStats`)
- `src/server/events/details/finders.ts` (new: `DetailFinder`, `defaultFinders`, `ticketmasterFinder`, `setlistfmFinder`, `clashfinderFinder`, `braveFinder`, query builders)
- `src/server/events/details/candidates.ts` (new: relevance filtering, candidate scoring/dedup/merging, `leavesGap`, format/series/performer staging, Tier 0 catalog resolution)
- `src/server/events/details/runner.ts` (new: `researchEvent`, `runQueuedResearch`, `researchCatalogFor`, `pickCandidate` / apply orchestration)

---

## Strict Invariants & Boundaries

- **Zero behavioral change:** `npm run eval:golden` scorecard MUST match the pre-refactor baseline on every single bucket and metric (`Artist`, `Headliner`, `Anchor`, `Cand@3Date`, `Cand@3Venue`, `Cand@3Reg`, `Format`, `Series`, `FalseAuto === 0`).
- **Zero broken imports:** Re-export every currently exported type and function from `src/server/events/details.ts` (including `resetClashfinderListMemo`, `ResolutionOrigin`, etc.) so no caller or test file needs import rewrites.
- **Preserve static write-path ratchets:** Keep any `backgroundCommit` / `egressReduction` static assertions green without weakening them.
- Zero live API calls; `.tmp/eval-brave-budget.json` untouched.

---

## Implementation Plan

1. List all exported symbols from `src/server/events/details.ts` and verify internal dependency graph (ensuring a clean DAG: `diagnostics` -> `finders` -> `candidates` -> `runner`, zero circular imports).
2. Extract each cohesive layer into `src/server/events/details/*.ts` verbatim (no logic edits, no heuristic tweaks).
3. Turn `src/server/events/details.ts` into a clean re-export barrel.
4. Run full `npm test` + standalone `npm run eval:golden` and compare every scorecard cell against `main`.

---

## Acceptance Criteria & Verification

- `src/server/events/details.ts` is a concise barrel (<= 100 lines); each module under `src/server/events/details/` is <= 550 lines.
- `npm run typecheck --silent && npm run lint --silent` passes.
- `npm test --silent` and `npm run eval:golden --silent` pass with identical scorecard metrics and `FalseAuto === 0`.
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

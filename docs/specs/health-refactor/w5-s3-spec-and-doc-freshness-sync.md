# Spec: Wave 5, Slice 3 — Spec, Architecture & Doc Freshness Sync

**Branch:** `docs/spec-freshness-sync`  
**Type:** Documentation & Agent-Context Hygiene  
**Depends On:** All prior refactor slices (or can run independently after Wave 1)

---

## Problem Statement

Multiple architecture docs and specs carry stale implementation statuses that cause future coding sessions to assume obsolete schemas or unfinished refactors:
- `docs/README.md` still lists `unified-enrichment-pipeline.md` as `"Slice 1 in progress"` and `pass2-db-architecture-refactor.md` as `"P1a in progress (migration 0089)"`.
- `docs/specs/unified-enrichment-pipeline.md` contains an inaccurate `activity_log` SQL scorecard query (`action = 'details_apply'`, `metadata` column, `'startDate'` key) instead of the actual schema (`field = 'resolutionOrigin'`, `after` JSONB column, `'date'` key).
- `docs/specs/tour-ingestion-v1.md` still carries a `"draft for Charlie's approval"` header despite being marked Built in `docs/README.md`.
- `docs/architecture/22-testing.md` and `docs/architecture/12-data-model.md` / `13-api.md` do not reflect the new Postgres 18 `db-migration-check.yml`, `tests/lint/`, offline `eval:golden` in `npm test`, `src/server/worker/` extraction, or the decomposed store/route/frontend module layouts.
- `GEMINI.md` has not been updated since October 2026.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `docs/README.md`
- `docs/specs/unified-enrichment-pipeline.md`
- `docs/specs/pass2-db-architecture-refactor.md`
- `docs/specs/tour-ingestion-v1.md`
- `docs/architecture/22-testing.md` (and `docs/CONTEXT_ATLAS.md` / `docs/architecture/12-data-model.md` if file paths moved in Waves 3–4)
- `GEMINI.md`

---

## Strict Invariants & Boundaries

- **Do NOT edit `AGENTS.md`** in this PR unless explicitly permitted (respect `pr-scope-check.mjs --strict` Red tripwire).
- **Zero broken links or stale file paths:** Every quoted path or Markdown link must resolve cleanly under `tests/lint/docsLinks.test.ts`.
- **Verify against live repo before writing:** Confirm every migration number, script name, and file path directly against `HEAD` rather than relying on memory.
- Zero code or migration changes in this PR (docs-only slice).

---

## Implementation Plan

1. **Update `docs/README.md`:**
   - Sync status labels for `unified-enrichment-pipeline.md` (Slices 1–3 + cold-show telemetry shipped; Slice 4 gated on telemetry), `pass2-db-architecture-refactor.md` (completed through `0099` + R2 drop status), `festival-logos.md` (shipped), and the new health-refactor architecture layout.
2. **Fix `docs/specs/unified-enrichment-pipeline.md`:**
   - Update slice statuses and fix the read-only `activity_log` SQL scorecard query to use `public.activity_log`, `field = 'resolutionOrigin'`, `after->>'resolutionOrigin'`, `after->'acceptedFields' ? 'date'`, and the exact timestamp column (`at` vs. `created_at` — verify against migrations first).
3. **Update `docs/specs/tour-ingestion-v1.md` and `docs/specs/pass2-db-architecture-refactor.md`:**
   - Reconcile `"draft"` / `"in progress"` headers with shipped state on `main`.
4. **Update `docs/architecture/22-testing.md`, `docs/CONTEXT_ATLAS.md`, and `GEMINI.md`:**
   - Document the 4-tier verification architecture: `npm run typecheck`, `npm run lint` (`tests/lint/`), `npm test` (unit + Worker dispatch/queue + offline `eval:golden` + targeted UI hotspot tests), and `npm run test:rls` (Postgres 18 full migration replay + backup-FK + RPC-grant CI job).
   - Update module maps in `docs/CONTEXT_ATLAS.md` to reflect decomposed `supabase/`, `file/`, `entities/routes/`, `events/routes/`, `events/details/`, `services/api/`, `components/archive/`, and `components/event-detail/` paths.
   - Refresh `GEMINI.md` to point cleanly to current `REQUIREMENTS.md`, `ARCHITECTURE.md`, and `docs/CONTEXT_ATLAS.md`.

---

## Acceptance Criteria & Verification

- `npm run lint --silent` passes (`tests/lint/docsLinks.test.ts`, `progressSliceIds.test.ts`, `sessionHandoff.test.ts` all green).
- `npm run typecheck --silent && npm test --silent` passes (`FalseAuto === 0`).
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass (`PR SCOPE: CLEAN`).

# Spec: Wave 1, Slice 3 — Cron Subrequest Headroom & `source_documents.body` Drain Check

**Branch:** `chore/cron-headroom-and-r2-drop`  
**Type:** Operational Resilience & Storage Hygiene  
**Depends On:** Prerequisites merged (`#1959`, `#1963`, `#1965`)

---

## Problem Statement

1. **Cron subrequest starvation risk:** In `worker/index.ts`, `runCron` executes multiple scheduled maintenance tasks under a single 45-subrequest budget. `runResearchBackfill` (every 4 hours at `:30`) can consume up to ~25+ subrequests per event, risking starving downstream cron steps (`dueJobs` dispatch, R2 `offloadSourceDocumentsBatch`, member research, or `isDigestTime` if schedules overlap).
2. **Legacy `source_documents.body` TOAST bloat:** Migration `0092` introduced R2 offloading (`r2_key`, `byte_size`) for `source_documents`, while keeping `body` until the background cron drained existing rows. Dropping `source_documents.body` once drained permanently reduces Postgres storage and `pg_dump` backup size.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `worker/index.ts` (and/or `src/server/events/backfillResearch.ts` for budget ceiling parameter)
- `src/server/lineup/documentStorage.ts` & `src/server/lineup/store/supabaseStore.ts` (ONLY if Step 1 confirms `source_documents` drain is 100% complete)
- `supabase/migrations/<next>_drop_source_documents_body.sql` (CONDITIONAL — ONLY if Step 1 confirms 0 remaining rows)
- `tests/cronJobsCpu.test.ts` & `tests/backfillResearch.test.ts` (and `tests/documentStorage.test.ts` if `body` is dropped)

---

## Strict Invariants & Boundaries

- **Mandatory production preflight gate before dropping `body`:** Never drop `source_documents.body` without first verifying via read-only SQL that `SELECT count(*) FROM public.source_documents WHERE r2_key IS NULL AND body IS NOT NULL` equals `0` AND confirming R2 offload fallback code does not assume `body` exists after migration.
- If un-drained rows still exist (or read-only prod DB access is unavailable), **do NOT create the drop migration**—ship only the cron headroom fix and report exact drain counts in the receipt.
- Preserve deploy-window safety (Worker code must not break during the brief window between Worker deploy and migration apply).
- Do NOT edit historical applied migrations (`0001..latest`).

---

## Implementation Plan

1. **Read-only `source_documents` R2 drain check:**
   - Query production Supabase read-only (if MCP/credentials available):
     - `SELECT count(*) AS total, count(*) FILTER (WHERE r2_key IS NOT NULL) AS in_r2, count(*) FILTER (WHERE r2_key IS NULL AND body IS NOT NULL) AS pending_body FROM public.source_documents;`
   - Record exact counts in the PR description and receipt.
2. **Enforce cron subrequest headroom:**
   - Inspect `runCron` in `worker/index.ts` and `runResearchBackfill` in `src/server/events/backfillResearch.ts`.
   - Pass/check `currentBudget()` inside `runResearchBackfill` so it stops starting a new event once `budget.used >= 25` (leaving >= 20 subrequests for member backfill, R2 offload, `dueJobs`, and trace finish).
   - Verify `isDigestTime(now)` schedule cannot collide with `:30` backfill/auto-link ticks; add a unit test asserting non-collision across all 48 half-hour UTC slots in a 24h cycle (`0,30 * * * *`).
3. **Conditional `source_documents.body` drop (ONLY if Step 1 returned `pending_body === 0`):**
   - Inspect all references to `source_documents.body` across `src/server/` and `tests/`.
   - Ensure `documentStorage.ts` and `supabaseStore.ts` stop selecting/writing `body` (while keeping `r2_key` / `byte_size` authoritative and `fileStore.ts` functional for local dev/tests).
   - Add idempotent migration `supabase/migrations/<next>_drop_source_documents_body.sql` with a pre-drop safety assertion (`DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.source_documents WHERE r2_key IS NULL AND body IS NOT NULL) THEN RAISE EXCEPTION ...; END IF; END $$;`) followed by `ALTER TABLE public.source_documents DROP COLUMN IF EXISTS body;`.
   - Verify `tests/rls/` full migration replay passes on Postgres 18 with the new migration.

---

## Acceptance Criteria & Verification

- `npm run typecheck --silent && npm run lint --silent` passes.
- `node --import tsx --test tests/cronJobsCpu.test.ts tests/backfillResearch.test.ts tests/documentStorage.test.ts` passes.
- `npm test --silent` passes (`FalseAuto === 0`).
- If migration added: `DB migration & RLS check` passes on Postgres 18 with `0` skips.
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

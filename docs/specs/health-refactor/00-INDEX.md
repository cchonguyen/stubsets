# StubSets Long-Term Health Refactor Program — Master Index

**Status:** **COMPLETE** (`2027-01-02` — all 5 waves, 17/17 slices + 3 prerequisites merged to `main`)  
**Scope:** 5 Waves, 17 Sequential Slices  
**Goal:** Eliminate free-tier scaling hazards, close PostgREST/type/error blind spots, decompose backend and frontend god-files, and lock in targeted UI and offline AI regression coverage without breaking production invariants.

---

## Prerequisites (Complete Before Wave 1)

1. Merge PR `#1959` (`fix/backup-fk-and-pg-ci`), PR `#1963` (`chore/test-hygiene-golden-and-lint`), and PR `#1965` (`refactor/worker-testable-dispatch`) sequentially to `main`.
2. Trigger `.github/workflows/supabase-backup.yml` manually via `workflow_dispatch` on `main` and confirm the live dump + Postgres 18 restore drill passes and auto-closes `"RED: Supabase backup failed"`.
3. Confirm local `git status --short` is clean on `main` and `.tmp/eval-brave-budget.json` is untouched.

---

## Program-Wide Invariants (Apply to Every Slice)

- **One slice = one PR:** Never combine behavioral changes with pure structural file splits in the same PR.
- **Harness compliance:** Anchor a unique slice ID in `.spec/PROGRESS.md`, commit via `finish-slice.mjs`, and pass both `node .harness/scripts/ci-gate.mjs pr origin/main HEAD` and `node .harness/scripts/pr-scope-check.mjs origin/main HEAD --strict`.
- **Protected files:** Do NOT edit `.github/workflows/harness-pr-check.yml`, `.github/workflows/harness-main-watch.yml`, `.harness/**`, `AGENTS.md`, or historical applied migrations (`supabase/migrations/0001*`..latest).
- **Offline eval integrity:** Zero live Brave, Gemini, Tavily, Ticketmaster, Setlist.fm, or Clashfinder calls. `.tmp/eval-brave-budget.json` must remain untouched; `npm test` (including `goldenEval.test.ts`) must pass with `FalseAuto === 0`.
- **Dual free-tier budget:** Respect Cloudflare Workers Free (45 subrequests, ~10 ms CPU ceiling) and Supabase Free (5 GB/mo uncached PostgREST egress). Keep `/demo` sample-mode isolation passing (`npm run build`).
- **PR merge discipline:** Do NOT auto-merge PRs; stop once all required CI checks (including `Workers Builds: stubsets`, and `DB migration & RLS check` when DB/store files change) are green.

---

## Slice Execution Matrix

| File | Wave | Slice | Type | Primary Outcome | Depends On |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `w1-s1-hot-path-scan-burndown.md` | 1 | 1.1 | Hardening | Remove hot-path `listArtists`/`listSeries`/`listEditionHeaders`/`listArtistGenres` scans & tighten `egressReduction.test.ts` allowlists | Prereqs |
| `w1-s2-postgrest-pagination-and-fake-cap.md` | 1 | 1.2 | Hardening | Paginate unbounded PostgREST `.select()` reads, add CI ratchet, enforce 1,000-row cap in `fakeSupabase.ts` | 1.1 |
| `w1-s3-cron-headroom-and-r2-body-drop.md` | 1 | 1.3 | Hardening | Cap `runResearchBackfill` subrequests per cron tick; drop `source_documents.body` if R2 drain is complete | Prereqs |
| `w2-s1-auth-and-store-type-safety.md` | 2 | 2.1 | Type Safety | Eliminate `ownerOnly as any` & `linkingStore` `as any`; verify `importRoutes` `timingSafeEqual` length check | 1.2 |
| `w2-s2-silent-catch-audit.md` | 2 | 2.2 | Observability | Audit ~20 silent `catch` blocks in `src/server/`; log unexpected failures via `logServerError` | 2.1 |
| `w3-s1-supabase-store-foundation-and-catalog.md` | 3 | 3.1 | Pure Refactor | Extract `supabase/shared.ts` + catalog repos (`artists`, `venues`, `series`, `editions`) from `supabaseStore.ts` | 1.2, 2.1 |
| `w3-s2-supabase-store-events-genres-ops.md` | 3 | 3.2 | Pure Refactor | Extract remaining repos (`events`, `genres`, `entities`, `jobs`, `telemetry`) from `supabaseStore.ts` | 3.1 |
| `w3-s3-file-store-decomposition.md` | 3 | 3.3 | Pure Refactor | Mirror modular domain split for `fileStore.ts` under `src/server/lineup/store/file/` | 3.2 |
| `w3-s4-split-entities-and-events-routes.md` | 3 | 3.4 | Pure Refactor | Split `src/server/entities/routes.ts` & `src/server/events/routes.ts` into Express sub-routers | 2.1, 3.2 |
| `w3-s5-split-events-details-pipeline.md` | 3 | 3.5 | Pure Refactor | Split `src/server/events/details.ts` (1,800L) into Stage-1 modules behind backward-compatible barrel | 1.1, 2.2 |
| `w4-s1-split-lineup-api-client.md` | 4 | 4.1 | Pure Refactor | Split `src/services/lineupApi.ts` (1,537L) into `src/services/api/*` behind barrel re-export | Prereqs |
| `w4-s2-split-canonical-archive-lists-and-brands.md` | 4 | 4.2 | Pure Refactor | Extract `CanonicalArchive.tsx` brands, series, toolbar, and list views into `src/components/archive/` | 4.1 |
| `w4-s3-split-canonical-archive-editions.md` | 4 | 4.3 | Pure Refactor | Extract `CanonicalArchive.tsx` edition detail, facts form, lineup editor, and reload controls | 4.2 |
| `w4-s4-split-event-detail-sections.md` | 4 | 4.4 | Pure Refactor | Split `EventDetail.tsx` (~3,428L) into `src/components/event-detail/` + isolated draft state hooks | 4.1 |
| `w5-s1-targeted-react-hotspot-tests.md` | 5 | 5.1 | Testing | Add minimal `happy-dom` + RTL harness for `App` poll merge, `EventDetail` drafts/400 clear, `CheckDetails` | 4.4 |
| `w5-s2-offline-golden-gemini-fixtures.md` | 5 | 5.2 | Testing | Add sanitized offline `geminiPages` fixtures to `eval:golden` exercising `checkedCandidate`/`isVerbatim` | 3.5 |
| `w5-s3-spec-and-doc-freshness-sync.md` | 5 | 5.3 | Hygiene | Sync stale status headers & fix `activity_log` SQL snippet across `docs/` and `GEMINI.md` | All prior |

---

## Standard Verification Gate (Every Slice)

```bash
npm run typecheck --silent
npm run lint --silent
npm test --silent
npm run build
node .harness/scripts/ci-gate.mjs pr origin/main HEAD
node .harness/scripts/pr-scope-check.mjs origin/main HEAD --strict
```

When a slice touches `supabase/migrations/**`, `tests/rls/**`, or `src/server/lineup/store/**`, also verify the `DB migration & RLS check` Postgres 18 CI job completes with `0` failures and `0` skips.

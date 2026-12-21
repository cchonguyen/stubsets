# Project Rules

This file is owned by this project. The harness never overwrites it.

## Active Project Rules

### Dual Free-Tier Budget (Cloudflare Workers Free + Supabase Free)
Stay within **Cloudflare Workers Free** (45 subrequests, ~10 ms CPU/request) AND **Supabase Free** (5 GB/month uncached PostgREST egress) without sacrificing user speed:
1. **No `SELECT *` on fat-JSONB tables** (`lookup_jobs`, `performances`, `source_documents`, `email_imports`) in list, poll, or cron queries; project only needed columns (`getJobSummaries`, `getEditionHeaders`, `dueJobs`).
2. **No `list*().find()` / `list*().filter()` by ID or key** in `src/server/`; filter by PK or `.in(...)` in SQL (`listArtistGenresByKeys`, `getEditionHeader`).
3. **Metadata-only `writeEdition` calls MUST use `headerOnly: true`** (and read via `getEditionHeader`) to skip `performances` read/delete/re-insert — saves 4 Cloudflare subrequests/edition and avoids write amplification.
4. **Preview once, apply by IDs:** Multi-round bulk tools must never re-scan `listEditionHeaders(5000)` or `listSeries(1000)` on every round; pass target IDs per batch and read only those IDs.
5. **No per-item UI refetch storms or fat-row polling:** Bulk UI loops refresh parent state once after finishing; polling endpoints return status/IDs only, never `candidate` JSONB.
6. **No full-table downloads for single-record reads, edits, or badge counts:** Never call `list*()` just to `.find()` one ID, save a non-entity edit, or read `.length` for a badge; filter in SQL or use head-only count endpoints.
7. **No post-mutation list refetches on single-item UI edits:** Patch local state on single-item edits instead of reloading full lists, and debounce/coalesce rapid multi-click toggles with optimistic UI.
8. **Prove both budgets in CI:** Bulk/import tests on `prodSupabase()` must assert both subrequests (`<= 45`) and `bytesRead.n` ceilings, and keep `tests/egressReduction.test.ts` static ratchets green.

## Pending Rule Candidates — not in force

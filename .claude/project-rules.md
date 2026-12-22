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
7. **No post-mutation list refetches on single-item UI edits:** Patch local state on single-item edits (and sync into `clientApiCache` when vault is off) instead of reloading full lists, and debounce/coalesce rapid multi-click toggles with optimistic UI.
8. **No raw blobs or external HTTP caches in Supabase Postgres:** External HTTP caches (`source_response_cache`), raw HTML/JSON payloads, images, and static snapshots go in **Cloudflare R2** (\$0 egress, private prefix), never Postgres.
9. **Every new read-heavy `GET /api/*` summary route must declare its cache & single-scan budget:** Register new Manage/Archive summary endpoints in `GET_CACHE_TTLS` and `PERSISTENT_CACHE_TTLS` with narrow `invalidatedPrefixesFor` rules (never wiping `/api/events` on non-event edits), and never scan the same table twice in one request.
10. **Pass `before` into `writeEdition()` and skip no-op lookups in bulk loops:** Reuse already-loaded `EditionHeader`s via `before: header` in `writeEdition()`, and share isolate-level caches (`ownerUserId`, `knownSeriesSlugs`) across `forUser()` scopes.
11. **Prove both budgets in CI:** Bulk/import tests on `prodSupabase()` must assert both subrequests (`<= 45`) and `bytesRead.n` ceilings, and keep `tests/egressReduction.test.ts` static ratchets green.

## Pending Rule Candidates — not in force

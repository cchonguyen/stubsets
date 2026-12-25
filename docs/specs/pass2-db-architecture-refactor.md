# Pass 2: Database Architecture Refactor Spec (P1–P3)

**Status:** **COMPLETE** (`2026-12-25`). P1a (`0089`, PR #1790), P1b (`0090`, PR #1792), P2.0 (`0091`, PR #1794: −455.7 KB / −42.6% per `GET /api/events`), P2.1 (`0092`, PR #1796: R2 cron still draining, `80/306` on R2, `226` pending), P2.2 (`0093`/`0096`/`0097`, PRs #1798/#1800/#1806/#1808), P2.3 (`0094`, PR #1802: `3,218` performances with structured `schedule`), P2.4 (`0095`, PR #1804), P3 PR 1 (`0098`, PR #1810: `GET /api/events` cut to 1 subrequest / `42.1 ms`), and final drops (`0099`: `genre_umbrellas` & `genres.parent`) complete. Prerequisite Pass 1 (`0088` + Part A + Part B) is complete and live on Supabase `mybwchgqhrpvdczqigma`. *(Follow-up cleanup note: drop `source_documents.body` only after the 30-min R2 cron reaches `0` remaining rows.)*

---

## 1. Non-Negotiable Constraints & Locked Taxonomy Decisions

### Platform & Operational Guardrails
- **Free-tier ceilings:** Cloudflare Workers Free (45 subrequests via `SUBREQUEST_LIMIT=45`, ~10 ms CPU/request), Supabase Free (5 GB/mo uncached PostgREST egress), Cloudflare R2 (`PORTRAITS_BUCKET`, \$0 egress).
- **Subscription-Quota-First Execution:** No standalone scripts or workflows that call pay-as-you-go LLM APIs without explicit billing approval.
- **Privacy separation:** Shared catalog tables never hold personal fields (companions, notes, rating, price, attendance). Invited members' private logs remain strictly isolated via RLS (with optional client-side vault encryption).
- **Quality gate:** `npm run typecheck --silent`, `npm run lint --silent`, and `npm test --silent` (including `egressReduction.test.ts`, `bulkBudgetReal.test.ts`, and `importBudgetReal.test.ts`) must pass before every PR.
- **Migrations run on merge:** Supabase's GitHub integration applies each new `supabase/migrations/00XX_name.sql` on merge to `main`. Never apply migrations by hand first.

### Locked Taxonomy Invariants (Do Not Reopen)
1. **Multi-weekend festivals stay combined:** 1 `event_editions` row per year using `weekends` JSONB (optional `label` per weekend).
2. **No `residency` series kind:** Residencies remain standalone (`series_slug = NULL`) tagged via `event_editions.format`.
3. **Festival series owner rule:** `kind = 'festival'` requires `brand_id IS NOT NULL` or `artist_keys` populated.
4. **Official side events:** Afterparties, pool parties, and pop-ups attach to their sponsoring `series_slug` with non-festival `format` + `subtitle`; festival attendance/streak metrics exclude non-festival formats.
5. **Evolving tour names:** Latest canonical name + prior names in `aliases`.
6. **Festival themes & milestones:** Stored in `event_editions.subtitle`.

---

## 2. Verified Live Database Audit Findings (Post-Pass 1)

Total `public` schema size: **45.17 MB across 64 tables**.

### Top 10 Tables by Disk Size (`pg_total_relation_size`)
| Rank | Table | Total MB | Heap MB | TOAST MB | Index MB | Est. Rows | Notes |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `performances` | 8.44 | 6.42 | 0.04 | 1.98 | 6,199 | Largest table; lacks structured `start_time`/`end_time` |
| 2 | `performer_claims` | 7.52 | 5.80 | 0.04 | 1.68 | 18,229 | 11,330 rows already carry `start_time`/`end_time` |
| 3 | `activity_log` | 3.44 | 2.20 | 0.65 | 0.59 | 5,677 | System fields dominate: `details` (1.15 MB), `seen` (0.83 MB), `sources` (0.20 MB), `refs` (0.13 MB), `weather` (0.04 MB) |
| 4 | `lookup_jobs` | 2.82 | 0.70 | 2.04 | 0.09 | 381 | 143 rows hold `candidate` JSONB (92 `needs_review` = 3.22 MB, 27 `no_data` = 0.11 MB, 24 `dismissed` = 0.28 MB) |
| 5 | `email_imports` | 2.62 | 2.10 | 0.04 | 0.48 | 1,864 | Ticket email cache |
| 6 | `artist_genre_changes` | 2.35 | 1.96 | 0.04 | 0.35 | 3,013 | Append-only audit log |
| 7 | `source_documents` | 1.98 | 0.22 | 1.65 | 0.12 | 306 | 3.39 MB uncompressed `body`; 233 referenced by `performer_claims` |
| 8 | `logged_events` | 1.92 | 1.34 | 0.26 | 0.33 | 580 | 143 soft-deleted; active JSONB: `details` 281.5 KB, `sources` 170.4 KB, `captured` 84.1 KB, `seen` 80.5 KB |
| 9 | `edition_changes` | 1.34 | 0.98 | 0.05 | 0.30 | 2,176 | Append-only audit log |
| 10 | `canonical_artists` | 1.18 | 0.29 | 0.04 | 0.85 | 3,335 | Core artist table |

### Key Verified Catches
- **`brands.organization_id` → `entities(id)` FK (22 brands, 8 org rows):** Single-tenant `entities*` tables cannot be dropped in P1a because `festivalsImportRouter` passes unscoped `organizations: baseDeps.store` to write shared organizations into `entities`. Shared organizations must be extracted into `public.organizations` first (P1b).
- **`source_response_cache` (0.76 MB, 204 rows) is already bypassed in production:** `worker/index.ts` wraps the store with `withR2ResponseCache()` using `PORTRAITS_BUCKET` (`source-cache/` prefix).
- **`idx_tour_edition_links_edition_id` is NOT redundant:** `tour_edition_links_edition_uidx` is on `(series_slug, edition_id)`, which does not cover `edition_id`-only lookups. Keep `idx_tour_edition_links_edition_id` (narrowed to `WHERE edition_id IS NOT NULL`). The genuinely redundant index is `logged_events_series_idx`.
- **`genres.parent` ≠ `genres.primary_parent_key`:** They differ on 284 of 292 rows — `parent` stores the **macro** group (`electronic`, `pop`, `hip hop`), while `primary_parent_key` stores the **family** key (`family:house`, etc.). Keep `genres.parent` until P3 derives macro ancestors cleanly.
- **`logged_events.seen` duplicates (7 `(event_id, artist_id)` pairs, 0 NBSPs):** 2 are legitimate solo + B2B festival appearances (`KI/KI` + `Ki/Ki B2B Peggy Gou` at EDC LV; `Zedd` + `Zedd B2B Knock2` at Zedd in the Park NYC). 5 are true duplicates (`Kaskade`, `Giuseppe Ottaviani`, `Porter Robinson`, `San Holo`, `Seven Lions`).
- **Pre-existing FK orphans:** `artist_genres` (9 missing `canonical_artists`), `artist_orbit_members` (2 missing `canonical_artists`), `tour_changes` (5 missing `tour_import_batches`), `activity_log` (20 permanently erased `logged_events`). Clean (`0` orphans): `performer_claims.job_id`, `ai_calls.job_id`, `ai_calls.source_document_id`, `ingest_traces.edition_id`, `festival_import_changes.edition_change_id`.
- **`activity_log` PII leak & burst writes:** 538 `field='refs', sensitive=false` rows expose `companionIds` UUIDs (33 paired within <1s of `companions, sensitive=true`). 58 rapid update burst pairs (<500 ms) write duplicate `after_value` rows due to unlocked read-modify-write in `putEvents()`.
- **`artist_orbits` (288 KB total) is live transactional UI:** Keep in Postgres (`OrbitPill`, `OrbitSheet`, CSV upload/undo in `GenresPanel`).

---

## 3. Phased Implementation Roadmap

### P1a — Quick Wins, PII Redaction, Dead Tables, Indexes & CHECKs (PR 1 — Current)
- **SQL Migration:** `supabase/migrations/0089_p1_activity_legacy_indexes_checks.sql`
  1. Prune historical system/PII rows from `public.activity_log`: `DELETE FROM public.activity_log WHERE field IN ('refs', 'details', 'sources', 'weather', 'lineupJobId');` (~1.53 MB reclaimed, closes 538-row `companionIds` leak).
  2. Stateless SQL burst-dedupe trigger `activity_log_dedupe_burst()` (`BEFORE INSERT`, `SET search_path = public, pg_temp`) backed by partial index `activity_log_user_event_field_time_idx` — drops duplicate `action = 'update'` rows with identical `after_value` for the same `(user_id, event_id, field)` within ±2 seconds. No in-memory isolate cache is used.
  3. Add missing append-only trigger `artist_orbit_changes_append_only()` (`BEFORE UPDATE OR DELETE`, allowing `undone_at`/`undone_by` to be set once).
  4. Clear wasted `lookup_jobs.candidate` TOAST on terminal statuses (`WHERE status IN ('no_data', 'dismissed') AND candidate IS NOT NULL`).
  5. Retire dead legacy tables (`seen_sets`, `attendance`, `source_response_cache`) after updating `merge_editions()` (remove `UPDATE public.attendance`) and `canonical_artist_cleanup()` (remove `public.seen_sets` DML). Preserve `SECURITY DEFINER`, `SET search_path = public, pg_temp`, and `REVOKE ALL ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role;`.
  6. Index hygiene: drop redundant `logged_events_series_idx`; narrow `idx_tour_edition_links_edition_id` to `WHERE edition_id IS NOT NULL`; convert `logged_events` active-row indexes (`idx_logged_events_edition_id`, `logged_events_place_idx`, `logged_events_start_idx`, `logged_events_user_idx`, `logged_events_venue_idx`) to partial `WHERE deleted_at IS NULL`.
  7. Standardize countries: `logged_events` (`USA`/`US`/`United States of America` → `United States`) and `canonical_venues` (ISO-2 codes → full English names).
  8. Add 4 `CHECK` constraints (`NOT VALID` → `VALIDATE CONSTRAINT`): `event_editions_date_order_check`, `logged_events_date_order_check`, `logged_events_rating_check`, `performances_confidence_check`.
- **Code Changes:**
  - `src/server/events/activityLog.ts`: add `details`, `sources`, `refs`, `weather`, `lineupJobId` to `IGNORED_FIELDS`; emit compact symmetric `_delta: 1` payloads for `field = 'seen'`; support undo verification on both `_delta: 1` and legacy/SQL full-array `seen` rows.
  - `src/server/events/undo.ts`: invert `_delta: 1` `seen` payloads cleanly without overwriting concurrent edits to untouched acts; preserve full-array undo for rows emitted by SQL `canonical_*_artist_change` RPCs.
  - `src/components/EventDetail.tsx`: serialize `sendPatch` calls per event via a promise-chain ref (`patchChainRef`) to prevent client-side overlapping PATCH races.
  - `src/server/lineup/store/supabaseStore.ts`: normalize `country` via `normalizeCountryDisplay()` in `eventToRow()`; retire Postgres `source_response_cache` queries (keep `FileLineupStore`'s local cache for unit tests).
- **Verification Gates:** Unit tests for `_delta: 1` & full-array `seen` undo (`tests/activityLog.test.ts`, `tests/undo.test.ts`), static SQL verification (`tests/migration0089.test.ts`), `npm run typecheck --silent`, `npm run lint --silent`, `npm test --silent`.
- **Rollback:** Full R2 backup `supabase/stubsets-public-2026-12-25T00-08-38Z.dump` already verified; constraints/triggers are instantly droppable; `attendance`/`seen_sets` hold 0 rows.

### P1b — Shared Organizations Extraction & `entities*` Retirement (PR 2)
- Create `public.organizations` (copying the 8 `entities WHERE kind='organization'` rows with preserved UUIDs).
- Update `festival_import_changes_table_name_check` to allow `'organizations'` while keeping `'entities'` for historical rows/undo.
- Repoint `brands_organization_id_fkey` to `public.organizations(id)` and update `festivalsImportRouter` + `src/server/brands/`.
- Backfill the 2 missing owner `series` rows (`White Party`, `Zedd in the Park`) into `user_entities`.
- Assert **0 `logged_events` across all users** (not just owner) point to an `entities.id` missing from `user_entities` before removing the `entities` fallback from `check_event_record_ids()`.
- Remove `p_user_id IS NULL` branches from canonical artist RPCs, drop `canonical_json_entity()`, and drop `entity_aliases`, `entity_links`, `entity_history`, `entities`.

### P2.0 — Early Egress Win: Slim `listEvents()` Projection (PR 3)
- Drop heavy unused `details`/`sources`/`captured`/`input` blobs from the `GET /api/events` list query (sending only lightweight `details_status`, `candidate_count`, and `has_edition_candidates` summary needed by `EventsHome`/`FillGaps`).
- **Expected payoff:** ~450–500 KB egress saved per `GET /api/events` load with minimal risk.
- **Rollback:** Revert projection back to full `logged_events` columns.

### P2.1 — Offload `source_documents.body` to R2
- Add nullable `r2_key text`, `byte_size integer` to `source_documents`; allow `body` to be `NULL` while retaining `content_hash`, `url`, `fetched_at`.
- Add `withR2DocumentStorage(store, bucket)` (`source-docs/{id}.txt` prefix in `PORTRAITS_BUCKET`).
- Deterministic backfill uploads 306 existing rows, verifies `sha256 == content_hash`, nulls `body` (keep nullable column for 1 release).
- **Rollback:** `body` remains fallback whenever `r2_key IS NULL`.

### P2.2 — Normalize `logged_events.seen` → `logged_event_sets`
- Create `public.logged_event_sets` with RLS `own_rows` (`auth.uid() = user_id`) and **two partial unique indexes**:
  - `UNIQUE (logged_event_id, artist_key, COALESCE(lower(btrim(set_qualifier)), '')) WHERE slot_id IS NULL`
  - `UNIQUE (logged_event_id, slot_id, artist_key) WHERE slot_id IS NOT NULL`
- Backfill cleans the 5 duplicate pairs while preserving both legitimate solo + B2B festival appearances.
- **Step A (Dual-write + embedded read):** `listEvents()` embeds `logged_event_sets` (+0 subrequests). Explicitly update **all 5 SQL RPCs** before Step B: `canonical_artist_state()`, `canonical_artist_write()`, `seen_act_names()`, `canonical_community_counts()`, and `canonical_artist_cleanup()`.
- **Step B (Follow-up PR):** Drop `logged_events.seen` JSONB after live parity verification.
- **Rollback:** During Step A, flip reader switch back to `logged_events.seen`.

### P2.3 — Persist Structured Set Times on `performances`
- Add `schedule jsonb NOT NULL DEFAULT '[]'::jsonb` (`{ day?, stage?, startTime?, endTime? }[]`), keeping `days date[]` and `stages text[]` synced.
- Backfill from the 11,330 `performer_claims` rows with `start_time`/`end_time`.
- Update `merge.ts`, `supabaseStore.ts`, `EventDetail.tsx`, and `CanonicalArchive.tsx`.

### P2.4 — Missing FKs & Orphan Cleanup (`0093a` only; `0093b` dropped)
- Clean orphans: 9 `artist_genres`, 2 `artist_orbit_members`, 5 `tour_changes` (`import_batch_id = NULL`).
- Convert `festival_import_changes.edition_change_id` → `uuid` (FK to `edition_changes(id)`).
- Add missing FKs: `artist_genres(artist_key)`, `artist_orbit_members(artist_key)`, `performer_claims(job_id)`, `tour_changes(import_batch_id)`.
- **Explicit decision:** Keep `activity_log.event_id` as a **soft reference (no FK)** so permanently erased events retain their grouped change history in `LogView.tsx`.
- **Explicit decision:** Drop `0093b` (full `text → uuid` PK rewrite across 15+ tables/20+ RPCs) — not worth the lock/migration risk at 45 MB total DB size.

### P3 — Trimmed High-Signal Consolidation (Explicit Scope)

At ~45 MB total DB size, P3 is intentionally trimmed to high-signal items:

#### Completed
1. **P2 wrap-up (`0098`):** Removed `withFullEventsFallback` (all readers on `logged_events_full`), confirmed `logged_event_sets_event_pos_idx` leading index, fixed `overrides` Undo bug (`IGNORED_FIELDS` + prune bogus `{}` rows + auto-sync `overrides` on linked field undo). *Note:* `source_documents.body` waits for the automatic 30-min R2 cron (`80/306` drained, `226` remaining as of `2026-12-25`, ~11–12h to finish at 10 docs/tick).
2. **P3.7 — Hybrid canonical read layer (`0098`):** Added `SECURITY INVOKER` `get_member_events_bundle(p_user_id uuid default null)` returning slim `logged_events` + grouped `logged_event_sets` + `event_editions` headers (with `event_series` + `brands`) + `canonical_venues.default_format` + tour siblings + lineup facts + active jobs (no `candidate` JSONB). Granted `SELECT`-only + `members_read` RLS policy on `public.brands` to `authenticated`. Cut `GET /api/events` from 6–7 subrequests to **1** (`42.1 ms` / `320.8 KB`) while keeping display title, override precedence, and `Day N` clustering in shared TypeScript (`inherit.ts` / `series.ts`).
3. **P3.6 — Genre hierarchy cleanup (`0098` + `0099`):** Folded `genre_umbrellas` into `genre_relations (type = 'umbrella')`, updated `genre_vocabulary_images` / `genre_vocabulary_write`, wired cycle-safe `deriveMacroParent()` into `genreResolver.groupOf()`, removed legacy fallback/writes in `supabaseStore.ts`, and dropped `public.genre_umbrellas` and `public.genres.parent` in `0099`.

#### Deferred / Won't Do (Low ROI at ~45 MB)
- **P3.2 — Dedicated `user_people` + `logged_event_people`:** Skipped / deferred after live audit showed `user_entities*` still backs **`767` active non-`person` rows across `6` users** (`artist=398`, `venue=230`, `place=85`, `series=35`, `label=19`; `user_entity_aliases=79`, `user_entity_links=268`, `user_entity_history=525`) vs. only **`19` `person` rows for `1` user**. Because `user_entities*` cannot be retired, adding 3 tables and splitting Manage/Vault/Undo paths adds more complexity than it removes.
- **P3.1 — Split `event_research_state` (1:1):** Defer until background research tuple churn becomes measurable.
- **P3.3 — Array-FK join tables:** Defer `brand_organizations`, `brand_artists`, dropping `event_series.artist_keys[]` and `brands.organization_id`.
- **P3.4 — Immutable `uuid` surrogate PKs** on `canonical_artists`, `event_series`, `canonical_venues`, `genres`.
- **P3.5 — Consolidate 10 audit tables → 2.**

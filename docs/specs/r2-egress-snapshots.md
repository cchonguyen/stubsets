# R2 Egress Snapshots & Blob Offload (Parked Spec)

**Status:** Parked (2026-12-22) — design ready for incremental implementation if Supabase Free egress (5 GB/month) or DB storage (500 MB) warrants further reduction after monitoring the post-PR-#1737 baseline.

## Context & Goal

StubSets runs strictly on **Cloudflare Workers Free** (45 subrequests, ~10 ms CPU/request) and **Supabase Free** (5 GB/month uncached PostgREST egress, 500 MB Postgres storage). Cloudflare R2 provides **10 GB storage, 1M writes/month, 10M reads/month, and \$0 egress** on its Free tier.

As of PR #1737 (Slices `80.7`–`80.10`), `source_response_cache` already runs on R2 under the private `source-cache/` prefix. This spec defines four additional, independent workstreams that move read-heavy shared payloads and large blobs off Supabase PostgREST onto R2, while keeping transactional and personal tables (`logged_events`, `user_entities`, `user_entity_*`, `email_imports`, `lookup_jobs`, `members`) in Postgres.

## Shared Invariants (All Workstreams)

1. **Private R2 prefixes only:** Never expose `snapshots/*`, `share-pages/*`, `source-cache/*`, or `source-docs/*` via a public R2 custom domain (if a public domain is ever attached to `stubsets-portraits`, block every prefix other than `artists/*` via Cloudflare WAF, or place private objects in a separate private R2 bucket).
2. **Never store personal or vault-decrypted data in shared snapshots:** Every `snapshots/*` object contains **only** shared catalog/reference data — zero member IDs, zero companions, zero personal notes, ratings, prices, or attendance.
3. **Graceful fallback:** If R2 is unbound (local Node dev / `FileLineupStore`) or an R2 read fails, transparently fall back to the existing store query. Never fail a user request because of an R2 miss.
4. **Acceptable staleness:** Product direction (2026-12-22) explicitly prefers fast cached reads and low Supabase egress over second-by-second freshness on shared catalog views. Write-time invalidation handles interactive edits; TTL expiry handles background cron updates.

---

## Workstream R1 — Shared Catalog Read Snapshots (Highest Immediate ROI)

### Problem
Even with client-side `localStorage` caching, every new device, hard refresh, or cache expiry on:
- `GET /api/manage/canonical/artists` (~4,000 `canonical_artists` + portraits + performances),
- `GET /api/manage/canonical/places-and-venues` (all `event_editions` + `canonical_venues`),
- `GET /api/canon/venues/suggest` (all `canonical_venues` names)

hits Supabase PostgREST for full-table scans of shared read-only catalog data.

### Design
- **Helper:** `src/server/r2/snapshotCache.ts` wrapping `R2Bucket`:
  - `getJsonSnapshot<T>(bucket, key, now): Promise<T | null>` — reads `{ expiresAt, data }`, returns `null` if missing or expired.
  - `putJsonSnapshot(bucket, key, data, ttlMs, now): Promise<void>` — writes JSON with `expiresAt`.
  - `deleteJsonSnapshot(bucket, ...keys): Promise<void>` — best-effort invalidation.
- **Snapshot keys & TTLs:**
  - `snapshots/venue-names.json` (TTL: 60 min) — array of sorted unique venue names for `GET /api/canon/venues/suggest` (route filters `?q=` in memory via `suggestVenueNames`).
  - `snapshots/places-and-venues.json` (TTL: 30 min) — `{ places, venues }` payload for `GET /api/manage/canonical/places-and-venues`.
  - `snapshots/canonical-artists.json` (TTL: 30 min) — full `GET /api/manage/canonical/artists` payload (owner only).
- **Write-time invalidation:**
  - `snapshots/venue-names.json`: delete on `upsertVenue`, `applyVenueMerge`, `tieVenues`.
  - `snapshots/places-and-venues.json`: delete on `applyPlaceCleanup`, `applyPlaceMerge`, `applyVenueMerge`, `updateVenueFormat`, `writeEdition` (when city/region/country/venueId changes).
  - `snapshots/canonical-artists.json`: delete on canonical artist rename/merge/alias, portrait mutations (`refetch`, `spotify`, `upload`, `suppress`, `keep-small`), and artist cleanup apply.
- **Trigger to build:** Supabase Logs Explorer shows `canonical_artists`, `canonical_venues`, or `event_editions` still contributing >15 MB/day on normal usage days.

---

## Workstream R2 — Shared Genre Reference Snapshot (High Multi-User ROI)

### Problem
`GET /api/artist-genres` loads the entire shared genre vocabulary, aliases, taxonomy relations, genre map, and artist orbits from 4–5 Supabase tables on every member's cache miss, even though that reference data is identical for all members and only changes when the owner curates genres in Manage.

### Design
- **Snapshot key:** `snapshots/genre-reference.json` (TTL: 6 hours, invalidated on write).
- **Contents (shared only):** `{ vocabulary, aliases, relations, genreMap, orbits }` (zero member-specific `user_artist_genres` or personal event data).
- **Read path (`src/server/events/genreRoutes.ts`):**
  1. Read `snapshots/genre-reference.json` from R2 (on miss, query Postgres and write to R2).
  2. Query Postgres only for the member's own seen artist keys + `user_artist_genres` + `artist_genres` for those keys (`listArtistGenresByKeys`).
  3. Assemble the existing `GET /api/artist-genres` response shape unchanged (zero frontend contract change).
- **Write-time invalidation:** Delete `snapshots/genre-reference.json` inside `writeGenreVocabulary`, `writeArtistOrbits`, and genre map updates.
- **Trigger to build:** Multi-user adoption grows or `genre_*` / `artist_orbits` tables appear in top Supabase egress logs.

---

## Workstream R3 — Public Share Page HTML Cache (`/s/:code`) (Spike Protection)

### Problem
Every visit to a public `/s/:code` share URL (including social link-preview bots from iMessage, Slack, Discord, WhatsApp, and X, which often fetch a shared link 5–20× in a minute) queries Supabase for `share_links`, `logged_events`, `event_editions`, `performances`, and portraits.

### Design
- **Snapshot key:** `share-pages/<sha256(code)>.html` (TTL: 24 hours, invalidated on write).
- **Read path (`src/server/share/page.ts` / `worker/index.ts`):**
  1. On `GET /s/:code`, check R2 for `share-pages/<sha256(code)>.html`.
  2. On hit (and not expired), return HTML immediately with `Cache-Control: public, max-age=300` (0 Supabase queries).
  3. On miss, render via existing Postgres path and store in R2 (only for HTTP 200 public responses; never cache 404/private errors).
- **Write-time invalidation:** Delete `share-pages/<sha256(code)>.html` when:
  - The member updates or revokes that share link (`POST/PATCH/DELETE /api/share*`),
  - The member updates or deletes an event included in their share link (or clear the member's active share code hash).
- **Privacy note:** Only caches the already-public HTML output of `/s/:code` (which already excludes private fields and vault companions).
- **Trigger to build:** Share links are actively posted/shared or `/s/:code` traffic appears in Worker/Supabase logs.

---

## Workstream R4 — Offload `source_documents.body` to R2 (Postgres Storage & Backup Egress)

### Problem
`source_documents.body` stores full archived web page text (50–300 KB per fetched lineup/promoter page) directly in Postgres. While rarely read during normal browsing, it consumes the 500 MB Supabase Free storage limit and inflates twice-weekly `pg_dump` GitHub Actions backup egress.

### Design
- **R2 key:** `source-docs/<documentId>.txt` (immutable content; no TTL expiry — citations are permanent).
- **Schema change (dedicated migration PR):**
  - Add nullable `body_r2_key TEXT` on `source_documents` and make `body` nullable (or empty string sentinel when `body_r2_key` is set).
- **Write path (`SupabaseLineupStore.saveDocument`):**
  - When R2 is bound, write `body` to `source-docs/<id>.txt` in R2 and insert the Postgres row with `body = ''` and `body_r2_key = 'source-docs/<id>.txt'`.
- **Read path (`SupabaseLineupStore.getDocument`):**
  - If `row.body_r2_key` is set and R2 is bound, read `body` from R2; otherwise return `row.body` (seamless backward compatibility with existing rows).
- **Backfill & backup considerations:**
  - Optional one-time backfill script can migrate legacy `source_documents.body` rows to R2 and null out Postgres `body`, followed by `VACUUM FULL source_documents` if DB size is near 500 MB.
  - Because `pg_dump` will no longer include offloaded bodies, add a periodic R2 sync/backup step if full citation-body backups outside R2 are desired.
- **Trigger to build:** Supabase DB size crosses ~300 MB (60% of 500 MB Free cap) or `pg_dump` backup egress becomes a noticeable share of monthly egress.

---

## Verification & Rollout Checklist (When Unparking Any Workstream)

1. Implement one workstream per PR (keep migrations in their own PR for R4).
2. Add unit tests with a fake R2 bucket asserting:
   - Cache hit makes **0** Supabase queries on the offloaded tables.
   - Cache miss falls back cleanly to Postgres and populates R2.
   - Write-time invalidation deletes the snapshot key.
   - Zero personal fields appear in any `snapshots/*` payload.
3. Verify `npm run typecheck --silent && npm run lint --silent && npm test --silent` and harness PR gates before merging.

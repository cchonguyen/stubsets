# StubSets Unified Enrichment Pipeline

Status: **Slices 1–3 built & verified live** (2026-12-26; PRs `#1839`, `#1841`, `#1843`, `#1845`, telemetry/hotfixes `#1848`, `#1851`, `#1855`). Worker pinned to **`aws:us-east-1` (`cf-placement: remote-IAD`)**. Baseline: PR #1837 (`638740e2`).

## Alignment with Existing Codebase
- Uses canonical format keys from `src/shared/formats.ts` and extends `src/server/events/formatGuess.ts` (`guessFormat`) rather than introducing a parallel `EventFormat` union.
- Reuses `cleanSeriesName()` / `tourSuffixVariants()` from `src/server/lineup/seriesResolve.ts` and `seriesSlugFor()` from `src/server/lineup/text.ts`.
- `event_series` has columns `slug, name, kind, aliases, city, region, country, artist_keys` (no `default_format` column). Series format precedent uses `kind === 'festival'`.
- `logged_event_sets.artist_key` is `text NOT NULL` (migration `0093`), so unmatched staged performers (`artistKey === null`) render as read-only `"Unlinked"` chips in `CheckDetails.tsx` and are ignored server-side on bundle apply (zero auto-creation of `canonical_artists`).
- Multi-ID venue alias fan-out (`listVenuesByAliases`) is shipped (PR #1831).
- Cloudflare Workers placement is pinned to `"placement": { "region": "aws:us-east-1" }` (`cf-placement: remote-IAD`) so interactive `/api/*` requests stay adjacent to US East Supabase and avoid unsupported Gemini regions (e.g., `remote-HKG`). Upstream Gemini errors degrade gracefully without HTTP `500`.

## 4-Tier Cost Waterfall
1. **Tier 0 — Local Catalog & Anchor Graph (0 external subrequests, 0 Brave):**
   - `resolveArtistKey()` (punctuation-safe, ≤ 3 lookups)
   - `findSeriesByAliases()` (indexed `in('slug')` + `overlaps('aliases')`, zero full-table scans)
   - `listVenuesByAliases()` (batched, returns all matching `venue_id`s + `defaultFormat`)
   - Same-night anchor inference (`±1 day` window, borrowing ONLY `dateWindow` + `city`/`region`, never anchor venue) across `venueIds`, `artistKey`, and `seriesSlug`
   - Unique-edition short-circuit: short-circuit external search ONLY when `seriesSlug + explicit year` (and `!isAfterparty`) resolves to **exactly 1** verified (`verified` / `confirmed`) non-cancelled `event_edition` (or an exact `startDate` disambiguates to 1). If 2+ verified editions exist for that `seriesSlug + year`, emit all as `chooseOnly: true` without short-circuiting.
2. **Tier 1 — Free Structured APIs (0 Brave, 0 LLM):** Clashfinder, Ticketmaster, Setlist.fm.
3. **Tier 2 — Brave Search + Single-Pass Deep Extraction (≤ 1 Brave, existing Gemini budget).**
4. **Tier 3 — Escape Hatches (0 Brave, 0 LLM):** transient `"Search as…"` and inline `"Paste event / ticket text"`.

## Roadmap Status
- **Slice 1 (Built, PR #1839):** Tier 0 series resolution, series-based afterparty anchoring, unique-edition short-circuit, `guessFormat()` extension (`venueDefaultFormat` + `isAfterparty` guard), PostgREST 1,000-row artist truncation fix in `export-golden-eval.ts`, and `series`/`format` wiring in `goldenEval.test.ts`.
- **Slice 2 (Built, PR #1841 & #1843):** Single-pass rich extraction (`region`, `endDate`, `performers[]`, format cues), Tier 1 rich projections (including Setlist.fm `tourName`), Rule 3 structural payload signals, batched performer matching, merge-safe structured cassettes, and hint-aware ranking.
- **Slice 3 (Built & verified live, PR #1845 + hotfixes #1851 / #1855):** Unified Enrichment Card UI (`CheckDetails.tsx`), 4-state `inferredFormat` UI + server `replaceFormat` guard, toggleable `stagedPerformers` chips (`Unlinked` read-only contract), Run 1 candidate retention, ticket-paste order-date filtering, bundle-level `activity_log` telemetry, Deep search subrequest budget cap (`MAX_GEMINI_FETCHES = 4`, `runReserved()`), `aws:us-east-1` placement, and slim `GET /api/events` poll merging.
- **Slice 4 (Deferred):** Tavily `/extract` fallback for blocked pages — held behind live `fetchBlockedCount` telemetry in `details_lookup` wide-event logs.

## Slice 4 Telemetry Gate (Cold-Show Baseline)

Before choosing between **Slice 4a** (Brave LLM Context `maximum_number_of_tokens=6000` + 1 batched Gemini `details@4` call) and **manual-entry friction reduction + Slice 4b** (1-tap "Apply what we know" from Tier 0 hints + paste-a-link via Tavily `/extract`), measure **20–30 live cold shows** using zero-egress Cloudflare wide-event logs (`details_lookup` + `details_manual_rescue`) and existing `activity_log` records.

### 4 Decision Metrics
1. **Cold Resolution Rate:** `activity_log` `resolutionOrigin` apply count ÷ total cold `details_lookup` runs (`isColdLookup: true`).
2. **Manual Rescue Rate:** `details_manual_rescue` wide-event count ÷ checked cold shows (fires only on manual `PATCH /api/events/:id` setting `startDate` or `venue` after a 0-candidate `Check Details` run; never on `/details/pick` or `/details/paste`).
3. **Fetch-Wall Share of Misses:** `(fetch_blocked + shell_filtered + too_large)` ÷ total `deep` misses (`mode == "deep" && missReason != "hit"`).
4. **Deep Retries per Cold Show:** Distribution of `deepRetryAttempt > 1` on `details_lookup` runs.

### Decision Threshold
- **If Fetch-Wall Share ≥ 25–30%:** Ship **Slice 4a** (Brave LLM Context `max_tokens=6000` + single-call batched `details@4`).
- **If misses are predominantly `discovery_empty` / unindexed:** Prioritize **manual-entry friction reduction** (1-tap "Apply what we know" from Tier 0 blurb hints + **Slice 4b** paste-a-link via Tavily `/extract`).

### Ready-to-Run Queries (Read-Only)
- **Cloudflare Workers Logs filter:**
  ```text
  event == "details_lookup" || event == "details_manual_rescue"
  ```
- **Supabase `activity_log` scorecard (last 30 days):**
  ```sql
  SELECT
    COALESCE(after_value->>'resolutionOrigin', 'unknown') AS resolution_origin,
    COUNT(*) AS applies,
    COUNT(*) FILTER (WHERE after_value->'acceptedFields' ? 'date') AS with_date,
    COUNT(*) FILTER (WHERE after_value->'acceptedFields' ? 'venue') AS with_venue,
    COUNT(*) FILTER (WHERE after_value->'acceptedFields' ? 'format') AS with_format
  FROM public.activity_log
  WHERE field = 'resolutionOrigin'
    AND created_at >= now() - interval '30 days'
  GROUP BY 1
  ORDER BY applies DESC;
  ```

## Hard Invariants
- `FalseAuto === 0` across all 38 golden eval cases.
- Automated Brave test budget hard-capped at `250/month` (`.tmp/eval-brave-budget.json`, currently `25/250`).
- Zero edits to `source_documents` from snippets/pastes, never mutate `logged_events.name` / `overrides.name`, never loosen `isVerbatim`.

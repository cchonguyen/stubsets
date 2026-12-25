# StubSets Unified Enrichment Pipeline

Status: Slice 1 in progress (2026-12-25). Baseline: PR #1837 (`638740e2`).

## Alignment with Existing Codebase
- Uses canonical format keys from `src/shared/formats.ts` and extends `src/server/events/formatGuess.ts` (`guessFormat`) rather than introducing a parallel `EventFormat` union.
- Reuses `cleanSeriesName()` from `src/server/lineup/seriesResolve.ts` and `seriesSlugFor()` from `src/server/lineup/text.ts`.
- `event_series` has columns `slug, name, kind, aliases, city, region, country, artist_keys` (no `default_format` column). Series format precedent uses `kind === 'festival'`.
- Multi-ID venue alias fan-out (`listVenuesByAliases`) is already shipped (PR #1831); Slice 1 adds `defaultFormat` to the `BlurbStore` return type and leaves the 3 duplicate Red Rocks rows untouched for live post-deploy verification.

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

## Three-Slice Roadmap
- **Slice 1 (this PR):** Tier 0 series resolution, series-based afterparty anchoring, unique-edition short-circuit, `guessFormat()` extension (`venueDefaultFormat` + `isAfterparty` guard), PostgREST 1,000-row artist truncation fix in `export-golden-eval.ts`, and `series`/`format` wiring in `goldenEval.test.ts`.
- **Slice 2:** Single-pass rich extraction (`region`, `endDate`, `performers[]`, format cues), Tier 1 rich projections, Rule 3 structural payload signals, and batched performer matching. Requires restored `TICKETMASTER_API_KEY` / `SETLISTFM_API_KEY` for structured cassette coverage.
- **Slice 3:** Unified Enrichment Card UI (`CheckDetails.tsx`), Run 1 candidate retention, ticket-paste order-date filtering, and bundle-level `activity_log` telemetry.

## Hard Invariants
- `FalseAuto === 0` across all 38 golden eval cases.
- Automated Brave test budget hard-capped at `250/month` (`.tmp/eval-brave-budget.json`, currently `25/250`).
- Zero edits to `source_documents` from snippets/pastes, never mutate `logged_events.name` / `overrides.name`, never loosen `isVerbatim`.

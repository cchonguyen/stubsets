# Stage 1 Fetch Consistency, Consolidation & Rule Hardening

**Status:** Approved / Ready to implement (2026-12-29).
**Related docs:** [01-two-stages.md](../architecture/01-two-stages.md), [02-stage-1-capture-and-details.md](../architecture/02-stage-1-capture-and-details.md), [unified-enrichment-pipeline.md](unified-enrichment-pipeline.md), [free-tier-budgets.md](../../.agents/rules/free-tier-budgets.md).
**Migrations required:** None (code, types, tests, and readouts only).

---

## 1. Problem Statement & Audit Findings

Stage 1 event capture and detail lookup evolved across several waves (v1 finders + `placeFromPage` → queued research → Rung 4 `runReaderPage` → Stage 4b `runDeepSearch` → Phase 1 blurb/relevance overhaul). Because each wave fixed issues locally in the newest layer, older layers drifted out of sync and duplicated cross-cutting concerns.

A live production audit of `"carly rae jepsen bill graham"` (`e082f743-d9a2-4579-96a8-6a2aface17cd`) exposed five compounding gaps:

1. **Divergent background commit logic (patched in PR #1878, still duplicated across consumers):** `runDeepSearch` re-read before committing, while `runQueuedResearch` and `runReaderPage` originally wrote from stale pre-fetch snapshots and all three bypassed `putEventUnlinked` (burning 5 extra PostgREST entity-table reads on `choose`/`none` saves).
2. **Random candidate UUIDs per run:** `details.ts`, `detailsGemini.ts`, and `pasteEventText.ts` generate `randomUUID()` for every candidate, so identical findings across two runs invalidate in-flight `Apply` clicks (`400 "That suggestion is no longer available."`).
3. **Discovered canonical URLs are treated as dumb text:** Brave returned `https://www.setlist.fm/setlist/carly-rae-jepsen/2019/bill-graham-civic-auditorium-san-francisco-ca-1b917940.html`, which embeds the exact setlist.fm API ID (`1b917940`), yet nothing hydrated it via the setlist.fm API into a structured `venue` + `city` + `region` + `country` + `tourName` result.
4. **Strict v1 token matching in `placeFromPage`:** `placeFromPage` requires *every* word of `eventName` to appear inside schema.org `Event.name` or `performer` alone. When a user types `"<artist> <venue>"` without `"at"`, JSON-LD pages that put the artist in `Event.name` and the venue in `Event.location.name` are discarded.
5. **Unranked, non-deduplicated URL loop in `addPlaces`:** `addPlaces` walks raw Brave URLs in order with a 3-page cap, spending all 3 fetches on a review page plus duplicate subdomains of the same host, never reaching canonical event/setlist URLs even though `isEventDomain` and `scoreBraveResult` already exist for Deep Search.

---

## 2. Core Invariants (Non-Negotiable)

All changes in this spec strictly preserve StubSets' core rules:
- **Never invent data & verbatim citations:** Every stored field must come from a structured API response, verified schema.org JSON-LD on a fetched page, or a verbatim-checked reader quote. `isVerbatim` is untouched; `FalseAuto === 0` in `npm run eval:golden` is mandatory on every slice.
- **Your word wins:** Background jobs never overwrite typed fields, manual checks, picks, dismissals, or personal fields (`notes`, `rating`, `seen`, `companions`).
- **Dual free-tier budget (Workers Free 45-subrequest / ~10 ms CPU + Supabase Free 5 GB/mo egress):** Net subrequests and PostgREST `bytesRead` must be **equal or lower** than today. No new DB tables, no extra telemetry rows, no full-table scans.
- **Source respect & no hardcoded lists:** All external calls use the shared rate-limited fetcher (respecting setlist.fm / MusicBrainz pacing and `refused_hosts`). AXS is never fetched. No hardcoded festival, venue, artist, or regional domain lists (`ARCHITECTURE.md` Invariant #8). Setlist.fm song lists (`sets`) are stripped immediately per setlist.fm terms.

---

## 3. Target Architecture & Schema Updates

### Pillar 1: Shared Background Commit Primitive + Deterministic Candidate IDs

**Files:** New `src/server/events/backgroundCommit.ts`, new `src/server/events/candidateId.ts` (or exported from `backgroundCommit.ts`), used by `details.ts`, `detailsGemini.ts`, `deepSearch.ts`, `backfillResearch.ts`, and `pasteEventText.ts`.

#### 1.1 `commitBackgroundEventUpdate`
```ts
export interface BackgroundCommitResult {
  outcome: 'written' | 'aborted_deleted' | 'aborted_stale';
  event: LoggedEvent | null;
  unlinked: boolean;
}

export async function commitBackgroundEventUpdate(
  store: Pick<LineupStore, 'getEvent' | 'putEvent'>,
  eventId: string,
  opts: {
    stillWanted: (latest: LoggedEvent) => boolean;
    buildNext: (latest: LoggedEvent) => LoggedEvent;
  },
): Promise<BackgroundCommitResult>
```
- **Guaranteed behavior in one place:**
  1. Executes the final `store.getEvent(eventId)` re-read + `putEventUnlinked` write inside **`runReserved()`** so `choose`/`none` commits finishing near the 41-call ordinary ceiling never throw `BudgetExhausted` on commit. Writes where `needsEntityRelink(latest, next) === true` still rely on ordinary headroom (`remaining >= 8`), falling back to `putEventUnlinked` if budget is below `RELINK_SAVE_MIN_BUDGET` (11).
  2. Returns `{ outcome: 'aborted_deleted', event: null, unlinked: false }` if `!latest`.
  3. Returns `{ outcome: 'aborted_stale', event: null, unlinked: false }` if `!opts.stillWanted(latest)`.
  4. Calls `opts.buildNext(latest)` against the **fresh** `latest` snapshot so concurrent edits to `notes`, `rating`, `seen`, `companions`, etc. are always preserved. (`runReaderPage` never bumps `details.checkedAt` on partial fills so queued Page 1 cannot self-abort queued Page 2.)
  5. Writes via `needsEntityRelink(latest, next) ? store.putEvent(next) : putEventUnlinked(store, next)` (within budget headroom) and returns `unlinked: boolean` for telemetry.
- **Exact `stillWanted(latest)` matrix across all 4 background consumers** (given initial pre-fetch snapshot `initial`):

| Consumer | `stillWanted(latest)` condition | Explicitly aborts when |
| --- | --- | --- |
| `runQueuedResearch` | `latest.details.status === 'pending' && latest.details.checkedAt === initial.details.checkedAt` | Deleted, user picked (`resolved`/`matched`), dismissed (`none`), or a newer interactive check completed (`checkedAt` or `status` changed) |
| `backfillResearch` | Calls `runQueuedResearch` (inherits exact same guard) | Same as `runQueuedResearch` |
| `runReaderPage` | `rung4Wanted(latest) && latest.details.checkedAt === initial.details.checkedAt && latest.details.status === initial.details.status` | Deleted, venue+city already filled, user picked/dismissed (`status` changed), or a newer interactive check ran (`checkedAt` changed) |
| `runDeepSearch` | `deepSearchWanted(latest) && latest.details.checkedAt === initial.details.checkedAt && latest.details.status === initial.details.status` | Deleted, user picked/dismissed (`status` changed), `deepSearchedAt` already stamped, or a newer interactive check ran (`checkedAt` changed) |

- **Real `linkingStore` verification:** Unit tests for `commitBackgroundEventUpdate` MUST run against a real `withEntityLinks(...)`-wrapped store (not just a bare mock) to assert that `putEventUnlinked` actually skips the 4–5 entity-table reads (`user_entities`, `user_entity_aliases`, `user_entity_links`, `artist_aliases`, `organizations`).

#### 1.2 Stable Deterministic `candidateId()` Helper
- Route **all** candidate builders (`details.ts`, `detailsGemini.ts`, `pasteEventText.ts`) through one shared `candidateId(input)` helper producing `cand:<sha256-16hex>`.
- **Stability rule:** Do **not** hash mutable `venue`/`city` or unstable `sources[0]` order when hydration or JSON-LD fills them on re-runs. Compute the canonical key strictly as:
  1. If `editionId` is set: `edition:${editionId}`
  2. Else: `(startDate ?? '', primaryKey)` where `primaryKey` is selected by **source priority** (canonical structured API URL — `ticketmaster` / `setlistfm` / `clashfinder` — else first `discovered` URL), normalizing `www.`/`m.` host prefixes, stripping `#fragment`, and stripping **only tracking query params** (`utm_*`, `fbclid`, `gclid`, `ref`, `mc_*`) while preserving event-identifying query params (`?id=`, `?g=`, etc.). Falls back to `normalizeName(venue ?? '') || normalizeName(name ?? '')` only when no source URL exists (e.g. pasted text).
  3. Deduplicate any accidental hash collision within a single `details.candidates` list using a deterministic `-2`, `-3` suffix.
- **Effect:** Identical findings across queued vs. manual runs, or when a second URL is merged into an existing candidate, produce the same stable ID while `pickCandidate`'s existence check stays strict.

---

### Pillar 2: Canonical URL-to-Structured-Source Hydrator

**Files:** `src/server/lineup/adapters/setlistfm.ts` (`setlistfmById`), `src/server/events/urlHydrate.ts`, wired in `src/server/events/details.ts` between Brave discovery (`discovered`) and `addPlaces`.

- **Scope & entry point (v1):**
  - Inspects `discovered` source URLs already attached to date-bearing candidates returned by Brave.
  - **Out of scope for v1:** Inspecting raw undated Brave URLs whose snippet lacked a parseable date (kept out of v1 to avoid speculative API calls on unconfirmed web hits; can be revisited later if telemetry warrants it).
  - Runs only when a candidate is missing `venue` or `city` (or has only `discovered` snippet sources) and `SETLISTFM_API_KEY` is configured.
- **Provider v1: `setlist.fm`:**
  - Matches `^https?://(?:(?:www|m)\.)?setlist\.fm/setlist/[^/]+/\d{4}/[^/?#]+-([0-9a-f]{6,12})\.html(?:[?#]|$)` (covers desktop `www.`, bare, and mobile `m.` URLs).
  - Deduplicates by extracted setlist ID before calling the API.
  - Calls `GET https://api.setlist.fm/rest/1.0/setlist/{id}` via the shared rate-limited `fetcher` with **`maxRetries: 0`** (overriding `api.setlist.fm`'s default 2 retries so a transient 429/5xx never burns extra subrequests).
  - **Per-hydration budget guard:** Checks `remaining >= 8` *before each individual hydration* (preserving the 4-call reserve + headroom for post-resolution batching), capped at **at most 2 hydrations per research run**.
- **Strict verification, `FalseAuto === 0`, & compliance:**
  - Verifies the returned setlist's date matches the candidate's `startDate` (or falls within `searchWindow` when dated) and passes `matchesTypedEvent` (Pillar 3).
  - **`FalseAuto === 0` rule:** Hydrated candidates MUST retain `chooseOnly: true` whenever the source candidate was `chooseOnly` **or** the query has no explicit full `startDate` (`!q.startDate`) — ensuring a single Brave-discovered `setlist.fm` URL on a year-only multi-night query (e.g. `"Illenium Red Rocks 2023"`) or undated query always stays `chooseOnly: true`.
  - **Zero extra DB calls:** Populates raw `performers[]` (never `stagedPerformers`) so artist key resolution reuses `details.ts`'s existing single post-resolution batch lookup.
  - **Compliance & normalization:** Strips `sets` / song lists immediately upon parsing (never stored in candidates, traces, or logs, per setlist.fm terms). Normalizes `city` / `region` through `cityLabel` / `splitEventCity` so double-state bugs like `"Denver, CO, CO"` cannot recur.
  - Records attempted/hydrated URLs in a `Set<string>` passed to `addPlaces` so `addPlaces` never wastes an HTML fetch on an already-hydrated or already-attempted URL.

---

### Pillar 3: Unified Event Matcher (`matchesTypedEvent`) & URL Ranker (`rankDiscoveredUrls`)

**Files:** `src/server/events/match.ts` (new shared module) + `src/server/events/place.ts` + `src/server/events/details.ts` + `src/server/events/detailsGemini.ts`.

#### 3.1 Unified Matcher (`matchesTypedEvent`)
- Replaces the diverging token-check logic in `placeFromPage` and `eventsFromPage`, with full parity with `matchesEventRelevance` (`src/server/lineup/search.ts`).
- Accepts `(query: { name: string; artistName?: string; isAfterparty?: boolean }, candidate: { names: string[]; venue?: string; city?: string })`:
  - **Normalization & recall parity:**
    - Strips generic event stopwords (same set as `matchesEventRelevance`) **plus** explicit weekend/day edition tokens (`w1`, `w2`, `wknd`, `weekend 1`, `day 1`, `day 2`, `night 1`) when not present in the candidate's title.
    - Expands common metro/city abbreviations **one-way only** (`query token -> expanded city`, never `los angeles -> la`) and applies them **strictly against `candidate.city`** (never `candidate.names` or `candidate.venue`): `sf -> san francisco`, `la -> los angeles`, `nyc -> new york`, `dc -> washington, dc` (matching Washington, DC / District of Columbia, never Washington state), `chi -> chicago`, `atl -> atlanta`, `vegas -> las vegas`.
    - Supports adjacent compound-word matching (`afterparty` ↔ `after party`).
    - **Afterparty / leading-artist parity:** When `query.isAfterparty` is true and `query.artistName` is provided (e.g. `"Seven Lions red rocks after party"` at Gothic Theatre), matches `query.artistName` against `candidate.names` without requiring the anchor venue (`"red rocks"`) to appear in the afterparty venue's JSON-LD.
  - **Rule A (Full coverage for non-afterparty queries):** Every remaining non-stopword token from `query.name` must appear in the combined normalized haystack `[...names, venue, city]` (after abbreviation expansion).
  - **Rule B (Anti-false-positive anchor):** At least one non-stopword token from `query.name` (or `query.artistName` when present) must match `candidate.names` (`Event.name` or `performer`) — a venue-only match for a different artist on the same date is **always rejected**.

#### 3.2 Unified Discovered URL Ranker (`rankDiscoveredUrls`)
- Shared by `addPlaces` (`details.ts`) and `geminiReader` (`detailsGemini.ts`).
- Accepts optional Brave snippet fields (`{ url, title?, description? }`) plus `{ query, skipUrls?, refusedHosts? }`, preserving **all PR #1859 Deep Search behaviors**:
  - `isAfterparty` boost, `findDates` boost, reseller demotion, `isEventDomain` boost, and `triedUrls` / `skipUrls` exclusion.
- **Exact execution order (Rank BEFORE deduplication):**
  1. **Filter:** Drop AXS (`/(^|\.)axs\.com$/`), refused hosts, and `skipUrls` (including URLs already attempted/hydrated by `urlHydrate` or prior Deep Search passes).
  2. **Rank:** Score every remaining URL using the unified scorer (combining `isEventDomain`, snippet `isAfterparty` / `findDates` boosts when snippet text is present, and reseller/review demotion — with **no hardcoded regional domain lists** per `ARCHITECTURE.md` Invariant #8).
  3. **Root-domain deduplicate:** Walk the **already-ranked** list and keep at most `maxPerRootDomain` URLs per registrable root domain (default `1` for `addPlaces`, `2` for `geminiReader` so Deep Search does not drop a second distinct event page on the same global platform), using an explicit compact 2-level ccTLD list (`co.uk`, `org.uk`, `com.au`, `net.au`, `co.nz`, `co.jp`, `com.br`, `com.mx`, `co.za`, `com.sg`, `co.kr`) so UK/AU/NZ event platforms never collapse into a single `co.uk` / `com.au` slot.

---

### Pillar 4: Explicit Candidate Trust Tier, Unified Provenance & UI Contract

**Files:** `src/shared/candidateProvenance.ts` (new pure zero-Node-import shared module), `src/server/events/types.ts`, `src/server/events/details.ts`, `src/server/events/place.ts`, `src/components/CheckDetails.tsx`, `src/components/EventDetail.tsx`, `src/services/lineupApi.ts`.

- **Distinguish verified JSON-LD from raw Brave snippets on `DetailCandidate.sources`:**
  - Widen `DetailCandidate['sources'][number]['readBy']` from `'gemini'` to `'gemini' | 'schema_ld'`.
  - `eventsFromPage` and `placeFromPage` stamp `readBy: 'schema_ld'` on the source entry they attach. Raw Brave snippet sources keep `readBy: undefined`.
- **Close the `schema_ld` auto-apply loophole:**
  - Explicit `CandidateTier`:
    ```ts
    export type CandidateTier =
      | 'canon'          // Tier 0 verified/confirmed catalog edition
      | 'structured_api' // Ticketmaster, setlist.fm (direct or URL-hydrated), Clashfinder
      | 'schema_ld'      // Verified schema.org JSON-LD where startDate itself has readBy: 'schema_ld'
      | 'ai_page'        // Guarded reader on a fetched full page (readBy: 'gemini', verbatim checked)
      | 'snippet'        // Brave snippet (including snippet startDate + schema_ld venue from addPlaces)
      | 'pasted';        // User-pasted text
    ```
  - Auto-apply eligibility requires `tier === 'canon' || tier === 'structured_api' || tier === 'schema_ld'` **and** `!c.chooseOnly`. A candidate whose `startDate` came from an unverified Brave snippet (`!readBy`) and only got `venue`/`city` from `addPlaces` (`readBy: 'schema_ld'`) is classified as `'snippet'` (never auto-applied as `schema_ld` unless the event already has a matching typed full `startDate`).
- **One unified provenance helper (`src/shared/candidateProvenance.ts`):**
  - Pure zero-Node-import module usable by both server (`details.ts`) and browser (`CheckDetails.tsx`).
  - Exports `CandidateTier` and `candidateProvenance(c)` returning `{ tier: CandidateTier; label: string; resolutionOrigin: ResolutionOrigin }` so `candidateProvenanceLabel` and `mapResolutionOrigin` in `CheckDetails.tsx` stay permanently in sync instead of maintaining 3 parallel enums.
- **Clear client candidate cache on stale 400:**
  - Export `clearRetainedCandidates(eventId)` from `CheckDetails.tsx` and invoke it in `EventDetail.tsx` whenever a `pick` fails with a stale-candidate 400 before calling `load()`, ensuring stale candidates in `retainedCandidatesByKey` cannot flash back during reload. (`CanonicalArchive.tsx` does not pass `eventId` to `<CheckDetails>`, so `retainedCandidatesByKey` is never populated there.)
- **UI Mutation Contract:**
  - `EventDetail.tsx` and `CanonicalArchive.tsx` inline error + `pickBusy` wiring was completed in PR #1878; this spec adds the `clearRetainedCandidates(eventId)` hook and regression tests verifying both surfaces stay aligned.

---

### Pillar 5: Explicit Non-Goals (Preventing Heuristic Toggling)

- **Do NOT add fuzzy venue-suffix stripping** (splitting `q.name` by partial `canonical_venues` aliases to run extra `setlistfm` searches). Partial venue matching risks splitting real artist/tour names and adds extra API calls. Pillars 2 and 3 solve `"<unknown artist> <venue>"` deterministically without title-stripping.
- **Do NOT add automatic AI fallback on every `choose` result.** Keep Gemini opt-in (`Deep search with AI`) or bounded by existing Rung 4 / Stage 4b rules.
- **Do NOT add new DB tables or migrations** for Stage 1 telemetry.

---

## 4. Telemetry Plan (Zero Added DB Writes)

All new observability piggybacks on the existing 1-row-per-run `ingest_traces` write, `DetailsLookupDiagnostics`, and `activity_log` resolution telemetry:

| Signal | Where recorded | Payload (no PII / no page text) | Purpose |
| --- | --- | --- | --- |
| `url_hydrate` | `ingest_traces.steps` | `{ provider, attempted, hydrated, skippedBudget, ms }` | Measures canonical URL hydration hit rate & latency |
| `place_from_page` | `ingest_traces.steps` | `{ pagesFetched, resolvedFields, dedupedHosts, skippedHydrated, ms }` | Measures `addPlaces` effectiveness & duplicate-subdomain savings |
| `bg_commit` | `ingest_traces.steps` | `{ consumer, outcome, unlinked }` | Confirms race aborts (`aborted_stale`) and `putEventUnlinked` usage |
| `Search trace` UI | `DetailsLookupDiagnostics` | Add `hydratedCount`, `placePagesFetched`, `placeFieldsResolved` | Lets owner inspect a single lookup immediately in `CheckDetails` |
| 30-day owner readout | `finderReadout.ts` (Manage) | Rollups for hydration hit %, `addPlaces` hit %, stale aborts, median subrequests | Longitudinal view of Stage 1 health |
| User acceptance | `activity_log` (existing) | `resolutionOrigin`, `acceptedFields` (`date` + `venue` + `region`) | Measures real-world complete-match rate |

---

## 5. Testing & CI Rule Hardening (4 Layers)

1. **Mandatory existing gate on every slice:**
   - `npm run eval:golden` (`FalseAuto === 0`) is required alongside `npm run typecheck --silent && npm run lint --silent && npm test --silent` on every slice.
2. **Unit & Contract Tests:**
   - `commitBackgroundEventUpdate` tested against a **real `withEntityLinks(...)`-wrapped store**: verifies `runReserved()` usage, `aborted_stale` / `aborted_deleted`, concurrent personal-edit preservation, and `0` entity-table reads when `!needsEntityRelink`.
   - `candidateId()`: verifies stability across pre/post-hydration and pre/post-`addPlaces` states across `details.ts`, `detailsGemini.ts`, and `pasteEventText.ts`.
   - `matchesTypedEvent`: tests `"artist venue"` without `"at"`, weekend tokens (`w1`, `day 2`), city abbreviations (`sf`, `la`, `nyc`), `isAfterparty` + `artistName` parity, and negative venue-only traps.
   - `rankDiscoveredUrls` + `urlHydrate`: tests rank-before-dedupe order, 2-level ccTLDs (`.co.uk`, `.com.au`), AXS/refused-host exclusion, `maxRetries: 0`, `remaining >= 8` guard, `chooseOnly` preservation, `sets` stripping, and double-state normalization (`"Denver, CO"` never `"Denver, CO, CO"`).
3. **Offline Companion Golden Corpus (`tests/stage1GoldenCorpus.test.ts`):**
   - Complements `npm run eval:golden` with deterministic mocked-HTML + `setlist.fm`-hydration end-to-end fixtures, seeded with:
     - `"carly rae jepsen bill graham"` (undated, unknown artist, Brave `setlist.fm` + JSON-LD)
     - `"carly rae jepsen sf"` (city abbreviation expansion)
     - `"Seven Lions red rocks after party"` (afterparty at Gothic Theatre — must not be rejected by Rule A)
     - `"Illenium Red Rocks 2023"` (multi-night / weekend disambiguation)
     - `.co.uk` / subdomain dedupe / AXS exclusion / wrong-artist-same-venue negative trap cases
   - **Team rule:** Every future production search miss adds a fixture to this corpus *before* fixing.
4. **Static Architectural Ratchets & Real-Store Budget Ceilings:**
   - Static ratchet in `tests/egressReduction.test.ts` (or `tests/stage1Hardening.test.ts`): forbid **both** direct `store.putEvent(` and direct `putEventUnlinked(` inside all 4 background consumer paths (`runQueuedResearch`, `backfillResearch`, `runReaderPage`, `runDeepSearch`) — all commits must go through `commitBackgroundEventUpdate`. (Extract `runQueuedResearch` into `backgroundCommit.ts` or `queuedResearch.ts` if needed so `details.ts` does not bloat further.)
   - Static ratchet: `addPlaces` must call `rankDiscoveredUrls` rather than iterating raw `c.sources`.
   - Real-store budget test (`fakeSupabase.ts`): assert `runQueuedResearch`, `runReaderPage`, and `runDeepSearch` stay well below the 45-subrequest Worker cap, respect `bytesRead` ceilings, and make **0 entity-table reads** on `choose`/`none` outcomes.

---

## 6. Effectiveness & Non-Regression Gates (7–14 Day Post-Deploy Check)

Compare `ingest_traces` and `activity_log` before vs. after rollout:

| KPI | Target (Effective) | Regression Tripwire |
| --- | --- | --- |
| **Complete-match rate** (`acceptedFields` has `date` + `venue`, plus `region` when applicable) | Measurably higher on `choose`/`matched` runs | Any drop in accuracy or rise in wrong-venue overrides |
| **AI / Deep Search fallback rate** (`ai_calls` per 100 events) | Lower (more events solved deterministically in code) | Any increase in `ai_calls` per 100 events |
| **Median & p95 subrequests / run** (`ingest_traces.subrequests`) | Flat or lower (1 setlist.fm API call replaces up to 3 HTML fetches; `putEventUnlinked` saves 5 DB reads) | Any run reaching ≥ 38 of 45 subrequests |
| **Median Stage 1 latency** (`ingest_traces.steps` duration) | Flat or lower (fewer 8 s HTML timeouts in `addPlaces`) | p50 or p95 latency increase > 15% (with minimum sample floor **`n >= 20`**) |
| **Stale-pick 400s** | Drops to ~0; `bg_commit` `aborted_stale` safely absorbs races | Any spike in `400 "no longer available"` |

---

## 7. Proposed Implementation Slices (Once Approved)

Every slice runs `npm run typecheck --silent && npm run lint --silent && npm test --silent && npm run eval:golden`.

1. **Slice 86.1 (Core): Shared `commitBackgroundEventUpdate` (`runReserved` + `stillWanted` matrix) + deterministic `candidateId()` + static write-path ratchet.**
   - Target files: `docs/specs/stage1-fetch-consistency-and-hardening.md`, `src/server/events/backgroundCommit.ts`, `src/server/events/details.ts`, `src/server/events/detailsGemini.ts`, `src/server/events/deepSearch.ts`, `src/server/events/backfillResearch.ts`, `src/server/events/pasteEventText.ts`, `tests/queuedResearch.test.ts`.
2. **Slice 86.2 (Core): Unified `matchesTypedEvent` + `rankDiscoveredUrls` (rank-before-dedupe, 2-level ccTLDs, PR #1859 parity) + `placeFromPage` / `addPlaces` wiring.**
   - Target files: `src/server/events/match.ts`, `src/server/events/place.ts`, `src/server/events/details.ts`, `src/server/events/detailsGemini.ts`, `tests/phase1SearchOverhaul.test.ts`.
3. **Slice 86.3 (Core + UI): Canonical `setlist.fm` URL hydrator (`maxRetries: 0`, `remaining >= 8`, `!q.startDate` `chooseOnly` guard, `sets` stripped) + `readBy: 'schema_ld'` + pure `src/shared/candidateProvenance.ts` + `clearRetainedCandidates` on stale 400.**
   - Target files: `src/shared/candidateProvenance.ts`, `src/server/lineup/adapters/setlistfm.ts`, `src/server/events/urlHydrate.ts`, `src/server/events/details.ts`, `src/server/events/types.ts`, `src/components/CheckDetails.tsx`, `src/components/EventDetail.tsx` (inline error & `pickBusy` UI contract for `EventDetail.tsx` / `CanonicalArchive.tsx` was already shipped in PR #1878; this slice adds `clearRetainedCandidates` and regression tests).
4. **Slice 86.4 (Core + Docs): Telemetry (`ingest_traces` steps reusing the existing single `trace` instance + `finderReadout` + `DetailsLookupDiagnostics`), Golden Stage 1 Corpus (`tests/stage1GoldenCorpus.test.ts`), real-store `linkingStore` + `fakeSupabase` budget tests, and docs updates.**
   - Target files: `worker/index.ts`, `src/server/events/routes.ts`, `src/services/lineupApi.ts`, `src/server/telemetry/finderReadout.ts`, `tests/stage1GoldenCorpus.test.ts`, `tests/egressReduction.test.ts`, `docs/architecture/02-stage-1-capture-and-details.md`, `docs/README.md`.

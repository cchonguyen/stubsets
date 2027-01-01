# Gig Poster Studio

Status: built 2026-12-29 (slices 87.1 to 87.3). Updated in Slice 88.1 ([nav-tabs-refactor.md](nav-tabs-refactor.md)): promoted to the single canonical home at `Share > Gig Poster` (`?view=poster`, default first Share tab), removing the duplicate section in `StatsView` (`YearStory` routes directly to `Share > Gig Poster` via `onOpenPoster`, and artist clicks navigate to `?view=artists#artist=<key>`).

## 1. Goal & Scope

Turn a member's attended live-music history (single year or All-Time) into museum-grade, interactive concert posters directly in the browser—and export crisp 2× PNGs for 4:5 print/feed (`1080×1350`) and 9:16 stories (`1080×1920`) with zero backend cost.

### Locked Template Suite (4 Distinct Lineages)
1. **`swiss` (`Swiss`):** Structural year overview—12-month density grid, big KPI totals, clean artist roster, optional top-series festival logos.
2. **`riso` (`Riso Bill`):** Festival-style lineup wall—every seen act scaled into billing tiers by appearances, favorite sets popped in spot ink, optional duotone `#1` artist portrait stamp.
3. **`tour` (`Tour Print`):** Chronological gig itinerary—date, taxonomy title, venue, and city/region formatted like classic tour merch; adapts cleanly across sparse, typical, and heavy years.
4. **`thermal` (`Thermal`):** Monospace ledger receipt—format breakdown, itemized totals, deterministic barcode (`barcodeBars`), and `WENT` stamp matching StubSets' existing `thermal` ticket aesthetic.

### Explicit Non-Goals
- No new Supabase tables, migrations, Worker endpoints, or external API calls.
- No DOM-screenshot libraries (`html2canvas`, `dom-to-image`, `html-to-image`).
- No invented filler data, AI-generated personality copy, or fake mood/BPM scores.
- No new top-level navigation tabs (lives inside existing `Stats`, `YearStory`, and `Share`).
- No exposure of personal fields on `/s/:code` public share routes or OG cards.

---

## 2. Hard Invariants & Architectural Constraints

1. **Zero Backend Cost & Zero Egress:** Computed 100% client-side from the member's already-loaded `LoggedEvent[]` bundle (which already carries resolved `logoKey`, `logoWidth`, `logoHeight`, and `logoTreatment` from Festival Logos) and existing same-origin `/portraits/*` map (`GET /api/portraits`). Zero extra Supabase queries or Worker subrequests.
2. **Empty Is a Valid Answer (`REQUIREMENTS.md` Principle #1):**
   - Only attended past events (`pastEvents` / `wentTo`) enter a poster; upcoming, unconfirmed, and missed events are excluded (`R1.14`).
   - Partial and undated events are handled explicitly without guessing dates:
     - `startDate` present: included in year + All-Time, placed in `Swiss` 12-month bar, sorted chronologically (`MMM DD`).
     - `year + month` (no `startDate`): included in year + All-Time, **placed in `Swiss` 12-month bar**, sorted after exact dates in that month (`MMM`).
     - `year` only (no `startDate`, no `month`): included in headline totals, omitted from `Swiss` 12-month bar (`+N YEAR ONLY`), sorted to bottom of `Tour Print` under `YEAR ONLY`.
     - Neither `startDate` nor `year`: included in `All-Time` scope only, omitted from 12-month bar (`+N UNDATED`), sorted to bottom of `Tour Print` under `UNDATED`.
   - Missing portraits, missing festival logos, or empty format/weather buckets collapse cleanly to pure typography—never placeholder silhouettes or `0` rows.
   - `SeenAct.guests` (surprise guests) are never counted as seen acts (`R3.4–R3.7`). B2B sets count by `s.key` matching `src/services/artists.ts`; artists are ranked and tiered by `events.length` (unique attended shows), breaking ties by `sets` → `favourite` → `headliner` → alphabetical.
3. **Strict Privacy Separation (`Share-Safe` Default):**
   - `shareSafe: true` is the default everywhere, **never persisted as `false`** (always boots into `shareSafe: true`), and is **hard-locked on** inside `Share > Event cards`.
   - When `shareSafe: true`, personal fields (`companions`, `rating`, `notes`, `ticketPrice`, `ticketCurrency`, personal-only badges) are completely omitted from `GigPosterModel` and never drawn.
   - Inside authenticated `Stats` only, the member may toggle `Personal Keepsake` (`shareSafe: false`), visibly badged `LOCAL ONLY · NOT ON /s/:code`, for local viewing or local PNG download.
   - **Vault & Field Safety:** Never render `notes` or `ticketPrice` / `ticketCurrency` on any poster. Skip companions on events where `e.peopleLocked === true` or where values pass `isCiphertext`.
   - **Exact `Personal Keepsake` DOM + Canvas Slots (when unlocked/present):**
     - `Swiss`: 1-line `TOP CREW` (top 3 companions + shared show counts) + `AVG ★` in the footer rail.
     - `Riso Bill`: Footer `AVG ★` pill only (keep the festival lineup bill uncluttered; no companion text).
     - `Tour Print`: 1-line `TOP CREW` footer below the itinerary + compact `★5` mark on 5-star rows in single-column mode only (omitted in 2-column mode).
     - `Thermal`: Compact `CREW` sub-block right above the barcode + `AVG ★` in summary telemetry.
     - If no unlocked companions or ratings exist, slots collapse cleanly to nothing.
4. **Sample Mode (`/demo`) Isolation:**
   - Operates strictly on the active sample dataset. Because `/demo` returns an empty portrait map (`src/demo/sampleApi.ts`) and suppresses catalog logos (`!isSampleMode()`), posters render cleanly with pure-typography fallbacks and zero real-user media leakage.
   - All interactive controls (templates, presses, ratios, filters, click-to-inspect) remain fully playable in `/demo`, while PNG download is gated consistently behind the existing sample gate (`sample?.()`, matching `ShareCards.tsx`) in both `Stats` and `Share`.
5. **No Hardcoded Knowledge:** Zero hardcoded artist, venue, or festival lists. Reuse existing shared helpers: `eventTitle` (`src/services/series.ts`), `formatOf` & `eventYear` (`src/services/format.ts`), `cityWithRegion` (`src/server/events/regions.ts`, imported directly rather than via `table.ts`), `eventScale` (`src/server/events/scale.ts`), `pastEvents` (`src/services/stats.ts`), `resolveArtistPortraits` (`src/services/portraits.ts`), `logoUrlsForKey` (`src/services/logoUpload.ts`), `isCiphertext` (`src/services/vault.ts`), and `barcodeBars` (`src/services/ticket.ts`).

---

## 3. Architecture: Single Pure View-Model → Dual Renderers

Split data derivation, interactive display, and raster export cleanly so DOM and PNG never drift out of sync:

```text
LoggedEvent[] + PortraitsMap + PosterOptions
        │
        ▼
src/services/gigPoster.ts            (100% pure, deterministic, unit-tested)
  └─► buildGigPosterModel() ─► GigPosterModel
        │
        ├──► src/components/gigPoster/       (Interactive React/CSS posters)
        │      ├─ GigPosterStudio.tsx        (Controls, gallery/focus switcher, a11y)
        │      ├─ SwissPoster.tsx            (Swiss)
        │      ├─ RisoPoster.tsx             (Riso Bill)
        │      ├─ TourPoster.tsx             (Tour Print)
        │      └─ ThermalPoster.tsx          (Thermal)
        │
        └──► src/services/gigPosterCanvas.ts (Deterministic HTML5 Canvas 2D exporter)
               └─► renderGigPosterToBlob()   (1080×1350 or 1080×1920 crisp 2× PNG)
```

---

## 4. Data Contract & Adaptive Density Rules (`src/services/gigPoster.ts`)

### 4.1 Inputs & Options

```ts
export type PosterTemplateId = 'swiss' | 'riso' | 'tour' | 'thermal';
export type PosterRatio = '4:5' | '9:16';
export type PosterPressId = 'riso_classic' | 'stubsets_native' | 'hatch_ochre' | 'acid_club' | 'thermal_ink';
export type PosterFilter = 'all' | 'festivals' | 'nightlife';
export type PosterScope = { kind: 'year'; year: number } | { kind: 'all_time' };

export interface GigPosterOptions {
  template: PosterTemplateId;
  ratio: PosterRatio;
  press: PosterPressId;
  scope: PosterScope;
  filter: PosterFilter;
  highlightFavorites: boolean;
  proportionalScale: boolean;
  misregistrationPx: number;       // 0..4, default 2 for riso, 0 for others
  showGrain: boolean;              // default true
  showPortrait: boolean;           // Riso Bill only; auto-ignored if no resolved urlLg
  showLogos: boolean;              // Swiss & Tour Print; auto-ignored if no logos or sample mode
  shareSafe: boolean;              // default true; never persisted false; hard-locked true in Share view
}
```

### 4.2 Filter Semantics (`All | Festivals | Nightlife`)

* `all`: All attended past events in `scope`.
* `festivals`: Events where `eventScale(e).kind === 'festival' || e.editionFormat === 'festival' || e.editionFormat === 'camping_festival'`.
* `nightlife`: Events where `eventScale(e).kind !== 'festival'` and `e.editionFormat` is in `group: 'nightlife'` (`club_night`, `warehouse`, `underground_rave`, `circuit_party`, `afterparty`, `pre_party` in `src/shared/formats.ts`). Outdoor party formats (`open_air`, `day_party`, `pool_party`, `rooftop`, `boat`) stay under `All` only.
* Empty filter result (`events.length === 0`): Studio renders a clean empty-state card explaining no attended events match the scope/filter and disables PNG export (no blank poster).

### 4.3 Deterministic Adaptive Layout Rules (Validated Across 4 / 12 / 38 Shows)

| Condition | Template(s) Affected | Deterministic Layout Rule |
| --- | --- | --- |
| **Sparse year (`≤ 6` shows)** | `Swiss`, `Tour Print`, `Thermal` | Switch `Tour Print` to spacious single-column tour layout with full venue + city/region subtitle; expand `Swiss` KPI hierarchy and show full-width month cells; `Thermal` shows itemized event ledger lines. |
| **Typical year (`7–14` shows)** | `Swiss`, `Tour Print`, `Thermal` | `Tour Print` single-column standard rhythm; `Swiss` 12-month density bars + top 12 artists; `Thermal` format subtotal + itemized summary. |
| **Heavy year (`15–32` shows)** | `Tour Print` | Automatically switch `Tour Print` into a tight **2-column tour routing grid** (`date · title · city`); keepsake `★5` row marks are omitted in 2-column mode. |
| **Overflow year (`> 32` shows)** | `Tour Print` | Render top 30 chronological rows (in 2 columns) + deterministic footer line `+ N MORE DATES` (in 9:16, cap expands to 38 rows before overflow). |
| **Flat artist counts (max `events.length === 1`)** | `Riso Bill` | Instead of putting all acts in tiny uniform text, promote acts with `favourite === true` or resolved `role === 'headliner'` into Tier 1; remaining acts flow into Tier 2. |
| **Multi-appearance artists (max `events.length ≥ 2`)** | `Riso Bill` | 3 deterministic tiers: Tier 1 (`count ≥ 3` or top 4 when max is 2), Tier 2 (`count === 2` or favorite/headliner), Tier 3 (remaining seen acts). |
| **High artist count (`> 36` acts on 4:5, `> 52` on 9:16)** | `Riso Bill` | Auto-tighten tracking/line-height by one step; cap rendered names at 48 (4:5) / 64 (9:16) sorted by `(events.length desc, sets desc, favourite desc, headliner desc, alpha)` and append `+ N MORE ACTS`. |
| **Partial / undated events** | `Swiss`, `Tour Print`, `Thermal` | `startDate` (`MMM DD`) and `year + month` (`MMM`, sorted after exact dates in that month) both populate `Swiss` 12-month bars; year-only events stay in headline totals, show `+N YEAR ONLY` on `Swiss`, and sort under `YEAR ONLY` at the bottom of `Tour Print`; undated events appear in `All-Time` only, show `+N UNDATED` on `Swiss`, and sort under `UNDATED` at the bottom of `Tour Print`. |
| **9:16 Story ratio (`1080×1920`)** | All 4 | Never stretch 4:5 vertically. Expand vertical breathing room into designated expansion zones: `Swiss` reveals extra Top Cities & Venues band; `Riso Bill` raises visible act cap & adds headliner portrait header space; `Tour Print` raises visible date cap; `Thermal` shows expanded format breakdown + full barcode ledger. |

### 4.4 Typography Mapping (Zero New Font Downloads)

All required display, serif, sans, and monospace families are already loaded in `app.html`:

* **Display / Headlines:** `Anton`, `Rubik Mono One`, `Plus Jakarta Sans` (800)
* **Editorial Serif:** `Newsreader` (regular + italic)
* **Ledger / Telemetry:** `JetBrains Mono`, `Courier Prime`, `VT323`

---

## 5. Ink & Paper Press System (5 Curated Presses)

Each press defines 6 strict tokens (`paper`, `ink`, `inkMuted`, `spot1`, `spot2`, `isDark`) compliant with StubSets' `neon-cleanup` discipline (flat spot inks, zero rainbow clutter):

| Press ID | Label | Paper | Primary Ink | Spot 1 | Spot 2 | Blend Mode |
| --- | --- | --- | --- | --- | --- | --- |
| `riso_classic` | Riso Classic | `#F4EFE6` | `#16141A` | `#1E40AF` (Medium Blue) | `#C81463` (Deep Riso Pink) | `multiply` |
| `stubsets_native` | StubSets Native | `#0E0E12` | `#EDEDF0` | `#A78BFA` (Violet) | `#F472B6` (Pink) | `screen` |
| `hatch_ochre` | Hatch Ochre | `#EFE7D6` | `#1C1917` | `#C2410C` (Burnt Rust) | `#0F766E` (Deep Teal) | `multiply` |
| `acid_club` | Acid Warehouse | `#0A0A0D` | `#F4F4F5` | `#C4F82A` (Acid Lime) | `#38BDF8` (Cyan) | `screen` |
| `thermal_ink` | Thermal Receipt | `#F6F5F0` | `#111113` | `#DC2626` (Stamp Crimson) | `#52525B` (Slate) | `multiply` |

*Contrast discipline:* `riso_classic` Spot 2 (`#C81463`) achieves >5.2:1 contrast against `#F4EFE6`; keep small body/caption copy on `ink` or `inkMuted` across all presses.

**Preference Persistence & Auto-Seed Default:** Persist `{ template, press, ratio, showGrain, showPortrait, showLogos }` in `localStorage` under `livearchive.gigPoster.v1` (**never** persist `shareSafe: false`—always boot into `shareSafe: true`). When no saved preference exists, derive the initial press from the resolved theme (`resolveMode()` / `document.documentElement.dataset.theme` + `document.documentElement.dataset.stub`):

* `dataset.stub === 'thermal'` → `thermal_ink`
* `dataset.stub === 'riso'` → `riso_classic`
* `dataset.theme === 'light'` → `hatch_ochre`
* Otherwise (`dark` + `original` / `hard` / `raffle`) → `stubsets_native`

---

## 6. Optional Media Accents (Graceful Fallback)

* **Duotone Top-Artist Portrait (`Riso Bill`):**
  * Resolved via `resolveArtistPortraits({ key: topArtist.key, name: topArtist.name }, portraits, { size: 256 })` (`src/services/portraits.ts`, matching `yearStory.ts`), taking `items[0]?.urlLg` only when `mode === 'single'` (640px same-origin `/portraits/*`, respecting `status === 'suppressed'`, 1-hop solo aliases, and alter-ego fallbacks; never upscaling 96px avatars).
  * Rendered as a high-contrast duotone stamp tinted to the active press's `spot1` + `paper` tones (CSS filter/mix-blend in DOM; offscreen pixel-luminance duotone map in Canvas 2D so exported PNGs match identically).
  * If `urlLg` is missing or `showPortrait === false`, collapses cleanly to pure typography with zero empty frame.

* **Festival Logos (`Swiss` & `Tour Print`):**
  * Read directly from `LoggedEvent[]` (`logoKey`, `logoWidth`, `logoHeight`, `logoTreatment`), suppressed when `isSampleMode()` is true.
  * Resolve URLs via `logoUrlsForKey(logoKey)` (`src/services/logoUpload.ts`), render via `FestivalLogoMark.tsx` in DOM, and respect `logoTreatment`:
    * `full_color`: render untouched (`<img>` in DOM / Canvas `drawImage`—never masked or CSS-inverted).
    * `mono_dark` / `mono_light`: apply `mask-image` + `currentColor` in DOM (`FestivalLogoMark`) and offscreen Canvas `source-in` tinting **only** for these two modes.
  * Bounded `max-width` / `max-height` (`contain` / `scale-down`) slots. When no events in scope carry a logo (or in `/demo`), the toggle stays hidden and the slot collapses cleanly to text.

---

## 7. Deterministic Canvas 2D Exporter (`src/services/gigPosterCanvas.ts`)

Follows the exact dependency-free Canvas 2D pattern already established by StubSets' `1200×630` share cards in `src/components/ShareCards.tsx`:

1. **Exact Export Dimensions:**
   * `4:5` → `1080 × 1350` px (~1.46M pixels, safely below iOS Safari's 16.7M-pixel canvas cap)
   * `9:16` → `1080 × 1920` px (~2.07M pixels, well below iOS Safari canvas limits)
2. **Font Readiness:** Always `await document.fonts.ready` (plus explicit `document.fonts.load(...)` for the template's required display/mono weights) before drawing so first-click exports never fall back to system Arial.
3. **True Risograph Overprinting:** Draw base paper, optional deterministic procedural grain (`ImageData` tile cached per press), then render Spot 1 and Spot 2 plates using native `ctx.globalCompositeOperation = press.isDark ? 'screen' : 'multiply'` with exact `misregistrationPx` offset—resetting to `'source-over'` after each plate.
4. **CORS-Safe Image Loading:** Load same-origin `/portraits/*` and `/logos/*` with `img.crossOrigin = 'anonymous'`. Wrap each image load in a fail-soft timeout so a transient image error degrades gracefully to typography instead of aborting export.
5. **Delivery & Mobile UX:**
   * Export via `canvas.toBlob(..., 'image/png')`.
   * Filename format: `stubsets-<scope>-<template>-<ratio>.png` (e.g., `stubsets-2026-riso-4x5.png`, `stubsets-all-time-swiss-9x16.png`).
   * On mobile browsers supporting `navigator.canShare?.({ files: [file] })`, offer native share sheet ("Share / Save Image") alongside direct `<a download>` fallback on desktop.

---

## 8. App Integration & Interactive Behaviors

1. **Primary Surface (`Stats`):**
   * Mount the **"Gig Poster"** panel inside `StatsView` whenever `past.length > 0`, with its own `Scope` selector (`<year>` / `All-Time`, defaulting to the active `Year in review` year or `All-Time` if no dated years exist).
   * Compact toolbar: unnumbered Template switcher (`Swiss`, `Riso Bill`, `Tour Print`, `Thermal`), Press swatch strip, Ratio toggle (`4:5` / `9:16`), Filter (`All` / `Festivals` / `Nightlife`), Privacy badge (`Share-Safe` default; optional local `Personal Keepsake` toggle), and `Download PNG` (gated behind `sample?.()` in `/demo`).
   * **Live Archive Navigation (not dead images):**
     * Clicking any artist name inside `Swiss` or `Riso Bill` navigates to `?view=ranking${artistHash(key)}` via `pushState` + `PopStateEvent` (matching `GenreCard` in `StatsView.tsx`, opening `ArtistPage` inside `ArtistsView`).
     * Clicking any show row inside `Tour Print` or `Thermal` calls `StatsView`'s existing `onOpen(event.id)` callback (which opens `EventDetail` via `withEventParam`).

2. **Secondary Entry Points (Zero Clutter):**
   * **`YearStory` Finale Card:** Compact preview of the member's `Riso Bill` or `Swiss` poster at the end of the swipe reel with a 1-tap `"Customize & download poster"` button wired to a new `onOpenPoster?: () => void` callback on `YearStory` (closes the modal and focuses/scrolls to the Gig Poster panel in `StatsView`).
   * **`Share > Event cards`:** Add a `"Gig Poster"` card option alongside `Event card`, `Year in genres`, and `Most seen` in `ShareCards.tsx`, with `shareSafe: true` **hard-locked** (no personal toggle shown) and PNG download gated behind `sample?.()` in `/demo`.

3. **Reduced Motion & A11y:**
   * Respect `prefers-reduced-motion: reduce` (disable pointer-tilt/parallax micro-effects).
   * Every clickable artist/show inside a poster is a native `<button>` with accessible labels; keyboard navigation works cleanly across all 4 templates.

---

## 9. Implementation Slices

Keep each PR focused, independently deployable, and strictly verified against StubSets' quality gates:
- Never edit `AGENTS.md` inside feature PRs (`pr-scope-check.mjs --strict`).
- Never cite slice numbers in `.ts`/`.tsx` source comments (`tests/codeComments.test.ts`).

### Slice 1 — Pure View-Model + Interactive Studio in `StatsView`

* **Files:**
  * `docs/specs/gig-poster-studio.md`, `docs/README.md`, `ARCHITECTURE.md` (and relevant `docs/architecture/` section)
  * `src/shared/posterPresses.ts` (pure shared `POSTER_PRESSES`, `PosterPress`, `PosterPressId`, and `pressById`, re-exported by `src/services/gigPoster.ts` so Gig Poster Studio and Explore > Artists > Photos—both browser and Worker `/s/<code>/artists`—share one source of truth)
  * `src/services/gigPoster.ts` (pure model builder, density rules, privacy & vault stripping, portrait & logo resolution)
  * `src/components/gigPoster/GigPosterStudio.tsx`, `SwissPoster.tsx`, `RisoPoster.tsx`, `TourPoster.tsx`, `ThermalPoster.tsx`, `gigPoster.css`
  * Wire into `src/components/StatsView.tsx` and `src/App.tsx` (passing already-loaded events, portraits, navigation callbacks, and optional `sample` gate)
* **Tests:** `tests/gigPoster.test.ts` covering:
  * Sparse (4), typical (12), heavy (38), overflow (>32), and empty (0) event sets
  * Exact dates (`startDate`), month-only (`year + month`), year-only (`year`), and undated events handling and counts
  * Upcoming/unconfirmed/missed exclusion and surprise-guest non-counting
  * Filter predicates (`all`, `festivals`, `nightlife`) against `eventScale` and `FORMATS`
  * Artist ranking by `events.length` with tie-breaks (`sets` → `favourite` → `headliner` → alpha) and flat `1×` tier promotion
  * Strict `shareSafe: true` PII redaction (`companions`, `rating`, `notes`, `ticketPrice`, `ticketCurrency` absent) and `Personal Keepsake` slots (`peopleLocked` / `isCiphertext` skipped, 2-column `★5` omitted)
  * Portrait resolution via `resolveArtistPortraits` (including `suppressed` and alias fallback) and `logoTreatment` (`full_color` vs `mono_dark` / `mono_light`)
  * Sample mode (`/demo`) zero-portrait and zero-logo typography fallback

### Slice 2 — Deterministic Canvas 2D PNG Exporter + Duotone Portrait Rendering

* **Files:**
  * `src/services/gigPosterCanvas.ts` (4 template Canvas 2D renderers, `multiply`/`screen` ink plates, procedural grain, offscreen luminance duotone portrait pass, `full_color` `drawImage` vs `source-in` mono logo rendering, `barcodeBars`, `4:5` & `9:16` framing, `toBlob` + mobile Web Share / desktop download)
  * Wire `Download PNG` / `Share Image` actions into `GigPosterStudio.tsx` (respecting `sample?.()` gate in `/demo`)
* **Tests:** `tests/gigPosterCanvas.test.ts` (mocked 2D context verifying exact `1080×1350` / `1080×1920` dimensions, `globalCompositeOperation` resets, `shareSafe` text exclusion, `full_color` vs `mono_*` logo paths, and graceful image-load failure fallback).

### Slice 3 — `YearStory` Finale Card & `Share > Event cards` Integration

* **Files:**
  * `src/services/yearStory.ts` & `src/components/YearStory.tsx` (finale card linking to Gig Poster Studio via `onOpenPoster` when `inYear.length > 0`)
  * `src/components/ShareCards.tsx` (expose Gig Poster export with `shareSafe: true` hard-locked and `sample?.()` gate)
  * `ARCHITECTURE.md` (and relevant `docs/architecture/` section)
* **Tests:** Component/unit tests confirming `ShareCards` cannot toggle `shareSafe: false`, and `YearStory` omits the finale card when no attended events exist.

---

## 10. Verification Gate (Every Slice)

* `npm run typecheck --silent && npm run lint --silent` *(note: `typecheck` and `lint` are aliases in `package.json`)*
* `npm run build` *(runs `vite build && node scripts/check-demo-isolation.mjs`)*
* Targeted tests (`tests/gigPoster*.test.ts`, `tests/egressReduction.test.ts`, `tests/progressSliceIds.test.ts`, `tests/codeComments.test.ts`)
* Full `npm test --silent`
* `npm run eval:golden` (`FalseAuto === 0`)
* Pre-push harness gates: `node .harness/scripts/ci-gate.mjs pr origin/main HEAD` and `node .harness/scripts/pr-scope-check.mjs origin/main HEAD --strict`
* Manual visual check on desktop + iOS Safari across Dark/Light themes, `original`/`riso`/`thermal` stub styles, and `/demo` sample mode.

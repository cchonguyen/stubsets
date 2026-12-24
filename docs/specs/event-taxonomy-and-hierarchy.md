# Event Taxonomy, Hierarchy & Tour UX

Status: approved by Charlie 2026-12-24 (interactive `/grill-me` alignment).

## Goal

Make Global Editions cleanly navigable across **Brand / Artist › Series › Edition**, eliminate fake artist rows in `brands`, make event titles and ticket stubs concise and consistent by taxonomy, remove manual Headliner busywork on artist tours and artist-curated brands, and surface multi-stop tour callouts.

---

## 1. Parent Model: Brands vs. Artists on Series

- **`brands`** represents festival franchises (`EDC`, `Dreamstate`, `Coachella`) and event/label collectives (`Anjunabeats`, `Experts Only`, `Ophelia Records`, `Niteharts`).
  - Gains additive `artist_keys text[] not null default '{}'` (migration `0087_taxonomy_artist_links.sql`) for optional **curating / founding canonical artists** (e.g., `Experts Only → ['john summit']`, `Ophelia Records → ['seven lions']`, `Niteharts → ['isoxo', 'knock2']`, `Anjunabeats → ['above and beyond']`).
  - Organizers (`organization_ids`) remain on `brands`.
- **`event_series`** represents a recurring festival in a place (`EDC Las Vegas`) or a tour (`John Summit – CTRL ESCAPE`, `Porter Robinson & Madeon – Shelter Live Tour`).
  - Gains additive `artist_keys text[] not null default '{}'` alongside `brand_id`.
  - A series may link to a `brand_id`, one or more `artist_keys`, or both.
  - **Display precedence:** When `brand_id` is set, **Brand takes display precedence** (concise names like `Ophelia Records Pop-Up`, `Experts Only`, `Niteharts 2025` — never `"John Summit presents Experts Only"`), while the artist relationship stays navigable in both directions.
  - **Single source of truth for brand name:** Series read brand display names from `brands.name` via `brand_id` (and the Series Brand picker suggests from `brands`), eliminating drift between `brands.name` and legacy `event_series.brand` text.
- **Canonical artist rename/merge cascade:** Renaming or merging a canonical artist updates matching keys in `brands.artist_keys` and `event_series.artist_keys` inside the same logged, undoable change.
- **One-time undoable migration tool:** Migrates existing artist-only tour brands (e.g. `John Summit`, `Martin Garrix`) onto `event_series.artist_keys` and removes now-empty artist-only brand rows (logged and undoable).

---

## 2. Consistent Titles & Taxonomy-Driven Ticket Stubs

### List & Detail Titles (`src/services/series.ts`)
- **Festival (`kind === 'festival'`):** `<Brand/Series> <Year>` (+ ` · Weekend N`), e.g. `EDC Las Vegas 2025`, `Niteharts 2025 · Weekend 1`.
- **Artist Tour (`kind === 'tour'`, no brand):** `<Artist(s)> – <Tour Name>` (no trailing year; auto-strip redundant leading artist name from qualifier so `"Martin Garrix: Martin Garrix Americas Tour"` renders `"Martin Garrix – Americas Tour"`).
- **Brand/Label Tour or Pop-Up (`brand_id` present):** `<Brand>` or `<Brand> – <Qualifier>` (Brand wins, concise; e.g. `Ophelia Records Pop-Up`, `Experts Only`).
- **Standalone Concert (no series):** `<Headliner(s)> – <Show Name>` (or just `<Headliner(s)>` when the show name already names them).

### Ticket Stubs (`src/services/ticket.ts`, `src/components/PosterHeader.tsx`)
- **Festival:** Festival title is **always** the big headline (never replaced by 1–2 seen acts); seen acts sit below.
- **Artist Tour (no brand):** Headlining artist(s) in the big headline (with artist `PhotoLayer` when a large portrait exists), concise **tour name only** on the event line underneath (no repeated artist name or year), openers/support on the small line.
- **Brand/Label Event:** Brand/Tour title in the big headline; seen acts below.
- **Standalone Concert:** Headliner(s) in the big headline (with `PhotoLayer` when available); show name on the event line only when distinct from the headliner name.

---

## 3. Read-Time Structural Headliner Inheritance

Formalized in `REQUIREMENTS.md` and `AGENTS.md`:
- **Precedence:** `Explicit user role (logged_events.seen) > Explicit source billing (performances.billing) > Structural inheritance`.
- **Solo / Co-headline Tour (`event_series.artist_keys`, `kind === 'tour'`):** Any act matching `event_series.artist_keys` inherits `headliner` at read time; other acts on that stop inherit `support`.
- **Artist-Curated Brand (`brands.artist_keys`):** Any act matching `brands.artist_keys` inherits `headliner` at read time *only when present on that event*; other acts stay **neutral** (never demoted to `support`, preserving co-headliners and B2B closers like *Zedd b2b Knock2*).
- **Zero `"Inferred"` pill clutter:** Computed purely at read time from verified catalog links (like `eventScale` and `venue.default_format`), with zero extra DB writes or `edition_inferences` rows, feeding Ticket Stubs, Event Detail, and Ranking > Artists immediately.

---

## 4. Bidirectional Manage Hierarchy & Oversight

- **Brand deep links & detail view:** Add `brand` URL param + `brandUrl(id)` in `src/services/manageNav.ts` and a Brand detail view in `CanonicalArchive.tsx` showing organizers, curating artists (linked via `canonicalArtistUrl`), series, and editions.
- **Clickable Breadcrumbs:** Top of `SeriesDetail` (`Brand / Artist › Series`) and `EditionDetail` (`Brand / Artist › Series › Edition`), so moving up or down the hierarchy is always one click.
- **Artist › Tours & Brands:** Add a compact section in `CanonicalArtistEntry.tsx` listing the artist's solo/co-headline tours (`event_series.artist_keys`) and curated brands (`brands.artist_keys`), each linking directly to its Series or Brand.
- **Filters:** Add `All | Festivals | Tours` and Brand/Artist filters to `Festivals › Series` and `Festivals › Editions`.
- **Relaxed `SeriesHealth`:** Stop flagging standalone single-city festivals or artist tours as `no-brand`; only suggest a brand when a brand already exists or multiple series share a franchise prefix.

---

## 5. Multi-Stop Tour Callouts (Read-Time Personal Patterns)

Pure read-time computation over one person's own `went` events (never stored or shared):
- **Badge (`src/services/badges.ts`):** Add `tour_multi_stop` (`"Tour follower"`) when a member attends **2+ stops** of the same tour series, showing stop position (e.g. `Stop 2 of 3`). Automatically appears in Event Detail's badge row, Table's Badge filter, and Stats Patterns.
- **Event Detail callout:** Compact clickable link on multi-stop tour events (`"Stop 2 of 3 on CTRL ESCAPE"`) that opens Table filtered to that series.
- **Stats > Series & Spotlight (`src/services/spotlight.ts`):** Surface multi-stop tour counts in Stats > Series and add a Spotlight card when you have attended 2+ stops of a tour.

---

## 6. Dual Free-Tier Budget & Egress Compliance

Every phase must stay within Cloudflare Workers Free (45 subrequests, ~10 ms CPU) and Supabase Free (5 GB/mo uncached PostgREST egress):
- `artist_keys` arrays live directly on `brands` and `event_series` (no extra join tables, zero extra subrequests per read).
- Series/edition header queries project `artist_keys` alongside existing slim columns (`EDITION_HEADER_COLUMNS` / `EDITION_SELECT_WITH_SERIES`).
- `CanonicalArtistEntry` queries tours/brands for a single `artistKey` via indexed `@>` containment in SQL (never `listSeries()` / `listBrands()` in JS).
- Bulk artist-brand cleanup previews once and applies by target IDs with `headerOnly: true` where applicable, covered by `prodSupabase()` budget tests.

---

## Phased Slices

- **Phase 1 (this PR):** Consolidate `AGENTS.md` & `REQUIREMENTS.md` (adding Dual Free-Tier Budget + structural headliner inheritance) and commit this spec.
- **Phase 2 (Schema & Store):** Migration `0087_taxonomy_artist_links.sql` (`brands.artist_keys`, `event_series.artist_keys`, GIN indexes), store read/write, `brands.name` resolution via `brand_id`, and artist rename/merge cascades.
- **Phase 3 (Titles, Stubs & Auto-Headliner):** Taxonomy-driven `eventTitleParts`, `ticketLines`, `PosterHeader` + tour `PhotoLayer`, and read-time structural headliner inheritance.
- **Phase 4 (Manage Hierarchy & Cleanup):** `brandUrl(id)` + Brand detail, breadcrumbs on Series/Edition, Tours & Brands on `CanonicalArtistEntry`, Series/Edition filters, relaxed `SeriesHealth`, and undoable artist-brand cleanup tool.
- **Phase 5 (Multi-Stop Callouts):** `tour_multi_stop` badge, Event Detail stop-counter pill, Stats > Series, and Spotlight card.

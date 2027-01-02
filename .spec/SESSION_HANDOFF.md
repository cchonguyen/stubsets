# Session Handoff

- **Last Active Platform:** Antigravity
- **Active Slice:** none
- **Active Branch / State:** `main`; clean working tree after documentation hygiene pass.
- **Verification Status:** Verified via finish-slice.mjs (Slice 88.56)
- **Immediate Next Step:** No urgent blocker queued. Optional future candidates: Slice `85.16` (in-isolate `artist_aliases`/`organizations` cache), parked R2 snapshot specs (`docs/specs/r2-egress-snapshots.md`), or any live polish Charlie spots on the new Map Atlas / Agenda / Stats / Home surfaces.
- **Last updated:** 2027-01-02, documentation hygiene pass (212 completed slices archived into `.spec/archive/HISTORY-2026-12.md` and `.spec/archive/HISTORY-2027-01.md`, missing `.spec/plans/*` indexed in `.spec/ATLAS.md`, migrations `0086` and `0088`–`0104` recorded in `docs/architecture/12-data-model.md`, `07-artist-genres.md` & `docs/README.md` statuses synced, and `ARCHITECTURE.md` graphic-wave bullets consolidated).

## Recently finished (details in `.spec/archive/HISTORY-2026-12.md`, `.spec/archive/HISTORY-2027-01.md`, and `ARCHITECTURE.md`)
- **Graphic Visual Overhaul (Slices 88.16–88.38, PRs #1939–#1953):**
  - Promoted concert-native vector pictographs (`FormatPictograph`, `SettingSceneSvg`, `CrowdPersonGlyph`, `WeatherPictograph`, `WeatherUnitGlyph`, `HabitEmblem`) to `src/components/ui/ConcertIcons.tsx` and catalogued in `docs/design-system/design-system.json`.
  - Built **Stats > Patterns** Graphic & Pictograph Data Studio (`PatternsView.tsx`), differentiated **Library > Shows > Agenda** into a Graphic Rhythm Feed with 12-month VU scrubber (`AgendaView.tsx`, `AgendaCards.tsx`, `agendaRhythm.ts`, leaving **Table** untouched), unified **Journey** (`MonthView`, `HeatmapView`, `RiverView`), **Artists** (`ArtistsView`, `ArtistPage` dossier), **Library Summary** (`EventsHome`), **Stats** (`StatsView` Overview / Year in review / Archive records / Top Lists, `LatelyCard`, `SpotlightPanel`, `PeopleRanking`), **Genres** (`GenresRanking` DNA ribbon, `GenreStory`, `GenreYearsChart`, `LineupDna`, `GenreConstellation`), and **Home** (`HomePage` Archive Pulse + Needs You deck, `YearTile`).
  - Overhauled **Explore > Journey > Map** (`MapView.tsx`, `src/services/map.ts`, `src/index.css`) with theme-synced CARTO minimal + OSM streets toggle, StubSets Leaflet chrome, Atlas Masthead scorecard, dual-accent concert/festival/mixed hubs, curved geodesic artist trails, interactive Year Scrubber, venue-filterable City Dossier, and sortable City Atlas directory. Zero extra API or PostgREST egress across all waves.
- **Navigation, Shows Cards & Gig Poster Studio (Slices 87.1–88.15):**
  - 4-section nav (`Home`, `Library`, `Explore`, `Share`), `Shows` (`Table` / `Cards` / `Agenda`) with sort-based groupings & cascade/minimal modes, `Explore > Artists > Photos` 5-theme shareable studio + `/s/<code>/artists`, and `Share > Gig Poster` (`GigPosterStudio`, Canvas 2D PNG export).
- **DB Architecture Refactors, Taxonomy, Logos & Egress Hardening (Slices 77.8–86.4, migrations `0086`–`0104`):**
  - Dual free-tier budget rules & CI egress ratchets (`tests/egressReduction.test.ts`, `tests/bulkBudgetReal.test.ts`, client read cache, R2 `source_response_cache`, R2 `source_documents.body` offload & column drop in `0100`, 30-min cron grid, scheduled Supabase→R2 backup with restore drill).
  - Pass 1 P0 RPC/RLS fixes (`0088`) and Pass 2 normalization (`0089`–`0100`): `public.organizations` + legacy `entities*` retirement (`0090`), `logged_events_slim` / `logged_events_full` views, `logged_event_sets` normalization & `logged_events.seen` drop (`0093`/`0096`/`0097`), `performances.schedule` (`0094`), single-RPC `get_member_events_bundle` (`0098`), `genre_umbrellas` → `genre_relations` (`0098`/`0099`).
  - Event taxonomy (`0087`, `0102`), festival logos (`0103`, `0104`), Stage 1 enrichment & fetch hardening (`86.1`–`86.4`), venue format/setting cascade (`0086`), and unified Manage Places/Venues (`79.7`–`80.2`).
- **Surprise guests & Tour names (Slices 76.7–77.6):** Completed (all slices `76.1`–`76.14` and `77.1`–`77.6` merged; reader returned to Gemini after the Dec 15 Muse Ember trial).

## Open / parked work
- **Open gaps:**
  - **Slice `85.16` (`.spec/PROGRESS.md`):** Optional in-isolate caching for `artist_aliases` and `organizations` (`source_docs_r2_backfill_done` polling was already retired when migration `0100` dropped `source_documents.body`).
  - **Parked egress specs (`docs/specs/r2-egress-snapshots.md`):** Optional R2 snapshots for shared catalog / genre bundle / public share pages if Supabase egress grows.
  - **Unified enrichment Slice 4 (`docs/specs/unified-enrichment-pipeline.md`):** Tavily `/extract` deferred pending live `fetchBlockedCount` telemetry.
  - **Import request budget (`66.5`):** Background save only if a large festivals import hits the Worker subrequest ceiling again.
  - **Waiting on Charlie in the app (data curation):** Format suggestions / old notes in Manage, four ambiguous set notes in Data health, and any remaining lone-slot lineup rows.

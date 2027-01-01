# Navigation and Home

Part of [ARCHITECTURE.md](../../ARCHITECTURE.md).

## Sections and Routing

The header has four top-level folder tabs: **Home**, **Library**, **Explore**, and **Share**.
- **Library** holds three strip tabs: **Summary** (`?view=summary`, your events overview with tilted `PostIt` count tiles and portrait/logo + `FormatPictograph` event rows), **Shows** (`?view=table`, hosting three underline subheader tabs: `Table` dense ledger, `Cards` artwork wall, and `Agenda` Graphic Rhythm Feed with 12-month VU-meter scrubber, Festival Anchor cards, and Concert Rhythm strips), and **Manage** (`?view=manage`). Manage is hidden for members without `canManage` (opening its URL falls back to Summary). **Activity & Trash** (`src/components/LogView.tsx`, `?view=log`, scoped per member) lives in the top-right global menu (`AppHeaderMenu`) and event history links so all members retain access without cluttering the Library strip.
- **Explore** holds four strip tabs, with **Stats** first by default:
  - **Stats** (`?view=stats`, `&tab=overview|year|rankings|patterns`, `src/components/StatsView.tsx`): four underline sub-tabs (`Overview` with dual-accent `YearChart`, momentum `LatelyCard`, graphic `SpotlightPanel` & `Archive records` tiles, `Year in review` with `YearTicket`, 12-month cadence equalizer, Annual Highlight cards, first-timers wall & graphic `Sound of <year>` module, `Top Lists & People` with `#01` `--la-second` leaders, series year chips & graphic `PeopleRanking`, and `Patterns` Graphic & Pictograph Data Studio in `src/components/PatternsView.tsx` using shared `src/components/ui/ConcertIcons.tsx`).
  - **Journey** (`?view=month|heatmap|river|map`, `src/components/timeline/TimelineTab.tsx`): four underline modes (`Month` poster calendar with 12-month jump strip & mobile bill, `Heatmap` framed Anton year panels, `River` dual-accent timeline, and `Map` graphic travel atlas with theme-synced CARTO minimal + OSM streets toggle, dual-accent concert/festival/mixed hubs, curved geodesic artist trails, interactive year scrubber, venue-filterable City Dossier & sortable City Atlas directory, defaulting to `Month`; legacy `?view=agenda` resolves to `Library > Shows > Agenda`).
  - **Artists** (`?view=artists`, `&mode=compact|detailed|photos`, `&sort=most|recent|first|az`, `&genre=...`, `&q=...`, `&theme=editorial|swiss|club|riso|zine`, `&press=...`, `src/components/ArtistsView.tsx`): artist list with proportional seen micro-bars & year-by-year loyalty pip tracks, orbits, artist profile pages (`#artist=<key>`), and the 5-theme × 5-press shareable Photos poster studio (`src/components/RankingTiles.tsx`) with Canvas 2D PNG export and `/s/<code>/artists` public links.
  - **Genres** (`?view=genres`, `&tab=breakdown|story|constellation`, `src/components/GenresView.tsx`): three underline sub-tabs (`Breakdown` with themed dual-accent interactive Genre DNA Ribbon, color-matched row bars & `ArtistAvatar` drilldowns, `Story & Timeline` with chronological discovery spine, stamped Anton milestones & themed Sound Drift area chart, `Constellation`).
- **Share** holds five flat strip tabs with zero Level-3 nesting (`src/components/SharePage.tsx`): **Gig Poster** (`?view=poster`, default first tab, canonical `GigPosterStudio`), **Event Card** (`?view=event-card`), **Year in Genres** (`?view=year-genres`), **Most Seen** (`?view=most-seen`), and **Public Link** (`?view=public-link`).

`src/services/nav.ts` holds the route model (`stripTabsFor`, `stripTabFor`, `openStripTab`, `statsTabFromParam`, `genreTabFromParam`) and `?view=` names. Legacy URLs map cleanly: `?view=share` → `poster`, `?view=ranking` → `artists` (`?by=genres` → `genres`, `?by=people` → `stats` on `rankings`). Retired (`?view=timeline`, `?view=events`) and unknown values open Home. The remembered subtab per section, last Journey view, and last Stats/Genres sub-tabs live in `liveArchive.subtabs` (`localStorage`, errors ignored). Each page shares its icon via `src/components/pageIcons.ts`.

## Layout, Widths, and Mobile Strip

- **Widths:** Table is `max-w-6xl`; every other page (including Map) is `max-w-3xl`. The top bar and sub-tab row stay `max-w-6xl` so navigation never shifts width.
- **Page headers:** Titles use `PosterHeading` (`src/components/ui/PosterHeading.tsx`), with each page's one-line description from `PAGE_BLURB`. `BackToTop` appears after one screen of scroll on long views.
- **Phone strip:** Subtab strips show icons only on phones (with title + `aria-label`). On a phone's first visit, `"Tap an icon to switch pages."` shows for 6 seconds or until a tap (`liveArchive.tabHintSeen` in `localStorage`).

## Home (`src/components/HomePage.tsx`)

- **Hero & Capture:** Opens with a `PosterHeading` headline (second half in `--la-second`) and one-line prompt (`"Every show you've ever been to, in one place."`, or `"Start with the last show you remember"` when empty), followed by `CaptureBar` (stage 1) and Import a list.
- **Email Check:** When configured, `EmailCard` (`src/services/copy.ts`) explains what the browser ticket scan reads and saves (matching `BrowserScan.tsx` and `packages/ticket-scanner`).
- **Feature Tiles & Page Tips:** Seven `PostIt` tiles (`FeatureTiles`, including `"Show friends your year"` → Share and `"See your years"` → Explore) follow the page-tip rules (`src/services/tips.ts`, `TipsProvider` in `src/components/ui/TipsContext.tsx`, stored on `user_settings` / `app_settings` key `tips`). Page tips (`Callout`) show on the first 3 visits to a page, then fold into the header `?` (`TipsButton`), unless `"Show all tips"` is on. Folded tips animate back in unless reduced motion is set.
- **Milestones:** `MilestoneCard` (`src/services/milestones.ts`) celebrates crossing 1, 10, 50, 100, 250, 500, or 1,000 `wentTo` shows or 100 `distinctActs` with inline canvas confetti (skipped under reduced motion), persisted on the account (`milestone` key).
- **Needs You & Section Tiles:** Lists shows awaiting `"Did you go?"`, ticket emails to review, and researching lineups, followed by `PostIt` link tiles for Library, Explore, and Share pages with live counts.

## Quick Add & Global Menu

- **Quick add (`src/components/QuickAdd.tsx`):** Opens capture, email check, and import from any page (header button on desktop, floating `+` on phones, `N` shortcut when not typing). Saving shows `"Saved · Open"` for six seconds.
- **Menu (`src/components/AppHeaderMenu.tsx`):** Holds Your account and Members (multi-user only), Your data (Import, Export, Sheets via `DataActions.ts`, plus **Activity & Trash** opening `LogView`), and Theme (`ThemeControls` in `ThemePicker.tsx`: Dark/Light/System `Segmented` mode, 5 accent colors, and the 5-swatch `TicketStylePicker`).

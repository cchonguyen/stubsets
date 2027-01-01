# Navigation & Tab Hierarchy Refactor (Slice 88.1)

## Goal
Streamline top-level navigation, eliminate duplicate features (`GigPosterStudio`), promote `Stats` to the default first tab in `Explore`, merge `Map` into `Journey`, give `Artists` (photo showcase) and `Genres` dedicated homes, and flatten `Share` to 5 1-click strip tabs with `Gig Poster` first.

## Target Hierarchy
- **Home**: Capture bar, alerts, Year tile, On This Day, section directory cards (`Library`, `Explore`, `Share`).
- **Library** (3 strip tabs): `Shows` (`?view=summary`), `Table` (`?view=table`), `Manage` (`?view=manage`). `Log` (`?view=log`, Recently deleted + personal undo history) moves to the top-right `AppHeaderMenu` so all members retain access without cluttering the Library strip.
- **Explore** (4 strip tabs):
  - `Stats` (default #1, `?view=stats`, `&tab=overview|year|rankings|patterns`): 4 `<Tabs variant="underline" wrap>` sub-tabs (`Overview`, `Year in review`, `Top Lists & People`, `Patterns`), URL + `localStorage` memory.
  - `Journey` (`?view=agenda|month|heatmap|river|map`): 5 `<Tabs variant="underline" wrap>` modes (`Agenda`, `Month`, `Heatmap`, `River`, `Map`), remembering last mode.
  - `Artists` (`?view=artists`, legacy `?view=ranking` maps here): Dedicated artist photo showcase, cards, orbits, and artist profile pages.
  - `Genres` (`?view=genres`, `&tab=breakdown|story|constellation`, legacy `?view=ranking&by=genres` maps here): 3 `<Tabs variant="underline" wrap>` sub-tabs (`Breakdown`, `Story & Timeline`, `Constellation`), URL + `localStorage` memory.
- **Share** (5 flat strip tabs, zero Level-3 nesting):
  - `Gig Poster` (default #1, `?view=poster`, legacy `?view=share` maps here): Single canonical `GigPosterStudio`.
  - `Event Card` (`?view=event-card`)
  - `Year in Genres` (`?view=year-genres`)
  - `Most Seen` (`?view=most-seen`)
  - `Public Link` (`?view=public-link`)

## Legacy URL Compatibility
- `?view=share` → `poster`
- `?view=ranking` → `artists` (`?view=ranking&by=genres` → `genres`, `?view=ranking&by=people` → `stats&tab=rankings`)
- `?view=map` → `map` (opens `Journey → Map`)
- `?view=log` → `log` (standalone utility page)

## Follow-up: Slice 88.2 (Documentation Hygiene)
Sync live architecture and spec docs (`docs/architecture/14-navigation-and-home.md`, `17-share-page.md`, `07-artist-genres.md`, `20-activity-log-and-recently-deleted.md`, `ARCHITECTURE.md`, `docs/specs/gig-poster-studio.md`) to match the shipped 4-section navigation and tab hierarchy.

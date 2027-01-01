# Artist photo showcase (big uses of artist portraits)

Status: Built 2026-12-08 (slices 62.1 to 62.8; migration 0076). §5 upgraded 2027-01-01 (slices 88.4–88.5) to the 5-theme × 5-press shareable artist poster studio with Canvas 2D PNG export and `/s/<code>/artists`. Built on top of [artist-portraits.md](artist-portraits.md).
Mockups (round 3, the approved look): https://claude.ai/artifact/XWz8MZfc6HCpsMsLhZC4Df

## Why
Artist portraits only show as small circles today. Charlie wants them to carry more of the app's look in five places:

1. **Artist page cover.** A banner at the top of a new artist page.
2. **Event detail header.** A banner behind the poster title for a show named after one act.
4. **Top artists tiles.** A photo-tile view on the Ranking page.
6. **Share card and link preview.** A collage of your most-seen artists on the share image and the share link's preview.
7. **Year in review.** A swipe-through story of the year, with one big photo for each highlight.

Parked, not in this spec: **3. Ticket stub art** (Charlie wants a separate mockup round first) and **5. Festival lineup collage** (missing photos break up the flow).

## Charlie's look decisions (2026-12-08)
- **Banners (1 and 2):** the photo sits on the right and takes up **at most half** of the banner. It fades into a dark accent wash on the left, so left-aligned text stays readable. The wash is dark: about 24% accent over near-black at the left edge, falling to near-black at the right. On the event header the photo is two-tone (greyscale, multiplied with the accent and second colour).
- **Ranking (4):** Originally shipped as **4A Torn paper** (2026-12-08: tilted tiles, torn top edges, tape, caption strip below each photo). Superseded in Slices 88.4–88.5 (2027-01-01) by the full-color **5-theme × 5-press poster studio** (`editorial`, `swiss`, `club`, `riso`, `zine` × `POSTER_PRESSES` from `src/shared/posterPresses.ts`): zero tape, zero tilt, zero torn edges, flush plain-numeral top-left rank tabs (no `#`, no leading `0`), flush top-right times-seen tabs, bottom **Editorial Scrim** name overlays, working Sort/Genre/Search filters (sort title + genre in the masthead/ticker + `SEARCH:` chip only when searching — no redundant `ORDER:` or `GENRE:` chips), URL sync, deterministic Canvas 2D PNG export, and read-only public sharing at `/s/<code>/artists`.
- **Share (6) and Year in review (7):** as mocked up.
- Corners follow the current square-corner tokens (slices 60.1373 to 60.1375), not the rounded corners in the mockups.

## Rules (from AGENTS.md and artist-portraits.md, restated for this work)
- **Big only when sharp.** A photo is shown large only when a **large variant** exists (at least 600 px on the long side, 420 px on the short side, and aspect ratio <= 1.6, stored at `min(640, shortSide)` without upscaling) and the owner has not marked it "keep small". Otherwise a banner shows the wash alone, and a collage or story piece uses the letter tile. A small 256/320 px image is never stretched to banner size.
- **Nothing guessed.** There is no automatic "is this a photo or artwork?" detection. The owner marks a portrait "keep small" by hand (for example Porter Robinson's drawing). Counts, dates and the most-seen order come only from the member's own went events.
- **Privacy.** Members get portraits only for their own acts (existing `GET /api/portraits` scope). Shared tables gain no personal fields. The share link preview shows only what the share page already shows.
- **Sample mode.** `/demo` never loads `/portraits/*`, so every big use falls back to the wash and letter tiles there.
- **Design system.** New shared parts go in `src/components/ui/` with `--la-*` tokens, `PosterHeading` and `PostIt`, and are added to `docs/design-system/` in the same change. One motion per screen, off under reduced motion.

## 1. Large portrait variant (data)
- **Migration 0076** (`supabase/migrations/0076_portrait_large.sql`) adds three columns to `canonical_artist_portraits`: `portrait_key_lg text`, `lg_width int` and `portrait_keep_small boolean not null default false`. This is shared catalog metadata only. Next free migration number after this: 0077.
- **Resolver** (`src/server/portraits/spotify.ts`, `resize.ts`, `job.ts`): besides the current pick, take the largest Spotify image with a long side of at least 600 px, short side of at least 420 px, and aspect ratio <= 1.6 (covers standard 1:1, 4:5, 3:4, and 2:3 press photos; Spotify usually gives 640 px on the long side). Store it as `artists/<hash>-640.webp` through `env.IMAGES` at `min(640, shortSide)` (quality 80, cover, gravity x 0.5 y 0.2). Widen the storage key regex and the `/portraits/` route to accept `-640`.
- **Backfill:** the large-variant pass runs **first** in `resolve_portraits` (picking `ready` rows with no `portrait_key_lg` and `lg_width IS NULL`, most-seen first, 5 per run inside the existing Spotify daily budget and 429 breaker) before continuing to unfetched artists. It never changes `portrait_key`, and it never touches `suppressed` or locked rows. A row with no qualifying large image on Spotify, or whose large download fails, gets `lg_width = 0` ("checked, none") so it is not retried in a loop; the owner's "Fetch again" tries it again. Owner uploads also get a large variant when the upload qualifies, and warn in the upload UI when it is too small for wide display. Migration `0101` resets prior `lg_width = 0` Spotify rows to re-check non-square 640-tier images.
- **API:** `ArtistPortrait` gains `urlLg?` (only when `portrait_key_lg` is set and `portrait_keep_small` is false). Supabase and file stores stay in parity. `resolveArtistPortraits` passes it through, including the alias and alter-ego fallbacks.
- **Owner control:** Manage > Artists portrait row gets a "Keep small (not a photo)" switch. It goes through the existing owner portrait API, and it is logged and undoable like the other portrait actions.

## 2. Shared `PhotoBanner` (ui)
`src/components/ui/PhotoBanner.tsx` takes `src` (large URL or none), `tone` (`wash` or `duotone`) and `children` (the left-side content).
- Layout: a dark accent wash fills the banner. The image is absolutely placed on the right at `width: 50%` (72% under 600 px, with an extra bottom fade so text can sit over it). Its CSS mask fades it from transparent at its left edge to solid at 45%. `object-position: 50% 25%`.
- `duotone`: greyscale image with an accent-to-second gradient multiplied on top.
- With no `src`, it shows only the wash. Layout and height stay the same.
- It is documented in `docs/design-system/` (component entry and the "big only when sharp" rule).

## 3. Artist page (screen)
- Tapping an artist's name on Artists or Ranking opens an artist page in the shared `Sheet`. It is full screen on phones and a wide sheet on desktop, with a hash route so the back button closes it.
- Top: `PhotoBanner` (wash tone) with the name as a big `PosterHeading`, then "Seen in N cities". Below that are three `PostIt` counts: times seen, first show (year plus venue and city), latest show (year plus venue and city).
- Below the banner: every went show with this act (date, event name), newest last, each opening its event. Genres and orbits keep their current pills.
- The counts reuse the artist aggregation `ArtistsView` already builds. There is no new server call.

## 4. Event detail header (screen)
- In `PosterHeader`, when the existing display-only rule finds that **the event is named after one act** (`inferredBilling` headliner from `src/server/canon/inferredBilling.ts`) and that act has `urlLg`, the header renders inside `PhotoBanner` with the `duotone` tone. The title, date, place and the WENT stamp keep their positions.
- Festivals, multi-act shows and acts without a large photo keep today's header unchanged.
- "Who you saw" keeps its `ArtistAvatar` row, unchanged.

## 5. Top artists poster studio (screen)
- Ranking (Artists) gets a third view in its existing `Segmented` control: **Photos**, beside the detailed and compact views. The choice is remembered under the same `VIEW_KEY`.
- **Upgraded poster studio (Slice 88.4):** replaces the old tilted torn-paper + tape look with **5 multi-personality Poster Themes** (`editorial`, `swiss`, `club`, `riso`, `zine`) freely paired with LiveArchive's **5 `POSTER_PRESSES`** (`stubsets_native`, `riso_classic`, `hatch_ochre`, `acid_club`, `thermal_ink`).
  - All photos render in **full color** (big tiles still require `urlLg`; one-cell tiles may use `url`). **Zero tape**, zero tilt, zero torn edges.
  - Rank sits as a flush top-left corner tab using plain numerals (`1`, `2`, `3` — **no `#`, no leading `0`**); times seen sits as a flush top-right corner tab (`16×`).
  - Artist names overlay the bottom of each photo over a multi-stop dark **Editorial Scrim** (zero hard bottom caption boxes).
  - **Working filters & visible header:** Photos honors the active sort (`Most seen`, `Recently seen`, `First seen`, `A to Z`), genre filter, and search query. The poster header shows the sort title, the active genre directly in the masthead/ticker, and a `SEARCH:` chip only when searching (no redundant `ORDER:` or `GENRE:` chips).
  - **Share & export:** Filter, sort, theme, and press sync to URL query parameters. **Share link** copies the public read-only `/s/<code>/artists?...` poster URL when an active Public Link exists in this browser (otherwise the in-app URL). **Export PNG** renders the active poster deterministically via Canvas 2D (`src/services/artistPosterCanvas.ts`).
  - Tap opens the artist page.

## 6. Share card and link preview (screen and server)
- **Card:** `ShareCards.tsx` gets a "Most seen" card in its 1200×630 canvas set. The left side has the totals ("110 shows." then "283 artists." in pink) in the poster face, the top three names in the display serif, and `stubsets.com` in mono. The right side is a 3×2 photo grid of the six most-seen acts with a large photo (letter tile when missing). `/portraits/*` already sends `Access-Control-Allow-Origin: *`, so the canvas stays clean.
- **Share page:** the public share page (`src/server/share/page.ts`) shows the same 3×2 collage above its list, using `/portraits/` URLs and nothing beyond what the page already lists.
- **Link preview:** when the owner of a share link turns on "Show artist photos in the link preview", the app renders the card and uploads the PNG (owner route, under 1 MB, type checked). It is stored in R2 at `share-cards/<share id>-<hash>.png` and served under `/s/<id>/card.png`. The share page then adds `og:image`, `og:title` and `twitter:card` tags. Turning the option off or deleting the share link removes the image. Default: off. `PUBLIC_PREFIXES` already covers `/s/*`, so `18-public-pages.md` gets a note about the new file.

## 7. Year in review story (screen)
- The year ticket on Stats gets a "Play your year" button. It opens a full-screen story that you swipe sideways (scroll-snap, with Previous/Next buttons, arrow keys and dots). It is sized 9:16 on phones and centred on desktop.
- A pure function `yearStory(events, year, portraits)` in `src/services/yearStory.ts` (tested) builds the cards from `yearInReview` and skips any card without data:
  1. **Totals:** shows, acts, venues and cities, on a solid wash with no photo.
  2. **Most seen this year:** the top acts tied at the highest count (at least 2), up to 3 stacked photos.
  3. **Closing the year:** the latest went event of the year that is named after one act, with that act's photo.
  4. **New faces:** the count of first-timers, plus a photo of the first-timer seen most often that year (at least 2 times).
  5. **The long run:** the all-time second most-seen act when it was seen this year (the top act is already first in the Ranking tiles), with its all-time count.
- A card whose act has no `urlLg` uses the solid wash with a letter tile. The year ticket stays as it is.

## Not changed
Parked ideas 3 and 5. Small avatars, Spotlight and the portrait resolver's existing pick and pace. No new genre, billing or verification logic.

## Slices
| Slice | Tag | What | Target files |
| --- | --- | --- | --- |
| 62.1 | CORE / DATA | Large variant: migration 0076, resolver and backfill, `urlLg` in the API, "Keep small" switch. Hold the PR until Charlie applies 0076. | `supabase/migrations/0076_portrait_large.sql`, `src/server/portraits/{spotify,resize,job,storage,routes,adminRoutes,memberRoutes}.ts`, `src/services/portraits.ts`, `src/components/CanonicalArtistEntry.tsx`, tests |
| 62.2 | UI / VISUAL | `PhotoBanner` and design-system entry | `src/components/ui/PhotoBanner.tsx`, `docs/design-system/*` |
| 62.3 | UI / VISUAL | Artist page with banner, post-its and show list | `src/components/ArtistPage.tsx`, `src/components/ArtistsView.tsx`, `src/services/nav.ts` |
| 62.4 | UI / VISUAL | Event header banner for single-act shows | `src/components/PosterHeader.tsx`, `src/components/EventDetail.tsx` |
| 62.5 | CORE / DATA | Ranking photo tiles view and layout helper | `src/services/rankingTiles.ts`, `src/components/RankingTiles.tsx`, `src/components/ArtistsView.tsx`, tests |
| 62.6 | UI / VISUAL | "Most seen" share card and share page collage | `src/components/ShareCards.tsx`, `src/server/share/page.ts` |
| 62.7 | CORE / DATA | Link preview image (upload, R2, og tags, option off by default) | `src/server/share/{routes,page,card}.ts`, `src/components/SharePanel.tsx`, `docs/architecture/18-public-pages.md`, tests |
| 62.8 | CORE / DATA | Year in review story | `src/services/yearStory.ts`, `src/components/YearStory.tsx`, `src/components/StatsView.tsx`, tests |
| 88.4 | UI / VISUAL | Upgrade Explore > Artists > Photos to 5-theme × 5-press poster studio, working filters, URL sync, Canvas 2D PNG export, and `/s/<code>/artists` | `src/shared/posterPresses.ts`, `src/services/artistPoster.ts`, `src/services/artistPosterCanvas.ts`, `src/components/RankingTiles.tsx`, `src/components/ArtistsView.tsx`, `src/server/share/artistsPage.ts`, `src/server/share/door.ts`, tests |
| 88.5 | UI / VISUAL | Remove redundant `GENRE:` chip from Artists Photos poster header (keep genre in masthead/ticker and `SEARCH:` chip only) | `src/services/artistPoster.ts`, `src/components/RankingTiles.tsx`, `src/services/artistPosterCanvas.ts`, `src/server/share/artistsPage.ts`, tests |

Order: 62.1 first (everything big depends on `urlLg`), then 62.2, then 62.3 to 62.8 in any order. 62.2 to 62.8 work against the wash and letter-tile fallback until 0076 is applied and the backfill has run. Each slice updates ARCHITECTURE.md (portraits and screens chapters) where it changes behaviour.

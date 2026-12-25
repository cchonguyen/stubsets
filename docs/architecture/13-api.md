# API

Part of [ARCHITECTURE.md](../../ARCHITECTURE.md).


| Method and path | Purpose |
| --- | --- |
| `GET /api/events` | Your events, newest first, plus a summary of each one's lineup lookup and the size of each confirmed lineup (`editions`) |
| `POST /api/events` | Save one typed line as an event (`{ text, editionId?, weekend? }`). With `editionId` (a tapped canonical edition) or an unambiguous Option 3B fast-Enter series match, the event is copied from that edition (`series`, `region`, `country`, `weekends`/Weekend N dates when known, venue, city; missing edition place resolves from attached festival series `Edition ?? Series`) and linked to its lineup; 404 if an explicit `editionId` is missing or not confirmed. Multi-match Option 3B returns disambiguation candidates without linking. Linked events skip research |
| `GET /api/editions/suggest?q=` | Up to 5 confirmed editions matching typed words across edition `name`, series `name`, `brand` and `aliases` (`{ editions: EditionSuggestion[] }`, `q` under 2 letters gives `[]`, debounced >=300ms on the client); single-weekend editions already logged are excluded while multi-weekend editions remain re-selectable |
| `GET /api/events/:id` | The event with its lineup job, confirmed edition and acts suggested from its name |
| `PATCH /api/events/:id`, `DELETE /api/events/:id` | Edit or delete an event |
| `GET /api/manage/canonical/format-fill`, `POST /api/manage/canonical/format-fill` | Owner. Fill Formats: preview the code-rule guesses for editions with an empty Format, then apply up to 4 per request (`{ editionIds }`), logged under `system:format-guess` and undoable |
| `POST /api/canon/review/:id/accept-format` | Owner. Accepts one `format_suggestion` (quoted page wording or a member's pick): the Format replaces the edition's, house rules are added, written through `writeEdition` and undoable; the item closes as resolved |
| `POST /api/events/:id/format` | Set the linked edition's shared Format and house rules (`{ format?, houseRules? }`, keys from `src/shared/formats.ts`). The owner writes; a member fills an empty Format or gets `{ proposed: true }` (a `format_suggestion` review item) |
| `POST /api/events/:id/details` | Run stage 1 research; `{ useGemini: true }` also has Gemini read the pages found (Check details, then "Deep search with AI"). Canonical editions also research multi-weekend dates (`researchEditionFacts`) |
| `POST /api/events/:id/details/pick` | Pick a suggestion (`{ candidateId }`) or dismiss them (`{}`) |
| `POST /api/events/:id/lineup` | Start stage 2 for the event (`{ lineupUrl? }`) |
| `POST /api/events/:id/lineup/paste` | Stage 2 from a set-times page the owner pasted (`{ url, text }`, owner only; the event needs a full date). Runs only the `pasted` source; the link is never requested |
| `POST /api/events/lineups` | Queue stage 2 for up to 5 events per request (`{ ids }`; Fill gaps sends up to 50 in chunks); skips events with a confirmed lineup, a lookup that is not `failed`, or no date. Jobs are not kicked: the worker or the Cloudflare cron runs them one at a time |
| `GET /api/events/:id/name-artists` | Parts of the event's name that MusicBrainz knows as artists, as suggestions |
| `POST /api/events/name-artists` | The suggestions from `GET /api/events/:id` for up to 500 events (`{ ids }`), from stored data only (`storedNameSuggestions`); returns `{ suggestions: { [eventId]: [...] } }` |
| `POST /api/events/:id/weather` | Look up the weather on the event's days; returns `{ event, note? }`, with a note saying why when there is none |
| `POST /api/imports/email` | Read ticket emails into review rows (needs `IMPORT_TOKEN`); returns counts read, unreadable, ignored and changed |
| `GET /api/imports` | Review rows from your email, newest first |
| `POST /api/imports/add` | Add the ticked rows as events (`{ ids }`); rows already in your log are not added again, and rows still ahead are added as upcoming (`attendance: 'planned'`) |
| `POST /api/imports/merge` | Merge a row into an event you entered (`{ id, eventId }`): fills only the event's empty date, venue, city and price from the email and links the row; returns `{ event, import, filled, kept }` |
| `GET /api/imports/facts/:eventId` | Ticket facts for one event's ticket stub, from the email import it came from or was merged into: `{ facts: { seller?, orderLast4?, tickets? } \| null }`. Never the total, price, names or messages |
| `POST /api/imports/unmerge` | Undo a merge (`{ id }`): clears the fields it filled that still hold the email's value and puts the row back on the list |
| `POST /api/imports/skip` | Leave rows out: not attended or not a show (`{ ids }`), or put them back (`{ ids, restore: true }`) |
| `GET /api/imports/scan` | Check email: whether it is set up and Gmail connected, the account, and how far mail has been read |
| `POST /api/imports/scan` | Read the next few new ticket emails into review rows; returns counts read, remaining and added (409 when Gmail needs connecting) |
| `GET /api/gmail/connect`, `GET /api/gmail/callback` | Connect Gmail (Google sign-in, read-only); the callback also finishes the Google Sheets sign-in |
| `GET /api/sheets` | Google Sheets sync: whether it is set up and signed in, the account, and the linked sheet |
| `GET /api/sheets/connect` | Sign in to Google Sheets |
| `POST /api/sheets/link` | Link a sheet (`{ url }`) or make a new one (`{ create: true }`) |
| `POST /api/sheets/unlink`, `POST /api/sheets/disconnect` | Unlink the sheet, or sign out |
| `GET /api/sheets/values` | The linked tab's cells (unformatted), their `version`, and the rows last written there (`base`) |
| `PUT /api/sheets/values` | Replace the tab with `{ rows, version }` and keep the rows as the next base; 409 when the tab changed since that version |
| `GET /api/places/cities?q=` | City suggestions as `City, ST` (Open-Meteo geocoding, cached in memory) |
| `GET /api/places/guess?city=&region=&country=` | The state and country of a stored city when one place clearly fits (`placeGuess`): `{ guess: { city, region, country, label, places } \| null, note? }`. Never saved here |
| `GET /api/places/point?city=&country=` | Where a stored city is, for the map: `{ lat, lon, match }` where `match` is `exact` (the state or country you wrote matched) or `name` (the biggest place by that name); `null` when a state or country you wrote matches nothing (Open-Meteo geocoding, `cityPoint`, cached in memory) |
| `GET /api/artist-genres` | Stored artist genres, whether a genre map has been uploaded, every genre you can pick, whether a CSV upload can be undone, the genre vocabulary, the taxonomy and the genre map (`{ genres, hasMap, known, csvUndo, vocabulary, levels, relations, map }`; `csvUndo` is `{ at, count }` or `null`; `levels` are the families and macros, `relations` every link). The owner also gets `vocabularyChanges` and `collisions`; a member never does |
| `GET /api/artist-genres/csv/export` | The acts you can give genres as a CSV download (UTF-8 with BOM, `artists-and-genres-YYYY-MM-DD.csv`) |
| `POST /api/artist-genres/csv/preview` | Checks an edited CSV's rows (`{ rows: [{ line, name, mbid, newGenres, stamp }] }`, up to 5,000 rows with new genres); saves nothing; returns `{ changes, skipped }` |
| `POST /api/artist-genres/csv/apply` | Saves the matched, not-stale rows (`{ rows, overwrite: [keys] }`) and records the undo for this upload; returns `{ saved, skipped, batchId }` |
| `POST /api/artist-genres/csv/undo` | Puts back the latest CSV upload; rows edited since are left alone; returns `{ restored, leftAlone }` (400 when there is no upload to undo) |
| `POST /api/artist-genres/music-story` | Upload music-story's `artist_genres.json` (up to 25 MB): keeps its genre map and the genres of acts you saw; returns `{ matched, seen, inFile, mapTags }` |
| `PUT /api/artist-genres/:key` | Your own genres for a seen act (`{ styles }`, up to 10, 60 characters each), or `{ reset: true }` to drop them; returns `{ row }` |
| `POST /api/artist-genres/musicbrainz` | MusicBrainz genres for up to 5 seen acts (`{ keys }`), read through the genre map; returns `{ genres }` (400 before a genre map is uploaded) |
| `POST /api/artist-genres/vocabulary/:operation` | Owner only (a member gets 403, "Only the owner changes the genre list."). One genre change through `genre_vocabulary_write`. Body by operation: `create` (`name`, `parent`), `rename` (`genre`, `name`), `alias-add` and `alias-remove` (`genre`, `alias`), `parent` (`genre`, `parent`), `family` (`genre`, `family`), `umbrella-add` and `umbrella-remove` (`genre`, `umbrella`), `spelling` (`key`, `spelling`), `relation-add` (`source`, `target`, `type`, `weight`), `relation-remove` (`source`, `target`, `type`), `relation-weight` (`source`, `target`, `type`, `weight`), `merge-preview` (`drop`, `keep`) and `merge` (`drop`, `keep`). Returns `{ change }` (`merge-preview` returns `{ plan }`, `merge` returns `{ plan, change }`); an unknown operation is 404 |
| `POST /api/artist-genres/vocabulary/undo/:id` | Owner only. Undoes one vocabulary change in `genre_changes`; refused when those genres changed since. Returns `{ change }` |
| `POST /api/artist-genres/vocabulary/csv/preview` | Owner only. Checks a genre file (`{ rows }`, one row per genre with `genre`, `group`, `otherSpellings` and, for a tree, `family`, `macro`, `tier`, `secondaryFamilies`); saves nothing; returns `{ preview }` |
| `POST /api/artist-genres/vocabulary/csv/apply` | Owner only. Applies the same rows when the preview has no errors, as one logged change (`taxonomy-import` for a tree, else `create`). Returns `{ preview, change }`; `change` is `null` when nothing differs |
| `POST /api/artist-genres/relations/csv/preview` | Owner only. Checks a links file (`{ rows }`, each with `source`, `target`, `type`, `weight`, `origin`); saves nothing; returns `{ preview }` |
| `POST /api/artist-genres/relations/csv/apply` | Owner only. Replaces the stored links of each (type, origin) pair in the file and logs one `relations-import`. Returns `{ preview, change }`; `change` is `null` when nothing differs |
| `GET /api/lineup/status` | Store kind, which sources are configured, the call quota and a `reader` block (omitted when no reader is configured). Everyone gets `provider`, `model`, `thinkingLevel`, `enabled`, `breaker` (`open`, `until`, `failures`), `callsToday` and `callsMonth`. The owner also gets `spendTodayUsd`, `spendMonthUsd`, `caps` (day and month dollars, calls per job, input chars, output tokens), `logWriteFailuresToday` and `recent` (the last 20 `ai_calls` rows, with no page text). There are no recall routes: recall is a local CLI that never runs in the app |
| `POST /api/lookups` | Start a lookup without an event (kept for scripts); returns the job (already `needs_review` on a cache hit) |
| `GET /api/lookups`, `GET /api/lookups/:id` | Job list and detail with log and candidate lineup |
| `GET /api/lookups/reader-refresh`, `POST /api/lookups/reader-refresh` | Owner only. One-time Muse refresh (`docs/specs/muse-free-week.md`): GET returns counts, progress of queued refresh jobs and past Deep searches; POST queues the next 8 refresh jobs and returns `remaining` (409 unless Muse is live) |
| `GET /api/manage/canonical/lookups` | Owner only. Recent jobs with no saved event, newest first (the Global archive's Lookups list) |
| `GET /api/manage/canonical/editions` | Owner only. Lean edition headers (`getEditionHeaders`, `{ editions, total, hasMore }`) filtered by search/status without loading full act lists; includes `seriesKind` and resolved place fields. Optional paging: `offset` (default 0), `limit` (1 to 50 when given; without it the first 200 as before), `sort` (`recent` default, `az`, `za`); the response adds `offset`. `total` counts all matches before paging |
| `GET /api/manage/canonical/editions/:id` | Owner only. One edition as a record via `edition_lineup_facts` SQL RPC: its facts (`seriesSlug`, `seriesKind`, `brand`, `region`, `weekends`, etc.; missing edition place resolves from attached festival series `Edition ?? Series`), and its acts with billing, B2B, set, days, stages, set times and sources (`{ edition }`) |
| `PATCH /api/manage/canonical/editions/:id/facts` | Owner only. Edit name, `startDate`, `endDate`, `venue`, `city`, `region`, `weekends`, `seriesSlug` with a required `sourceNote` (400 without one, 404 for no such edition). A blank fact is stored as null. Writes `event_editions` only (`{ edition }`) |
| `POST /api/manage/canonical/editions/:id/merge` | Owner only. Merge this edition into a target edition (`mergeCanonicalEditions`), with optional `"Combine dates into Weekend 1 & Weekend 2"` preserving `logged_events.weekend` |
| `GET /api/manage/canonical/series` | Owner only. List canonical `event_series` summaries (`SeriesSummary[]`) with `kind` (`'festival' | 'tour'`). With no `limit` it returns up to 5,000 (`limit` caps there too); the response adds `total` (the number of series returned) |
| `POST /api/manage/canonical/series` | Owner only. Create a canonical series (`name`, `kind` (`'festival' | 'tour'`, default `'festival'`), `brand`, `aliases`, `city`, `region`, `country`; place null for tours) |
| `PATCH /api/manage/canonical/series/:slug` | Owner only. Edit a canonical series (`name`, `kind`, `brand`, `aliases`, `city`, `region`, `country`; switching to tour clears place), or attach/detach editions (`seriesSlug`) |
| `POST /api/manage/canonical/series/:slug/merge` | Owner only. Merge source canonical series into target (`merge_canonical_series`), moving editions and absorbing aliases |
| `POST /api/manage/canonical/confirm` | Owner only. Merge (or with `replace: true`, replace while carrying over existing surprise guests) an edition into the catalog. Without `apply: true` it returns the diff only (`{ applied: false, diff }`, including `removed` when `replace: true`); with it, it writes. When `jobId` references a canonical lookup with candidates, matched acts preserve verified source citations, `schedule`, `slotId`, `alias`, and `b2b`, and `job.candidate` is cleared on confirm |
| `PATCH /api/manage/canonical/artists/:key` | Owner only. Rename a catalog artist (`name`); its old name becomes an AKA |
| `POST /api/manage/canonical/artists/:key/merge` | Owner only. Merge this artist into `into` (an artist key); the target's MBID wins, else the source's |
| `POST /api/manage/canonical/artists/:key/aliases` | Owner only. Add an AKA (`name`) |
| `DELETE /api/manage/canonical/artists/:key/aliases?name=` | Owner only. Remove an AKA |
| `POST /api/manage/canonical/artist-cleanup/preview` | Owner only. Dry-run preview of a 15-column artist entity cleanup CSV (`canonical_artist_cleanup(..., p_dry_run => true)`, migration 0061) |
| `POST /api/manage/canonical/artist-cleanup/apply` | Owner only. Single-transaction apply of a 15-column artist entity cleanup CSV (`canonical_artist_cleanup(..., p_dry_run => false)`, migration 0061) |
| `GET /api/manage/canonical/same-artist` | Owner only. "Same artist?" list: MusicBrainz ID clashes (`artist_id_collisions`), near-miss names and " x " names whose halves are stored, minus pairs in `artist_not_same` and pairs whose artists hold different MusicBrainz or Spotify IDs (migration 0074, docs/specs/artist-data-hygiene.md) |
| `POST /api/manage/canonical/same-artist/merge` | Owner only. `{from, into}`: one `merge_duplicate` row through `canonical_artist_cleanup` (keeps the old spelling as an alias); 409 with the reason when the cleanup cannot resolve it |
| `POST /api/manage/canonical/same-artist/split` | Owner only. `{key}`: splits an " x " name into its halves as a b2b (`split_multi_artist`; halves not stored yet are added) |
| `POST /api/manage/canonical/same-artist/different` | Owner only. `{kind, keys}`: remembers the pair (or the combined act with each half) in `artist_not_same` so it never comes back |
| `POST /api/lookups/:id/run` | Retry now |
| `POST /api/lookups/:id/stop` | Owner only: stop a queued or waiting lookup (it becomes `failed`, "Stopped by you."); Retry still works |
| `POST /api/lookups/:id/confirm` | Save the reviewed lineup and learning data, and the event's seen acts |
| `GET /api/manage/brands` | Owner only. Brands with `seriesCount`, `editionCount` and `series` (each series' `slug`, `name` and shared `editions`, newest first: `id`, `name`, `year`, `startDate`, `status`) for each (`{ brands }`). The Brands tab lists them as links, folded per brand (docs/specs/brand-links.md) |
| `PATCH /api/manage/brands/:id` | Owner only. Rename a brand (`{ name }`); its old name stays as an alias. Returns the change, which can be undone |
| `PATCH /api/manage/brands/:id/organization` | Owner only. Set the brand's organization (`{ organizationId }`, or null to detach) |
| `POST /api/manage/brands/merge` | Owner only. Merge a brand into another (`{ sourceId, targetId }`): moves its series and aliases |
| `POST /api/manage/brands/history/:id/undo` | Owner only. Undo a brand change, if nothing has changed since |
| `POST /api/manage/canonical/editions/:id/find-lineup` | Owner only. Start a Clashfinder / lineup lookup for an edition (`{ job }`, 201), including reloading an edition that already has acts (`replaceConfirmed` skips the cached-edition shortcut and binds `editionId`/`editionKey`). Uses the series' stored Clashfinder slug for the year when there is one, unless `{ lineupUrl }` gives a page (non-festival editions require `lineupUrl`). The result waits in Lookups for review |
| `POST /api/manage/canonical/editions/:id/paste-sets` | Owner only. Set times pasted with their page link (`{ url, text }`, docs/specs/pasted-set-times.md) for any edition with a full date. Runs only the `pasted` source, keeps the edition's acts, and the result waits in Lookups for review |
| `GET /api/editions` | Confirmed and draft editions |

## Tour import (owner only)

- `POST /api/manage/canonical/tours/import/dry-run`: body `{ csv, seriesSlug | null, seriesName, primaryArtists }`. Parses and classifies every row. Changes nothing. Returns the row outcomes, name check list, new artists and venues, and warnings.
- `POST /api/manage/canonical/tours/import/commit`: body as above plus `batchId`, `filename`, `lines` (up to 10 file line numbers per request), and `decisions` (`moves` for D4 choices, `picks` for candidate editions, `names` for artist check-list answers). The server re-reads the file and re-runs the dry run, then commits the chosen rows through `writeEdition` and one `tour_commit` call. Send the same `batchId` for every chunk of one file. A re-upload adds nothing.

Both routes return 400 for an input problem (bad file, missing column, bad role) and 403 for a non-owner.

## Festivals import (owner only)

Many festivals in one file, with brand and organizer (docs/specs/festivals-import.md). Every write is logged in `festival_import_batches` and `festival_import_changes` (migration 0078).

- `POST /api/manage/festivals-import/dry-run`: body `{ csv, filename }`. Groups rows by festival and city, matches organizers, brands and series, and lists fills, conflicts and row outcomes. Changes nothing.
- `POST /api/manage/festivals-import/commit`: body `{ csv, filename, batchId | null, lines, decisions }`. At most 10 file lines per request. `decisions` holds `ticks` (conflict keys where the file value wins), `picks` and `sameEvent` (edition choices by line), `moves` and `names`. The first chunk starts a batch and returns its `batchId`; send it with every later chunk. Rows the request budget did not reach come back in `pendingLines`. Re-sending a chunk adds nothing.
- `GET /api/manage/festivals-import/batches`: imports, newest first, with counts only.
- `POST /api/manage/festivals-import/batches/:id/undo`: body `{ after }`. Takes back up to 10 changes, newest first. Send `next` back as `after` until it is null. Anything changed since is kept and listed in `kept`; organizers the file made stay (shared organizer records are never deleted) and are listed in `organizersLeft`.

The routes return 400 for an input problem, 403 for a non-owner, 404 for an unknown batch, 409 for a chunk sent to an undone batch, and 503 when the database is not configured.

### Set types (docs/specs/special-set-types.md)
- `POST /api/events/:id/set` `{ artistKey, slotId?, set }`: an act's set type on the linked edition. Owner writes or clears; a member fills an empty set, otherwise `{ personal: true }` and the pick stays on their seen act. Logged and undoable (`actSet` change).
- `GET /api/manage/canonical/set-notes` (owner): shared acts whose set note names no set type. `POST /api/manage/canonical/set-notes/fix` `{ editionId, artistKey, slotId?, fix: 'clear' | 'show' }` (owner): clears the note or keeps it as `presents <name>`.

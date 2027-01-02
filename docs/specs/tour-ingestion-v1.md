# Tour ingestion v1: tour CSV import, artist and place matching, tour ledger

Status: **Built** (slices 54.1 to 54.17, 54.1276 to 54.1288; migration `0065`), including follow-ups 54.12 to 54.14. See `docs/README.md`.

Source: Charlie's draft "tour-ingestion-v1" (2026-11-28), corrected by the pre-build audit (`/mnt/project-files/audits/tour-ingestion-v1-audit.md`, project files). The audit checked the draft against `main` and, read-only, the live database. Every table and column below is the real one.

## Why

Tours have no good way in. A tour is dozens of nights in many cities, and today each night arrives only one at a time: a member's own entry, a ticket email, or a lineup lookup. Matching works from series and edition names, so "Max Styler at the Shrine in 2026" finds nothing unless the typed words appear in an edition name.

v1 adds three things:
1. **Import.** The owner uploads a whole tour as one CSV, sees a dry run, and commits it into shared editions.
2. **Matching.** The capture bar matches an artist plus a place ("Max Styler at the Shrine in 2026", "Max Styler Chicago 8/1/2026") against tour stops.
3. **Ledger.** The owner sees a tour as a list of nights: the stop rows, the linked festivals, the unlinked placeholders and the missing-night reports.

This follows Charlie's 2026-11-27 rule that matching entries strengthen shared editions instead of splitting canon into "mine" and "theirs".

## Decisions

Charlie decided these on 2026-11-28 (thread "Audit the tour import spec"):

| # | Decision |
| --- | --- |
| D1 | Acts from a tour CSV carry the owner's curation source (`extractor: 'admin_curation'`, `src/server/lineup/canonicalIngest.ts`) with the batch id and the row's `source_url`. New editions are saved `verified`, and a matched `provisional` night is promoted to `verified`: the owner reviewed the list and its sources, so it is the owner's word, as an owner confirm in canonical ingest is (Charlie, 2026-11-28, replacing the first answer of provisional). A verified night stays as it is. |
| D2 | When a member picks a date that is not on the tour, the owner gets a `review_queue` row (kind `tour_stop`) holding the series, date and venue text only. No member id. `review_queue.event_id` may point at the member's event, so the event can be linked once the night is added. |
| D3 | A residency is a tour series (`event_series.kind = 'tour'`). Its nights are marked `stop_type = 'residency'`. `kind` gains no new value. |
| D4 | Whether two runs of shows are one tour is the owner's call, not a rule. The upload lets the owner pick or create the target series. An existing edition that belongs to another series is shown in the dry run with a per-edition choice, "Move into this tour" or "Link only". For Max Styler, "Max Styler 2026 World Tour" is its own series. The 2026-10-03 Shrine night moves into it, and the 2025-06-26 Sound Nightclub show stays in "Max Styler". |
| D5 | In `headliner` and `lineup`, a pipe (`|`) separates sets and a B2B mark (`b2b`, `b3b`, `back to back`, `vs`; `splitB2bSet` in `lineup/actName.ts`, " x " never) joins a B2B inside one set. Each act in a B2B is checked and linked on its own and stored with the others' keys in `b2b`. Example: "Max Styler|SG Lewis" on 2026-11-15 is two separate sets; "William Black b2b Blanke" is one set of two artists. |
| D6 | A multi-day festival where the act's day is unknown is one row with `date` and `end_date`, never one row per night. |

Kept from the draft:
- Additive re-uploads: new nights are added and blank fields filled. Nothing missing from a newer file is deleted or cancelled.
- Festival rows only link to festival editions. A `festival_slot` row never creates an edition.
- Matching uses stop-level acts (`performances`), so a leg partner never matches the other legs' nights.
- Auto-linking credits only the artist the person typed. Other acts appear as the existing "+ Add" chips.
- No model call anywhere in import or capture.

## Out of scope for v1

- Public or member-facing tour pages.
- Fetching tours from an API or web search inside the app.
- Re-opening events that are already linked when new nights arrive.
- Creating festival editions from tour rows.
- Batch rollback and the coverage badge, which are a later slice (54.11).

## Data model (migration `0065_tour_ingestion.sql`)

One additive, idempotent file. Charlie applies it, and the slices that need it wait until he says so. Every new table has row level security on, with no policies and no anon or member grant: the server's service key does all reads and writes. Functions get `revoke execute ... from public, anon`, as in `0025_function_lockdown.sql`. `tests/migration0065.test.ts` checks this the same way `tests/migration0060.test.ts` does.

### Extensions and normalizer

```sql
create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;
```

Both are available on the live project but not installed (checked 2026-11-28). Supabase puts extensions in `extensions`, so nothing may reference `public.unaccent`.

The stored match keys are computed in TypeScript with `normalizeName` (`src/server/lineup/text.ts`), the way `venue_aliases.alias_normalized` already works. Postgres never computes a different key. Trigram indexes go on those stored key columns, so no immutable `unaccent` wrapper is needed.

### Existing tables reused

| Table | Change |
| --- | --- |
| `event_series` (PK `slug text`) | Add `coverage_status text not null default 'draft' check (coverage_status in ('draft','partial','verified_complete'))`, used from slice 54.11. `kind` is unchanged (`festival`, `tour` or empty, migrations 0046 and 0053). |
| `event_editions` (PK `id text`) | No new column. Tour stops are ordinary editions: `series_slug` is the tour, `subject_key` is the artist key, and `venue_id` is the shared venue. The existing occurrence index `(start_date, venue_id, subject_key)` is the duplicate guard. |
| `performances` (PK `edition_id, artist_key`) | No change. Imported acts are written by `upsertEdition` through `writeEdition`. |
| `canonical_artists` (PK `key text`) | Add `trgm` GIN index on `key`. |
| `canonical_venues` (PK `id text`) | No change. |
| `venue_aliases` (`venue_id text`, `alias_normalized text`) | Add nullable `alias text` (the spelling as typed, for display) and a trigram GIN index on `alias_normalized`. Colloquial names ("the Shrine", "Shrine LA") become rows here. One alias may point at two sibling rooms, which the existing unique key `(alias_normalized, venue_id)` already allows. |
| `logged_events` (PK `id text`) | Add `excluded_edition_ids text[] not null default '{}'`. Ambiguous candidates go in the existing `details` JSON (`status`, `candidates`), not new columns. |
| `review_queue` | Allow kind `tour_stop` in the check constraint. The payload holds `{ seriesSlug, date, venueText }` and nothing personal. |

### New tables

```sql
create table if not exists public.tour_import_batches (
  id uuid primary key default gen_random_uuid(),
  series_slug text not null references public.event_series(slug) on delete cascade,
  actor text not null,                 -- 'owner:<id>', same form as edition_changes
  filename text,
  row_count integer not null,
  summary jsonb not null default '{}', -- counts per outcome; no row text
  created_at timestamptz not null default now()
);

create table if not exists public.tour_edition_links (
  id uuid primary key default gen_random_uuid(),
  series_slug text not null references public.event_series(slug) on delete cascade,
  edition_id text references public.event_editions(id) on delete set null,
  stop_type text not null check (stop_type in ('headline_stop','festival_slot','residency','support_slot')),
  leg_name text,
  weekends int[] not null default '{}',  -- which weekends of a multi-weekend festival
  placeholder_date date,
  placeholder_end_date date,
  placeholder_event_name text,
  placeholder_city text,
  placeholder_region text,
  placeholder_country text,
  placeholder_key text,                  -- normalizeName(event name) + '|' + date, computed in code
  status text not null default 'scheduled' check (status in ('scheduled','postponed','cancelled')),
  source_url text,
  notes text,
  needs_location_review boolean not null default false,
  import_batch_id uuid references public.tour_import_batches(id) on delete set null,
  created_at timestamptz not null default now(),
  check (edition_id is not null or placeholder_date is not null)
);
create unique index if not exists tour_edition_links_edition_uidx
  on public.tour_edition_links (series_slug, edition_id) where edition_id is not null;
create unique index if not exists tour_edition_links_placeholder_uidx
  on public.tour_edition_links (series_slug, placeholder_key) where edition_id is null;

create table if not exists public.series_artists (
  series_slug text not null references public.event_series(slug) on delete cascade,
  artist_key text not null references public.canonical_artists(key) on delete cascade,
  role text not null check (role in ('headliner','co_headliner','leg_partner')),
  leg_name text not null default '',
  primary key (series_slug, artist_key, leg_name)
);

create table if not exists public.tour_changes (
  id uuid primary key default gen_random_uuid(),
  table_name text not null check (table_name in ('tour_edition_links','series_artists')),
  row_key jsonb not null,
  old_value jsonb,
  new_value jsonb,
  actor text not null,
  reason text,
  import_batch_id uuid,
  undone_at timestamptz,
  created_at timestamptz not null default now()
);
```

`tour_changes` is append-only like `artist_genre_changes` (0059): a trigger refuses delete, and allows an update only to set `undone_at`. `merge_canonical_series` (0046) is extended to re-point `tour_edition_links` and `series_artists` when two series merge.

The SQL functions in the same file:
- `tour_suggest(p_artist_keys text[], p_place text, p_from date, p_to date, p_exclude text[], p_limit int)` returns the edition headers for the capture bar, ranked by trigram distance. It sets `pg_trgm.word_similarity_threshold` with `set_config(..., true)` inside the function, because the app reaches Postgres only through `supabase-js` and a `SET LOCAL` would not survive between calls.
- `tour_commit(p_batch jsonb)` writes links, credits and change rows in one transaction, once `writeEdition` has saved the editions.

## Feature 1: tour CSV import

### File format

The canonical header has 15 columns:

```
tour_name,leg_name,headliner,date,end_date,event_name,venue,city,region,country,stop_type,lineup,status,source_url,notes
```

The parser also accepts a header that leaves out `end_date` and `event_name` (all three benchmark files were written that way). On a `festival_slot` row with no `event_name` column, `venue` is read as the event name and the venue stays empty. Nothing is ever parsed out of `notes`.

| Column | Rule |
| --- | --- |
| `tour_name` | Optional. Blank (or the column left out) means the series picked in the upload header. Otherwise it must fit that series ignoring case, accents and punctuation, or be a shorter or longer form of it ("2026 World Tour" for "Max Styler 2026 World Tour", `tourNameFits`); any other name is an `invalid_row`. |
| `leg_name` | Optional. Never copied into an edition name (it can look like "Weekend 1", which `weekendFromName` would read as a weekend). |
| `headliner` | Required. A pipe separates sets and `b2b` joins a B2B inside one set (D5). |
| `date`, `end_date` | ISO `YYYY-MM-DD`. A missing date or a bad format is `invalid_row`. `end_date` is only for a multi-day festival where the act's day is unknown (D6). Dates are never inferred. |
| `event_name` | A festival or branded event name. Blank for an ordinary night. |
| `venue` | Required for `headline_stop`, `residency` and `support_slot`. Optional for `festival_slot`. |
| `city`, `region` | A blank city sets `needs_location_review` and is never guessed. A known venue may fill an empty city by the existing rule (`docs/specs/venue-location-fill.md`). |
| `country` | Normalized to ISO-3166-1 alpha-2 from a full name table in code ("USA" → US, "UK" → GB, "South Korea" → KR, and so on). A country it does not recognize stays as typed and is flagged in the dry run. |
| `stop_type` | One of `headline_stop`, `festival_slot`, `residency`, `support_slot`. Anything else is `invalid_row`. |
| `lineup` | Other acts, pipe-separated. Never guessed: blank stays blank. |
| `status` | `scheduled` (default), `postponed` or `cancelled`. `completed` is read as `scheduled`. |
| `source_url` | A URL, or the word `poster`. Stored on the link and in the act's curation source. |
| `notes` | Free text. Set modifiers taken out of artist names are added here. |

Parsing uses `parseCsv` (`src/services/listImport.ts`), with no new dependency. Set modifiers in parentheses ("(Extended Set)", "(DJ Set)", "(Live)", "(Open to Close)", "(Sunset Set)") come off the artist name and go to `notes`, and to the act's `set` where `seen.ts` already knows the value. B2B names resolve through the existing collaboration and alias logic (`src/server/entities/collaborations.ts`, `artist_aliases`, `entity_aliases`).

### Dry run

`POST /api/manage/canonical/tours/import/dry-run` (owner only) takes the parsed rows plus the upload header: the target series (an existing slug, or a new tour series name) and the tour's primary artists with their roles. It changes nothing and returns one outcome per row.

| Outcome | When |
| --- | --- |
| `create_edition_and_link` | A `headline_stop`, `residency` or `support_slot` with no matching edition. |
| `enrich_existing_edition` | `matchEdition` (`src/server/canon/match.ts`) finds the same occurrence: same date, same venue (by alias), same subject. When it finds nothing, a shared night on that date at a close venue also matches: one name is the other with words added, so "Exposition Park" matches "Exposition Park South Lawn" (Charlie, 2026-11-28). The headliner's own night wins when several fit, and two or more left go to the owner to pick. Shows the blank fields it would fill, and whether the edition belongs to another series (the D4 choice). |
| `link_existing_festival` | A `festival_slot` whose event name or venue matches a festival edition, and whose date (or date range) falls inside that edition's dates or weekends (`editionCoversDate`). A name match alone never links. |
| `collapse_festival_duplicate` | A second row resolving to the same festival edition in the same file. Its notes are merged and its weekend is added to `weekends`. |
| `create_festival_placeholder` | An unmatched `festival_slot`, stored with `edition_id` empty. |
| `invalid_row` | Missing date, bad stop type, tour name mismatch, or no headliner. |

Name matching for artists and venues:
- An exact normalized name, or an existing alias, maps on its own.
- Trigram similarity of 0.60 or more without an exact hit goes to one collapsible "Check these names" list. The owner picks "Same as …" (optionally saving the alias) or "New".
- Below 0.60, a new artist or venue is created, named exactly as written.

A similarity score never maps a name by itself: short names like "Kx" and "Kx5" score high and are different acts.

Warnings in the dry run:
- **Recycled link:** one single-event URL (`music.apple.com/*/concerts/ce.*`, `ra.co/events/*`, `ticketmaster.com/event/*`, `axs.com/events/*`) on rows in different cities or at different venues. The same URL on several nights of one event in one city is not a warning.
- **Missing city.**
- **Unknown country.**
- **Two venue records for one name.** Today Shrine Expo Hall, Bill Graham Auditorium and Red Rocks each have two `canonical_venues` rows.

### Commit

`POST /api/manage/canonical/tours/import/commit` takes the same body plus the owner's answers from the dry run. In order:

1. Write the batch row.
2. Save the alias and new-entity answers.
3. Save every edition through `upsertOccurrence` → `writeEdition`, actor `owner:<id>`, reason "Tour import <batch id>". Blank fields only; owner values are never overwritten. Acts carry the curation source (D1). D4 moves go through `writeEdition` too.
4. Call `tour_commit` for links, credits and change rows.

A re-upload of the same file changes nothing. A newer file adds nights and fills blanks.

`series_artists` holds only the primary artists the owner confirms in the upload header, with the role the owner picks. A row's headliner never becomes a tour artist, so SG Lewis on 2026-11-15 and CamelPhat on 2026-10-24 are not added. Roles are never read from list order (AGENTS.md, billing rule).

Each Worker request stays under 50 subrequests (`docs/architecture/16-hosting.md`). A large file commits in chunks of rows, the way Fill gaps sends lineups, and each chunk is its own call to the same batch.

### Upload screen

Global Archive gets a "Import a tour" entry on a tour series (`CanonicalArchive.tsx`), opening `TourImport.tsx`. It has:
- File pick, series pick and primary artists.
- The dry-run list, grouped by outcome, with the "Check these names" list and the warnings.
- Commit.
- "Copy AI prompt + CSV template", which copies the prompt below with the 15-column header. The prompt runs outside the app, in whatever assistant the owner uses.

```
Populate the CSV below with the full tour schedule for [ARTIST NAME] — [TOUR NAME / YEAR].

Rules:
1. Output only valid CSV in one code block, starting with the header row below.
2. One row per confirmed night. Split multi-night runs into separate rows. For a multi-day festival where the artist's day is not announced, output one row with date = first day and end_date = last day.
3. Leave event_name blank for ordinary club or headline nights. For festivals and branded events, put the event name in event_name and the physical venue in venue.
4. In headliner and lineup, use | only between separate sets. Write a B2B as one set with "b2b" (for example "Adam Ten b2b Max Styler"). Never put commas inside artist fields.
5. Take set notes like "(Extended Set)" or "(DJ Set)" out of artist names and put them in notes.
6. country is ISO-3166-1 alpha-2 (US, GB, CA, JP, KR, BR).
7. stop_type is one of headline_stop, festival_slot, residency, support_slot.
8. status is one of scheduled, postponed, cancelled.
9. Never guess support acts. Leave lineup blank when they are not announced.
10. Give each night its own source_url. Do not reuse one event's link for another city. Write "poster" when copying from a poster image.

Header:
tour_name,leg_name,headliner,date,end_date,event_name,venue,city,region,country,stop_type,lineup,status,source_url,notes
```

## Feature 2: matching what people type

This extends what is already built. It does not replace any of it:
- The capture-bar suggestions (`GET /api/editions/suggest`, `suggestEditions`).
- Enter without a pick (Option 3B, `docs/architecture/02-stage-1-capture-and-details.md`).
- The matchers in `src/server/canon/match.ts`.
- Candidate ranking and "Did you mean?" (`src/server/events/details.ts`, Stage 5).
- The Who I Saw "+ Add" chips.

### Parsing

`parseEventInput` (`src/server/events/parse.ts`) gains an artist and place split. AGENTS.md requires the capture parse to live there.

1. Take out a date (`YYYY-MM-DD`, `M/D/YYYY`, `M/D/YY`, `Mon D YYYY`) or a bare year (`20xx`).
2. Split what is left at the last ` @ `, ` at ` or ` in ` (whole words only) into artist words and place words. With no separator, try the longest leading run of words that matches a known artist, and treat the rest as the place.
3. Drop a leading "the" from the place, for alias lookup only.

### Lookup

`tour_suggest` returns editions where:
- An act in `performances` is one of the matched artist keys (artist names resolve through `canonical_artists` and `artist_aliases`).
- The place matches the venue name, a venue alias, the city or the edition name.
- The date matches the exact date or the year, inclusive of multi-day editions and weekends.
- The edition is not in the event's `excluded_edition_ids`.

The draft editions rule stays: a draft is never offered.

When an exact date finds nothing, a second call widens it to one day either side, to catch nights that run past midnight. The extra results are only choices, never an automatic link, because they move a date the person typed.

The debounce stays at 300 ms (ADR-005). One keystroke is one `tour_suggest` call.

### What happens on Enter

- **No match:** save as today. Stage 1 research runs as usual.
- **One match on an exact date:** link at once, as Option 3B does today. `seen` gets only the typed artist (`from: 'you'`). The other acts show as "+ Add" chips. The event shows "Linked: Max Styler · Shrine Expo Hall · Oct 3, 2026 · Change date".
- **One match from a year only:** link, as above, only when the artist has exactly one stop at that place in that year. Otherwise it is treated as several matches.
- **Several matches** (a residency, a festival plus an aftershow, or a same-day double booking): save with `details.status = 'ambiguous'` and `details.candidates`. Check details and Fill gaps show "N nights for Max Styler at Sphere in 2026: pick yours, or enter your own date."

### Change date

1. Unlink the event and add the edition to `excluded_edition_ids`, so auto-link and Option 3B never re-link it.
2. Show the tour's other nights at that place and in that year, plus "Different date".
3. A date that is not on the tour saves on the person's own event and adds one `review_queue` row (kind `tour_stop`, D2) for the tour, if the rejected edition belongs to one. An identical open row is not added twice.

## Feature 3: tour ledger

### v1

In Global Archive, a tour series' detail (`SeriesDetail` in `CanonicalArchive.tsx`) shows its nights in date order, grouped by leg. Each row has:
- date, event or venue, city, stop type
- headliner and other acts
- status and source link
- how many events are linked (a count; never who)
- badges: "Festival not linked", "Missing city", "Recycled link", "New from import"

Editing:
- **Inline edits** of date, venue, leg, status and acts go through `writeEdition` for the edition and `tour_changes` for the link. Each one is undoable.
- **Linking a festival placeholder** to an existing festival edition reuses `MergeEditionModal.tsx`'s picker. Merging duplicate stops reuses the existing edition merge (`POST /api/manage/canonical/editions/:id/merge`).
- **Missing-night reports** (`review_queue` kind `tour_stop`) appear in `AdminInbox.tsx`, with three choices:
  - Add to tour: create the edition, add the link, and link the reporting event if `event_id` is set.
  - Add as its own show: create the edition outside the tour, and link the event.
  - Dismiss: the person's event is untouched.

### Linked events

Linked events already read the edition's name, dates, venue, place and series live, unless the person overrode them (`resolveEvent`, `src/server/events/inherit.ts`). A person's Who I Saw acts are stored on their own event (`logged_events.seen`) and are never re-derived from the edition. Removing an opener from a shared lineup therefore never removes it from anyone's Who I Saw, and no extra "pinned" list is needed. A test in slice 54.8 keeps this true.

### Later (slice 54.11)

- The coverage badge and filter (Draft, Partial, Verified complete) on tour series.
- "Undo this import": undoes the batch's `tour_changes` and `edition_changes` rows. An edition created by the batch is removed only when no event is linked to it. Otherwise it is listed for the owner and kept.

## Tests and benchmark files

The three files Charlie supplied are checked in under `tests/fixtures/tours/` in slice 54.2. They are corrected per D5 and D6, and the copies are in the project files at `tour-ingestion/fixtures/`.

| File | Rows | Header |
| --- | --- | --- |
| `zedd-telos-tour.csv` | 21 | 13 columns |
| `illenium-odyssey-at-sphere.csv` | 11 | 13 columns |
| `max-styler-2026-world-tour.csv` | 84 | 14 columns (adds `end_date`; the three Recap nights are one row, 12-29 to 12-31) |

The tests run on the file store. Each test builds the editions it expects to find. The real data is not touched.

**Zedd, Telos Tour**
- A two-day "Zedd in the Park 2024" edition (2024-09-06 to 09-07, as Charlie confirmed): both Zedd in the Park rows link to it as one link, with "Sold out" kept in the notes and no new edition.
- A separate one-night "Zedd In the Park Official Afterparty" on 09-06 is not linked.
- Re-uploading the file creates no editions and no links.

**Illenium, Odyssey at Sphere**
- All 11 rows import as `residency` nights in a tour series, grouped into four legs.
- "Dab The Sky" stays one act.
- "Illenium Sphere 2026" gives 11 choices and links nothing.

**Max Styler, 2026 World Tour**
- Countries normalize: USA → US, UK → GB, Argentina → AR, Japan → JP, South Korea → KR, Egypt → EG, Uruguay → UY.
- CamelPhat (2026-10-24, `support_slot`) is not a tour artist, and neither is SG Lewis.
- "Adam Ten b2b Max Styler" and "Max Styler b2b Vintage Culture" are each one B2B set. "Max Styler|SG Lewis" is two sets.
- These same-day pairs all import, and an exact-date search on each gives two choices:
  - 2026-08-01: Lollapalooza and Radius
  - 2026-09-26: Portola and Audio SF
  - 2026-11-15: The Concourse Project and We Belong Here New Orleans
- The recycled-link warning shows for `ce.0c8967c4…` (Chicago and Dublin) and `ce.211d1553…` (London and Rotterdam), and not for the Recap link.
- Sounds of Quartzo (2026-06-04, blank city) imports with `needs_location_review`.
- A two-weekend "Coachella 2026" edition gets one link with `weekends = {1,2}`.
- An "Experts Only" edition on 2026-10-03 at The Gorge is not linked to the 09-19 New York row. That row becomes a placeholder.
- With a "Max Styler" edition already at Shrine Expo Hall on 2026-10-03 in another series:
  - the import enriches it, and offers the D4 move
  - "Max Styler at the Shrine in 2026" links to it, with only Max Styler in `seen`
  - Change date → 2026-10-04 adds it to `excluded_edition_ids` and writes one `tour_stop` review row with no member id
- "Max Styler Concourse Project 2026-11-14" offers the Seismic Dance Event night (if its venue is known) and the 2026-11-15 Aftershock as choices, and links neither on its own.

## Live data steps (after the build, owner-approved)

Charlie has already said yes to these. Each one runs through the logged, undoable path, and none of them runs before the import exists.
- Set "Zedd in the Park 2024" to 2024-09-06 to 09-07, with source note "Charlie, 2026-11-28: Zedd played both days".
- Import the three files. For Max Styler, create "Max Styler 2026 World Tour" and move the 2026-10-03 Shrine night into it (D4).

## Docs changed with the build

- `docs/architecture/12-data-model.md`: the new tables and columns.
- `docs/architecture/13-api.md`: the new routes.
- `docs/architecture/02-stage-1-capture-and-details.md`: the artist and place matching, and Change date.
- `ARCHITECTURE.md`.
- `.spec/DECISIONS.md`: an ADR for `tour_edition_links` as a secondary link beside `event_editions.series_slug`.

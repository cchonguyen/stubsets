# StubSets requirements

What this app is for, what it must and must not do, and the principles behind every design decision. [ARCHITECTURE.md](ARCHITECTURE.md) explains how the app works today; [AGENTS.md](AGENTS.md) lists the engineering rules. When they disagree, this document defines intent, and the other two are updated to match.

## 1. Purpose

StubSets helps one person remember **which events they went to** and **who they saw there**.

Everything else is secondary. Any feature that makes logging an event slower, or a lineup less trustworthy, is a regression even if it adds information.

Ranked goals:

1. **Remember the event.** Logging that you were at something takes seconds and never fails.
2. **Remember who you saw.** Record who you saw at any event, by hand or by ticking acts from a found lineup.
3. **Know the full lineup.** Find who else was on the bill, with a citation for every act, when asked.
4. **Remember the rest.** Companions, notes, rating, ticket price, days attended, and format—added whenever you want.
5. **Look back.** Browse your history by year, artist, series, and map, and export it as a spreadsheet.

## 2. Who uses it

- One person (the owner) by default—no social feeds or open sign-up.
- Two narrow sharing exceptions: a revocable read-only share page of past events, and (when `MULTI_USER` is enabled) invited friends who each keep their own private log. Nobody sees another member's rows; shared catalog tables never hold personal fields (companions, notes, rating, price, attendance). Member entries may create `provisional` shared editions (name, date, venue, city, state only) after accepting the member notice.
- Tens to a few hundred events over a lifetime; festivals can have 200+ acts. Used on a phone right after a show and on a laptop when catching up.
- The owner is not a developer and should never need to read logs, pick data sources, or manage quotas to use the app.

## 3. Principles

Ordered: when two conflict, the earlier one wins.

1. **Always verify, and label every inference.** Look for a source first. When none settles a field, an inferred value must have a stated reason, named inputs, and an "Inferred" label—never overwriting typed/verified values or guessing dates. Missing data stays empty. (Structural catalog inheritance—like a series's city, kind, or standalone edition / tour / brand headlining artists—is derived at read time from verified catalog links and always yields to explicit user or source values.)
2. **Capture beats completeness.** Saving an event never waits on research, quota, or network calls.
3. **Two stages, triggered separately.** Stage 1 records the event (name, date, place). Stage 2 finds the lineup only when asked. A failed or parked Stage 2 never affects Stage 1.
4. **Every fact has a source.** Every event field and lineup act records where it came from (you, or a cited URL + quoted span).
5. **Your word wins.** The app suggests; it never overwrites what you typed without your tap.
6. **Simple in, structured out, room to grow.** Input is one line of plain text; structured personal fields live on event detail.
7. **The world and you are separate.** Shared canonical editions/lineups live apart from personal event logs.
8. **Spend scarce capacity only where it pays.** Stage 1 relies on structured APIs and web search read in code; reader-model capacity is reserved for Stage 2 lineup reading (plus explicit "Deep search with AI" and bounded post-save rung-4 reads).
9. **No hardcoded knowledge.** No hardcoded lists of festivals, venues, or artists—improve or add source adapters instead.
10. **Delight comes from small, reliable moments,** not more screens: understanding a sloppy capture line, one-tap confirmation, an already-known lineup, and clean patterns when looking back.

## 4. Vocabulary

| Term | Meaning |
| --- | --- |
| **Event** | One entry in your personal log (attended, upcoming, or missed) with your personal details. |
| **Edition** | The shared canonical record of one occurrence in the world (e.g. EDC Las Vegas 2025, or a tour stop `CTRL ESCAPE – Los Angeles`) with its confirmed lineup. |
| **Series** | A recurring festival in a place (`EDC Las Vegas`) or a tour (`John Summit – CTRL ESCAPE`) that groups editions, remembers lineup sources, and informs type (`Festival` or `Concert`). |
| **Brand** | A festival franchise or event/label collective (`EDC`, `Dreamstate`, `Anjunabeats`, `Experts Only`, `Ophelia Records`, `Niteharts`) that groups series, holds organizers, and may link to curating/founding canonical artists. |
| **Act / Seen act** | A performer billed at an edition vs. an act you say you saw (can exist without any lineup lookup). |
| **Billing role** | *Headliner*, *Support*, or unstated. Explicit roles come from source wording or your choice; standalone `event_editions.artist_keys` (other acts stay neutral), tour `event_series.artist_keys` (other acts inherit support), and curated `brands.artist_keys` (other acts stay neutral) provide read-time structural headliner inheritance (`user > source > edition > tour > brand`). |
| **Type & Format** | **Type** (`Concert` / `Festival`) is computed from user choice, series kind, or day/act rules. **Format** (club night, warehouse, etc.) is a shared edition attribute with venue defaults. |
| **Source / Candidate** | Where a fact came from (you, or URL + quote) and unaccepted suggestions waiting for your tap. |

## 5. Stage 1: capture the event

- **R1.1–R1.3 (One-line capture):** Adding an event takes one line of text, parsed in code (never a model) into name, date/month/year, weekend tokens, and place. Only a name is required; saving stores your exact input immediately.
- **R1.4–R1.8 (Post-save research):** After saving, structured sources (Ticketmaster, setlist.fm, Clashfinder) and Brave web search verify dates and places as cited candidates. Confirmed matches fill empty fields; disagreements offer one-tap picks. "Look again" re-runs research; "Deep search with AI" (and bounded post-save rung-4 reads) may read fetched pages via the guarded reader without overwriting typed fields. No candidate is a valid outcome.
- **R1.9 (Editing & places):** Every field is editable later (becoming a "you" source). Venues and cities suggest past values and geocoded places; a venue linked to a place fills empty city/state/country on its events.
- **R1.10–R1.13 (Ticket emails):** Per-seller code parsers (never AI) read ticket confirmation emails read-only and list shows unticked for review, flagging refunds/cancellations and allowing undoable merges into existing events. Derived per-ticket price fills only unset/uncleared prices.
- **R1.14 (Upcoming events):** Future-dated events save as upcoming and stay out of all counts until you confirm "Did you go?" after the event ends.
- **R1.15 (Canonical editions):** Typing on the capture line offers verified canonical editions by name, series, brand, and aliases. Picking one links the event and inherits edition/series fields (without auto-ticking seen acts); unambiguous Enter auto-links, ambiguous matches offer 1-tap disambiguation. Linked edits are audited and undoable.

## 6. Stage 2: find who played

- **R2.1–R2.5 (Lineup lookup):** Triggered on demand from a saved event (or in batches of up to 50 from Table). Confirmed editions reuse stored lineups with zero network calls. Every proposed act cites a stored source document and verbatim quoted span. Festivals and single-artist shows use tailored source strategies.
- **R2.6 & R2.10 (Guarded reader & quota):** Every model call passes spend/rate guards and logs metadata (never page text). Out-of-quota jobs park with progress kept and resume automatically—never switching providers or falling back to heuristics.
- **R2.7–R2.9 (Review & billing):** Review lets you accept, rename, reject with reason, add missing acts, set billing/set modifiers, and tick who you saw; decisions teach future lookups (aliases, blocklist, source accuracy). Explicit billing is stored only from source marker words or your choice.

## 7. Your details

- **R3.1–R3.3 (Personal fields):** Seen acts, companions, notes, rating (1–5), ticket price/currency, and days attended live on event detail and never lengthen capture.
- **R3.2a (Format & Badges):** Format is a shared edition value (inheriting venue defaults when empty). Badges (including multi-stop tour callouts) are pure read-time functions of one person's own log, never stored or shared.
- **R3.4–R3.7 & R3.10–R3.12 (Acts, billing, type, sets & guests):** Seen acts group into **Artist** and **Supporting** (with explicit roles, source/past-act/MusicBrainz title suggestions, and read-time headliner inheritance from tour/brand artist links). Type (`Concert`/`Festival`) is computed (`User > Series kind > Day/Act rules`). Supports favorite sets, cited set times, B2B/set modifiers, and uncounted surprise guests.
- **R3.8 (Weather):** Historical weather from Open-Meteo archive is fetched on demand or once per canonical edition for unambiguous past dates/cities, stored with its URL.
- **R3.9 & R3.11 (Taxonomy, series & titles):** Events belong to optional Festival or Tour series, grouped under Brands (festivals/collectives) and/or Canonical Artists (solo/co-headline tours). Titles and ticket stubs follow event taxonomy concisely (Brand takes display precedence when both Brand and Artist exist; tour titles omit redundant artist prefixes and trailing years).

## 8. Views

- **Events (Home):** Capture bar, "needs you" prompts, summary tiles, Spotlight panel, upcoming/recent shows.
- **Event detail:** Taxonomy-consistent ticket stub header, field editing with source citations, seen acts, lineup lookup/review, and personal details.
- **Artists:** Everyone seen at attended events, with counts, roles, favorites, artist pages, and photo tile views.
- **Table & Fill gaps:** Sortable/filterable log (URL-bookmarked filters), bulk actions, Fill gaps mode, CSV import/export, and one-way Google Sheets sync.
- **Stats & Map:** Year-in-review, Year Story, series streaks/multi-stop tours, top artists/venues/cities/companions, and city/artist-trail map.
- **Manage:** Unified catalog & personal record management (Artists, Festivals/Series/Brands/Editions, Venues, Genres, People/Labels, Needs you, Activity) with bidirectional hierarchy navigation.
- **Public & Sample mode:** Marketing page at `/` and read-only sample demo at `/demo` (fictional data loaded dynamically only in sample mode, never mixed with real data).

## 9. Non-functional constraints

- **Free-tier architecture:** Hosted on Cloudflare Workers Free (45 subrequests, ~10 ms CPU/request) + Supabase Free (5 GB/mo uncached PostgREST egress) + Cloudflare R2 + free/prepaid API caps (no open bills). See [16-hosting](docs/architecture/16-hosting.md) and [08-sources](docs/architecture/08-sources.md).
- **Responsiveness & privacy:** Capture returns immediately; Stage 2 runs asynchronously. Put behind Cloudflare Access; personal data is scoped per member (with optional client-side vault encryption).
- **Quality gate:** `npm run lint --silent` and `npm test --silent` (including budget/egress ratchets) pass before every commit.

## 10. Out of scope & future ideas

- **Out of scope:** Open sign-up, social feeds, recommendations, ticket purchasing, inferring attendance from lineups, unreviewed email imports, scraping AXS.
- **Future ideas:** Event photo links/albums, bulk multi-line back-fill mode, setlist.fm setlist links per seen act.

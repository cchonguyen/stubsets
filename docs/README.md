# Docs index

Specs, plans and backlogs for StubSets. What the app is for is in [REQUIREMENTS.md](../REQUIREMENTS.md), how it works is in [ARCHITECTURE.md](../ARCHITECTURE.md) (sections in [architecture/](architecture/)), and the rules are in [AGENTS.md](../AGENTS.md). Harness state is in `.spec/`.

Statuses were checked against the code and `.spec/` on 2027-01-02.

## Current

Active specs, backlog items, and `AGENTS.md`-referenced specs:

| Doc | Status |
| --- | --- |
| [auto-verify-spec.md](auto-verify-spec.md) | Built (slices 2 to 5). `AGENTS.md` links its rules here. |
| [ingest-canon-plan.md](ingest-canon-plan.md) | Built (Slices 11.0 to 11.25). Personal-field encryption is still on hold. |
| [specs/tour-ingestion-v1.md](specs/tour-ingestion-v1.md) | Built (slices 54.1 to 54.17, 54.1276 to 54.1288; migration 0065), including follow-ups 54.12 to 54.14. |
| [specs/festival-import-v1.md](specs/festival-import-v1.md) | Built (slices 56.1 to 56.3): festival series upload through the tour import. |
| [specs/special-set-types.md](specs/special-set-types.md) | Built 2026-12-15 (slices 75.1 to 75.9): flag only special sets, 16 types read from the lineup's words, shared on the edition. Four ambiguous set notes wait on Charlie in Data health. |
| [specs/tour-names.md](specs/tour-names.md) | Built 2026-12-15 (slices 77.1 to 77.6, plus derived `Day N` / `Afterparty` stop names in slice 82.7): tour series and nights carry the tour name; nights `"<tour> – <city>"`. |
| [specs/event-taxonomy-and-hierarchy.md](specs/event-taxonomy-and-hierarchy.md) | Built (slices 82.1 to 82.7; migrations `0087`, `0102`): Brand/Artist › Series › Edition parent model (`brands.artist_keys`, `event_series.artist_keys`, `event_editions.artist_keys`), taxonomy-driven titles & ticket stubs, read-time structural headliner inheritance, bidirectional Manage breadcrumbs, and multi-stop tour callouts. |
| [specs/festival-logos.md](specs/festival-logos.md) | Built (migrations `0103`, `0104`): festival logos on `brands` (with `event_series` override), bounding-box `scale-down` WebP variants in R2, 3-mode `logo_treatment` (`full_color`, `mono_dark`, `mono_light`), client-side SVG rasterization, immutable undo retention, and `/logos/*` public serving. |
| [specs/gig-poster-studio.md](specs/gig-poster-studio.md) | Built 2026-12-29 (slices 87.1 to 87.3): client-side interactive 4-template Gig Poster Studio (`Swiss`, `Riso Bill`, `Tour Print`, `Thermal`), 5 ink/paper presses, deterministic Canvas 2D 4:5 and 9:16 PNG export, `Share-Safe` privacy default with local `Personal Keepsake` slots, and `Stats` / `YearStory` / `Share` integration. |
| [specs/pass2-db-architecture-refactor.md](specs/pass2-db-architecture-refactor.md) | Migrations through `0100` complete (including `source_documents.body` dropped after full R2 drain in PR #1853). |
| [specs/format-and-badges.md](specs/format-and-badges.md) | Built 2026-12-10 (slices 70.1 to 70.10; migration 0081) and Stats › Patterns upgraded 2027-01-01 (slices 88.16–88.17): Format is one shared edition value from a fixed list; badges worked out per person at read time, surfaced in the Patterns Graphic & Pictograph Data Studio. |
| [specs/manage-consolidation.md](specs/manage-consolidation.md) | Built 2026-12-09 (slices 67.1 to 67.11; migration 0079): one Manage tab row, one toolbar, paged sortable lists, Needs you and Activity tabs, real links, shared group projects. |
| [specs/festivals-import.md](specs/festivals-import.md) | Built 2026-12-09 (slices 65.1 to 65.10; migration 0078): one AI-filled CSV of many festivals (brand, organizer, editions, weekends) into the shared archive, with whole-import undo. |
| [specs/multi-organizer-brands.md](specs/multi-organizer-brands.md) | Built 2026-12-09 (slices 68.1 and 68.2; migration 0080): a brand can have several organizers; the festivals import splits organizer cells on &, /, x and +. |
| [specs/import-request-budget.md](specs/import-request-budget.md) | Approved by Charlie 2026-12-09 (import audit): each festivals and tour save request fits the Workers Free limits (50 calls, about 10 ms CPU); production-sized budget test, targeted reads on save. Built (slices 66.1 to 66.4); 66.5 background save only if saves fail again. |
| [specs/system-audit-optimizations.md](specs/system-audit-optimizations.md) | Built (slices 57.1 to 57.3): Cloudflare, Supabase, cron, and API/UI optimizations. |
| [specs/r2-egress-snapshots.md](specs/r2-egress-snapshots.md) | Parked 2026-12-22: optional future R2 offloads (shared catalog snapshots, genre reference bundle, public `/s/:code` share page cache, and `source_documents.body`) if Supabase egress or DB size warrants it. |
| [specs/artist-portraits.md](specs/artist-portraits.md) | Built (slices 59.1 to 59.8; migrations 0071, 0073): canonical artist portraits via MusicBrainz `url-rels` and Spotify `GET /v1/artists/{id}`. Wikidata/Wikimedia fallbacks and Ticket Stub Portraits deferred. |
| [specs/artist-photo-showcase.md](specs/artist-photo-showcase.md) | Built 2026-12-08 (slices 62.1 to 62.8; migrations 0076, 0101), §5 upgraded 2027-01-01 (slices 88.4–88.5), and Artist Dossier upgraded 2027-01-02 (slice 88.36): graphic `ArtistPage` dossier, event header banner, 5-theme shareable Artists Photos poster studio + Canvas 2D PNG export + `/s/<code>/artists`, share card and link preview, year in review. |
| [specs/brand-links.md](specs/brand-links.md) | Built 2026-12-08 (slices 63.1 and 63.2, no migration): Manage › Global archive › Brands lists each brand's series and all their editions as links, folded until tapped. |
| [specs/ticket-currency.md](specs/ticket-currency.md) | Built (slices 64.1 to 64.5; migration 0077): ticket prices keep their currency (CA$, €, £), with a rough US figure from daily cached rates. |
| [specs/artist-data-hygiene.md](specs/artist-data-hygiene.md) | Built (slices 60.1 to 60.8; migrations 0072, 0074): letter folding, `" x "` guard, key guard, ambiguous matches, same-date editions, "Same artist?" panel. |
| [specs/spotlight-panel.md](specs/spotlight-panel.md) | Built 2026-12-07 (slices 61.1 to 61.4) and upgraded 2027-01-01 (slice 88.26): graphic rotating Spotlight panel replacing "Coming up" in Stats > Lately. |
| [specs/surprise-guests.md](specs/surprise-guests.md) | Built (slices 76.1 to 76.14; migration 0085): personal guests, artist links, event detail, Artists list & dossier, ticket stub and CSV, shared lineup store, Global Editions, member roll-up, setlist.fm guests, rename/merge preservation, and linked-event offers. |
| [specs/who-i-saw-lineup.md](specs/who-i-saw-lineup.md) | Built 2026-11-28 (Slices 52.1 to 52.3, auto-link fixes 52.1217 to 52.1225). The draft-edition catch-up is still running. |
| [specs/canonical-genres.md](specs/canonical-genres.md) | Built (Slices 35.1 to 35.12, migration 0059). `AGENTS.md` links its rules here. |
| [specs/genre-taxonomy-phase-a.md](specs/genre-taxonomy-phase-a.md) | Built (Slices 39.1 to 39.10, migration 0063). `AGENTS.md` links its rules here. |
| [specs/genre-taxonomy-release-3.md](specs/genre-taxonomy-release-3.md) | Built (Slices 43.0 to 43.9, migration 0064). `AGENTS.md` links its rules here. |
| [specs/inferred-values.md](specs/inferred-values.md) | Built. `AGENTS.md` links its rules here. |
| [specs/landing-look.md](specs/landing-look.md) | Built (Slices 45.1 to 46.10). `AGENTS.md` links its rules here. |
| [specs/neon-cleanup.md](specs/neon-cleanup.md) | Built 2026-11-28 (Slices 51.1 to 51.8). Soft solid pills and chips, at most two neon pieces per page. |
| [specs/pasted-set-times.md](specs/pasted-set-times.md) | Built (slices 1 to 4). `AGENTS.md` links its rules here. |
| [specs/series-sync.md](specs/series-sync.md) | Built (slices 1 to 5: auto-link, contribute back, undo, series health, member ticks). `AGENTS.md` links its rules here. |
| [specs/venue-location-fill.md](specs/venue-location-fill.md) | Built. `AGENTS.md` links its rules here. |
| [specs/venue-autocomplete.md](specs/venue-autocomplete.md) | Built. Venue names offered while typing in Event Details and Manage. |
| [specs/verify-by-default.md](specs/verify-by-default.md) | Built. `AGENTS.md` links its rules here. |
| [specs/stubsets-rename.md](specs/stubsets-rename.md) | Stages 1 to 3 built 2026-11-28 (logo; names, wording, emails, file names; landing lockup and social card). |
| [specs/event-fetch-upgrade-prd.md](specs/event-fetch-upgrade-prd.md) | Built: Stages 0 to 5, including Stage 4b deep search (slices 71.1 and 71.2, PR #1578). |
| [specs/muse-free-week.md](specs/muse-free-week.md) | Built & ended (slices 69.1–69.2; reader reset to Gemini in slice 77.18 after the 2026-12-15 trial ended). |
| [specs/model-trials.md](specs/model-trials.md) | Built (69.3): any OpenAI-style AI model by settings, with a trial end time, and adopting it. |
| [specs/global-editions-admin-spec.md](specs/global-editions-admin-spec.md) | Slices 1 to 4 built. Slice 5 (component reuse) not planned yet. |
| [specs/unified-enrichment-pipeline.md](specs/unified-enrichment-pipeline.md) | Built & verified live (Slices 1–3, PRs `#1839`–`#1845`, plus hotfixes `#1848`, `#1851`, `#1855`; `cf-placement: remote-IAD`). Slice 4 (Tavily `/extract`) deferred pending live `fetchBlockedCount` telemetry. |
| [specs/stage1-fetch-consistency-and-hardening.md](specs/stage1-fetch-consistency-and-hardening.md) | Built 2026-12-29 (Slices 86.1–86.4): shared `commitBackgroundEventUpdate`, deterministic `candidateId`, `setlist.fm` URL hydrator, unified `matchesTypedEvent` & `rankDiscoveredUrls`, `CandidateTier`, telemetry, and Golden Stage 1 Corpus. |
| [specs/nav-tabs-refactor.md](specs/nav-tabs-refactor.md) | Built (Slice 88.1): 4-section navigation (`Home`, `Library`, `Explore`, `Share`), `Stats` first in `Explore` with 4 underline tabs, `Map` merged into `Journey`, dedicated `Artists` and `Genres` homes, and 5 flat `Share` tabs with `Gig Poster` first. |
| [specs/health-refactor/00-INDEX.md](specs/health-refactor/00-INDEX.md) | Complete 2027-01-02 (5 waves, 17/17 slices + 3 prerequisites merged): free-tier hot-path scan burn-down, PostgREST pagination, type/error hardening, god-file decomposition (`supabase/`, `file/`, `entities/routes/`, `events/routes/`, `events/details/`, `services/api/`, `components/archive/`, `components/event-detail/`, `server/worker/`), targeted UI hotspot tests, offline `geminiPages` eval fixtures, and doc freshness sync. |
| [specs/series-type-fix.md](specs/series-type-fix.md) | Slices 1, 2, 3 and 5 merged. Slice 4 (the nine tours) not recorded as done. |
| [tier3-specs.md](tier3-specs.md) | TECH-04 and FETCH-01 built. The other Tier 3 tickets not started. |
| [engineering-ticket-bank.md](engineering-ticket-bank.md) | Backlog of open tickets. Closed ones are in [archive/engineering-ticket-bank-closed.md](archive/engineering-ticket-bank-closed.md). |
| [social-features-spec.md](social-features-spec.md) | Not started. Discussion draft. |

## Reference

| Doc | What it is |
| --- | --- |
| [design-system/README.md](design-system/README.md) | Design system export for new apps (tokens, components, voice, agent rules, screenshot archive). |
| [CONTEXT_ATLAS.md](CONTEXT_ATLAS.md) | What the harness's Context Atlas is. The atlas itself is `.spec/ATLAS.md`. |
| [audits/2026-11-17-event-data-entry-and-correction.md](audits/2026-11-17-event-data-entry-and-correction.md) | Production audit of event entry and corrections (2026-11-17). |
| [audits/2026-11-17-external-event-fetch.md](audits/2026-11-17-external-event-fetch.md) | Production audit of event fetching (2026-11-17). |

## Archive

Finished or replaced specs. Each one starts with a line saying why it was archived.

| Doc | Why archived |
| --- | --- |
| [archive/ai-reader-spec.md](archive/ai-reader-spec.md) | Built (Slices 10.1 to 10.20). |
| [archive/artist-entity-cleanup.md](archive/artist-entity-cleanup.md) | Built (migration 0061, Slices 37.x). |
| [archive/b2b-and-solo-performances-spec.md](archive/b2b-and-solo-performances-spec.md) | Built. |
| [archive/b3b-and-collaboration-aliases-spec.md](archive/b3b-and-collaboration-aliases-spec.md) | Built. |
| [archive/brave-rung3-spec.md](archive/brave-rung3-spec.md) | Built (Slice 2 dropped). |
| [archive/canonical-archive-ux-spec.md](archive/canonical-archive-ux-spec.md) | Replaced by the Global archive rework. |
| [archive/canonical-curation-and-unified-artists-spec.md](archive/canonical-curation-and-unified-artists-spec.md) | Built (Slices 1 to 8). |
| [archive/canonical-weather.md](archive/canonical-weather.md) | Built (all five slices). |
| [archive/collab-aliases-manage-design.md](archive/collab-aliases-manage-design.md) | Replaced by the B3B and collaboration aliases spec. |
| [archive/2026-11-18-db-logs-improvement-spec.md](archive/2026-11-18-db-logs-improvement-spec.md) | Built (Slices 21.1 to 21.5). |
| [archive/design-refresh-2.md](archive/design-refresh-2.md) | Built (2.0 design refresh). |
| [archive/design-refresh-2-back-office.md](archive/design-refresh-2-back-office.md) | Built (2.0 stage 2). |
| [archive/design-refresh-2-detail-gaps.md](archive/design-refresh-2-detail-gaps.md) | Built (2.0 stage 3). |
| [archive/design-refresh-2-ledger-and-lobby.md](archive/design-refresh-2-ledger-and-lobby.md) | Built (2.0 ledger & lobby). |
| [archive/docs-and-text-cleanup.md](archive/docs-and-text-cleanup.md) | Done (all ten slices merged). |
| [archive/edition-lineup-from-name-spec.md](archive/edition-lineup-from-name-spec.md) | Built; member proposals replaced by auto-verify ticks. |
| [archive/edition-panel-rows.md](archive/edition-panel-rows.md) | Built. |
| [archive/email-notifications-plan.md](archive/email-notifications-plan.md) | Built. |
| [archive/engineering-ticket-bank-closed.md](archive/engineering-ticket-bank-closed.md) | Closed tickets from the ticket bank. |
| [archive/event-detail-polish.md](archive/event-detail-polish.md) | Built. |
| [archive/event-fetch-stage-1-2-plan.md](archive/event-fetch-stage-1-2-plan.md) | Built. |
| [archive/event-fetch-upgrade-review.md](archive/event-fetch-upgrade-review.md) | Review taken into the event fetch PRD. |
| [archive/genre-explore.md](archive/genre-explore.md) | Built (Slices 38.2 to 38.13); parts later replaced by taxonomy Releases 1 to 3. Idea 12 (archive comparison) parked. |
| [archive/genre-taxonomy-release-1.md](archive/genre-taxonomy-release-1.md) | Built (Slices 40.1 to 40.7). |
| [archive/genre-taxonomy-release-2.md](archive/genre-taxonomy-release-2.md) | Built (Slices 41.1 to 41.6). |
| [archive/genre-vocabulary.md](archive/genre-vocabulary.md) | Built (Slices 36.1 to 36.12, migration 0060). |
| [archive/genres-csv.md](archive/genres-csv.md) | Built (Slices 34.1 to 34.5). |
| [archive/global-archive-rework-spec.md](archive/global-archive-rework-spec.md) | Built (Slices 8.1 to 8.10). |
| [archive/global-archive-series-weekends.md](archive/global-archive-series-weekends.md) | Built (Slices 2.1 to 2.4). |
| [archive/hide-didnt-go.md](archive/hide-didnt-go.md) | Built. |
| [archive/landing-page-2.md](archive/landing-page-2.md) | Built (direction D landing page). |
| [archive/manage-section-design.md](archive/manage-section-design.md) | Built (Slices M1a to M6). |
| [archive/motion-whimsy.md](archive/motion-whimsy.md) | Built. |
| [archive/poster-lineups-and-notches.md](archive/poster-lineups-and-notches.md) | Built. |
| [archive/quiet-tips-table.md](archive/quiet-tips-table.md) | Built. |
| [archive/row-hover.md](archive/row-hover.md) | Built. |
| [archive/series-cleanup.md](archive/series-cleanup.md) | Built and one-time list run/emptied. |
| [archive/streamlining-plan.md](archive/streamlining-plan.md) | Built. |
| [archive/ticket-stub.md](archive/ticket-stub.md) | Built (Slices 29.x). |
| [archive/ticket-stub-styles.md](archive/ticket-stub-styles.md) | Built (Slices 44.1, 46.9). |
| [archive/tier2-ticket-review.md](archive/tier2-ticket-review.md) | Findings written into the ticket bank. |
| [archive/unified-set-field-and-clashfinder-extraction-spec.md](archive/unified-set-field-and-clashfinder-extraction-spec.md) | Built (PR #192). |

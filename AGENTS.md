# Rules for anyone changing this app

Read [REQUIREMENTS.md](REQUIREMENTS.md) (purpose and principles) and [ARCHITECTURE.md](ARCHITECTURE.md) before changing capture, lookup, storage, or review. If a change conflicts with them, update REQUIREMENTS.md or ARCHITECTURE.md first and explain why.

## Core invariants
- **Never invent data & verbatim citations:** Missing data stays missing—never default or guess a lineup, date, venue, stage, rating, or setlist, or let a model answer from memory. Every stored lineup act must reference a stored source document and quoted span; never loosen `isVerbatim`. Inferred values require a stated reason, named inputs, and the "Inferred" label (never over typed/verified values or for dates; `docs/specs/inferred-values.md`).
- **Strict privacy separation:** Keep canonical catalog tables and personal logs (`logged_events`) separate. Shared tables, traces, logs, and the review queue never hold personal fields (companions, notes, rating, price, attendance). Linked events show edition values unless overridden; original input stays in `captured`.
- **Audited writes & your word wins:** Every shared-catalog write goes through its logged, undoable writer (`writeEdition`, `writeArtistGenres`, `writeGenreVocabulary`, `writeArtistOrbits`, brand store). Never overwrite typed user fields; suggestions are one-tap offers. Different MusicBrainz/Spotify artist IDs never merge or get proposed as one.
- **Guarded AI reader & quota:** Every model call goes through `src/server/reader/` (spend guards + circuit breaker first, one `ai_calls` row after, no page text logged, no provider switching). On quota errors, park the job and stop—never retry another model or fall back to regex.
- **Dual free-tier budget (Workers Free + Supabase Free):** Stay within Cloudflare's 45-subrequest / ~10 ms CPU cap *and* Supabase's 5 GB/mo uncached PostgREST egress cap. Never `SELECT *` on fat-JSONB tables in list/poll/cron paths, never download full tables (`list*().find/filter`) for single IDs or counts, always pass `headerOnly: true` (and `before` when loaded) on metadata-only `writeEdition` calls, preview once / apply by IDs in bulk loops, patch local UI state instead of refetching lists, and keep external caches/blobs in R2. Full checklist: [free-tier-budgets.md](.agents/rules/free-tier-budgets.md) (enforced by `tests/egressReduction.test.ts` and `tests/*BudgetReal.test.ts`).
- **No hardcoded lists & source respect:** Never hardcode festivals, venues, or artists; update adapters under `src/server/lineup/adapters/`. Use the shared rate-limited fetcher (MusicBrainz 1 req/s). Never scrape AXS.
- **Structural inheritance (type & billing):** Concert/Festival type is computed in code (`src/server/events/scale.ts`); store only the person's choice. Store explicit billing roles only with source marker words (`src/server/lineup/billing.ts`), never from list order or font size; at read time, tour series `artist_keys` inherit `headliner` (other acts inherit `support`) and artist-curated brand `artist_keys` inherit `headliner` when present (other acts stay neutral), with `user choice > source billing > structural inheritance`.

## Read before changing a subsystem
Load the relevant doc before editing its area instead of guessing:

| Area | Source of truth |
| --- | --- |
| Capture, stage 1 AI bounds & ticket emails | [01-two-stages](docs/architecture/01-two-stages.md), [02-stage-1-capture-and-details](docs/architecture/02-stage-1-capture-and-details.md), [04-stage-1-from-email](docs/architecture/04-stage-1-from-email.md) |
| Lineups, set times, auto-verify & venue fill | [08-sources](docs/architecture/08-sources.md), [09-lookup-pipeline](docs/architecture/09-lookup-pipeline.md), [auto-verify-spec](docs/auto-verify-spec.md), [venue-location-fill](docs/specs/venue-location-fill.md) |
| Shared genres, taxonomy & orbits | [07-artist-genres](docs/architecture/07-artist-genres.md) |
| Format, badges & event taxonomy | [format-and-badges](docs/specs/format-and-badges.md), [event-taxonomy-and-hierarchy](docs/specs/event-taxonomy-and-hierarchy.md) |
| UI components & design system | `src/components/ui/`, [design-system.json](docs/design-system/design-system.json), [landing-look](docs/specs/landing-look.md) |
| Sample mode & public base-URL paths | [18-public-pages](docs/architecture/18-public-pages.md), `src/server/site/publicPaths.ts` (keep `/app` and `/api` off `PUBLIC_EXACT_PATHS`) |

## Engineering, migrations & docs
- Run `npm run lint --silent` and `npm test --silent` before committing; add tests for new adapters, rules, and budget-sensitive paths.
- Update `ARCHITECTURE.md` (and `REQUIREMENTS.md` if purpose or principles change) in the same PR. For new subsystems or >3 architectural areas, present the plan first and wait for confirmation; store multi-step plans under `docs/specs/`.
- **Migrations run on merge:** Supabase's GitHub integration applies each new `supabase/migrations/00XX_name.sql` when it reaches `main`. Never apply migrations by hand first; make them safe to run once on live data, and tolerate absent new columns during the brief Worker-before-migration deploy window (or ship code in a follow-up PR).

<!-- >>> harness >>> -->
## Harness (shared rules for any agent)

This repo follows the claude-harness-hub harness. Claude threads get the full contract from the harness plugin; this block keeps only what an agent that reads nothing else needs. Where the repo's own rules above differ, they win.

### Slices and checks
- Work is tracked as slices in `.spec/PROGRESS.md`. Start one with `node .harness/scripts/start-slice.mjs <id>`, or `--adhoc` for a bug fix or small request, and close it with `node .harness/scripts/finish-slice.mjs "<msg>"`.
- Run the project's typecheck, lint and test commands (see `CLAUDE.md`) once after the final edit, and put the results in the pull request.
- Subagents are optional. Antigravity payloads for `define_subagent` are in `.harness/agents/runtime-payloads.json`.

### Deploys and merges
- Never deploy from an agent session. Production deploys run from GitHub Actions when a PR merges into `main`, unless this repo's `CLAUDE.md` says otherwise.
- If the branch is behind `main`, merge `origin/main` into it (never rebase or force-push a shared branch), then re-run the checks.
- Done means merged and verified live. Keep harness syncs separate from feature PRs.
<!-- <<< harness <<< -->

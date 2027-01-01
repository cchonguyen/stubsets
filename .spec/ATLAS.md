# Context Atlas

The single entry point and registry for this repo's `.spec/` artifacts. Definition and rules: [docs/CONTEXT_ATLAS.md](../docs/CONTEXT_ATLAS.md).

## Sector 000 Card Catalog
- `000` [CLAUDE.md](../CLAUDE.md) — pointer to agent instructions
- `010` [AGENTS.md](../AGENTS.md) — rules for every agent
- `020` [docs/CONTEXT_ATLAS.md](../docs/CONTEXT_ATLAS.md) — Atlas definition & rules
- `050` [REQUIREMENTS.md](../REQUIREMENTS.md) — What the app is for and its principles
- `060` [ARCHITECTURE.md](../ARCHITECTURE.md) — How capture, lookup, storage and review work
- `070` [docs/README.md](../docs/README.md) — Index of feature specs, designs and backlogs

## Sector 100 Work Dispatch
- `110` [.spec/PROGRESS.md](PROGRESS.md) — Active slice queue & lock
- `120` [.spec/archive/HISTORY.md](archive/HISTORY.md) — Completed slice archive (oldest)
- `121` [.spec/archive/HISTORY-2026-11.md](archive/HISTORY-2026-11.md) — Completed slices, November 2026
- `122` [.spec/archive/HISTORY-2026-12.md](archive/HISTORY-2026-12.md) — Completed slices, December 2026
- `123` [.spec/archive/HISTORY-2027-01.md](archive/HISTORY-2027-01.md) — Completed slices, January 2027
- `130` `.spec/BLACK_BOX.md` — flight-recorder dump on 2-strike failure (only after a failure)
- `140` [.spec/SESSION_HANDOFF.md](SESSION_HANDOFF.md) — Session handoff state
- `150` [.spec/SCOUT.md](SCOUT.md) — Latest triage scout notes (files touched, contract change)

## Sector 200 Boundaries
- `210` [.spec/boundaries/locks.md](boundaries/locks.md) — File lock invariants & boundaries
- `220` [.spec/boundaries/do-not-build.md](boundaries/do-not-build.md) — Out-of-scope list
- `230` [.spec/EXTERNAL_AGENT_RULES.md](EXTERNAL_AGENT_RULES.md) — Rules for external agents

## Sector 300 Contracts
- `305` [.harness/config/thresholds.json](../.harness/config/thresholds.json) — thresholds & line budgets
- `310` [.spec/contracts/referee.md](contracts/referee.md) — Neutral Referee arbiter & trailer contract
- `320` [.spec/contracts/circuit-breaker.md](contracts/circuit-breaker.md) — Circuit breakers & freeze protocol
- `330` [.spec/contracts/baton-pass.md](contracts/baton-pass.md) — Dual platform handoff contract
- `340` [.spec/contracts/review-relay.md](contracts/review-relay.md) — Review registry & PR scope gate

## Sector 400 System Spec
- `400` [.spec/SYSTEM_SPEC.md](SYSTEM_SPEC.md) — System specification & contracts
- `410` [.spec/DECISIONS.md](DECISIONS.md) — Architecture Decision Records
- `420` [.spec/OVERVIEW.md](OVERVIEW.md) — Project overview & build status
- `430` [.spec/AI_STUDIO_RULES.md](AI_STUDIO_RULES.md) — AI Studio rules alias
- `440` [.spec/CANON_REVIEW_SCOPE.md](CANON_REVIEW_SCOPE.md) — Member entry review scope (built, Slices 12.1 to 12.5)
- `450` [.spec/spotlight-gemini-handoff.md](spotlight-gemini-handoff.md) — Spotlight panel handoff (completed 2026-12-07)

## Sector 500 Architecture & Design
- `510` [docs/design-system/design-system.json](../docs/design-system/design-system.json) — Machine-readable tokens & UI component catalogue
- `520` [docs/architecture/12-data-model.md](../docs/architecture/12-data-model.md) — Database schema, migrations & data model
- `530` [docs/architecture/13-api.md](../docs/architecture/13-api.md) — HTTP endpoints & route contracts
- `540` [docs/architecture/15-shared-ui.md](../docs/architecture/15-shared-ui.md) — Shared UI primitives, ticket stubs & LiveArchive 3.0 look

## Sector 600 Plans
- `601` [.spec/plans/artist-data-hygiene.md](plans/artist-data-hygiene.md) — Artist data hygiene (built)
- `602` [.spec/plans/artist-photo-showcase.md](plans/artist-photo-showcase.md) — Artist photo showcase (built)
- `603` [.spec/plans/data-hygiene.md](plans/data-hygiene.md) — Data hygiene: venues, cancelled editions (built)
- `604` [.spec/plans/festival-import-v1.md](plans/festival-import-v1.md) — Festival upload through the tour import (built)
- `605` [.spec/plans/festivals-import.md](plans/festivals-import.md) — Festivals CSV import (built)
- `606` [.spec/plans/format-and-badges.md](plans/format-and-badges.md) — Format and badges (built)
- `607` [.spec/plans/global-editions-admin.md](plans/global-editions-admin.md) — Global Editions admin (Slice 5 not planned)
- `608` [.spec/plans/import-request-budget.md](plans/import-request-budget.md) — Import request budget (built; 66.5 only if needed)
- `609` [.spec/plans/manage-consolidation.md](plans/manage-consolidation.md) — Manage consolidation (built)
- `610` [.spec/plans/special-set-types.md](plans/special-set-types.md) — Special set types (built)
- `611` [.spec/plans/tour-ingestion-v1.md](plans/tour-ingestion-v1.md) — Tour ingestion v1 (built)
- `612` [.spec/plans/tour-names.md](plans/tour-names.md) — Tour names (built, Slices 77.1–77.6)
- `613` [.spec/plans/format-groups-and-venue-cascade.md](plans/format-groups-and-venue-cascade.md) — Format category groups & venue default format/setting cascade (built, Slices 79.2–79.6)
- `614` [.spec/plans/manage-place-autofill-and-owner-editions.md](plans/manage-place-autofill-and-owner-editions.md) — Place autofill & owner-only shared editions in Manage (built, Slice 79.9)
- `615` [.spec/plans/owner-manage-catalog-places-venues.md](plans/owner-manage-catalog-places-venues.md) — Unified catalog Places & Venues in Manage (built, Slice 79.10)
- `616` [.spec/plans/place-taxonomy-and-cleanup.md](plans/place-taxonomy-and-cleanup.md) — Global place normalization & owner place cleanup/merge tool (built, Slice 80.1)

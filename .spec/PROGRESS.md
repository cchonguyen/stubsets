# Task Progress & Single-Slice Work Lock
> Rule: Mark only ONE task line at a time with the active work tag.
Finished slices move to `.spec/archive/HISTORY.md`, `.spec/archive/HISTORY-2026-11.md`, `.spec/archive/HISTORY-2026-12.md` and `.spec/archive/HISTORY-2027-01.md`. Specs are listed in `docs/README.md`.

## Open slices
- [ ] **Slice 85.16: Cache artist_aliases and organizations and skip completed R2 backfill poll** [CORE / DATA] On-the-fly: Cache shared artist_aliases and organizations in-isolate (5m TTL, write-invalidated) and memoize completed source_docs_r2_backfill_done per store to eliminate redundant PostgREST reads Target files: src/server/lineup/store/supabaseStore.ts, src/server/lineup/documentStorage.ts, tests/egressReduction.test.ts | Verify: npm run typecheck --silent && npm run lint --silent && npm test --silent

- [x] **Slice 88.39: Archive completed slices and refresh .spec ATLAS and SESSION_HANDOFF** [CORE / DATA] On-the-fly: Move 212 finished slices out of .spec/PROGRESS.md into monthly archives, index missing plans in ATLAS.md, and update stale SESSION_HANDOFF.md Target files: .spec/archive/HISTORY-2026-12.md, .spec/archive/HISTORY-2027-01.md, .spec/ATLAS.md | Verify: npm run lint --silent && npm test --silent
- [ ] **Slice 88.40: Sync 12-data-model migrations 0086-0104, 07-artist-genres, docs/README, and ARCHITECTURE** [IN_PROGRESS] [CORE / DATA] On-the-fly: Document missing migrations 0086 and 0088-0104 in 12-data-model.md, fix stale genre/spec statuses, and consolidate repetitive ARCHITECTURE.md graphic-wave entries Target files: docs/architecture/12-data-model.md, docs/architecture/07-artist-genres.md, docs/README.md, ARCHITECTURE.md | Verify: npm run lint --silent && npm test --silent

# Spec: Wave 4, Slice 4 — Decompose `EventDetail.tsx` & Isolate Inline Draft State

**Branch:** `refactor/split-event-detail`  
**Type:** Structural Refactor (Preparing for Targeted UI Hotspot Tests)  
**Depends On:** Wave 4, Slice 1 (`w4-s1-split-lineup-api-client.md`)

---

## Problem Statement

`src/components/EventDetail.tsx` (~3,428 lines) packs poster rendering, inline fact editing, background poll synchronization, enrichment check strip, lineup/seen/genres right-hand tabs, ticket facts, sources, and deletion modals into a single component with 30+ interleaved `useState`/`useEffect` hooks. Past production bugs (like `PR #1855`, where background `GET /api/events` polls reset active inline edit rows) stem directly from this tight hook coupling.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `src/components/EventDetail.tsx` (coordinator shell, target <= 600 lines)
- `src/components/event-detail/useEventDrafts.ts` (new: isolated inline-edit `openRow` / `SaveTrack` / optimistic-seen state hook guarded against same-event background poll refreshes)
- `src/components/event-detail/EventEditionStrip.tsx` (new: `"The edition"` card header, inline 1-tap enrichment strip, checking state with `aria-live="polite"`, `CheckDetails` handoff, and stale-400 cache clear)
- `src/components/event-detail/EventFactsCard.tsx` (new: date, venue/place, format picker / read-only fallback, series/weekend, weather, ticket price, companions, rating, notes)
- `src/components/event-detail/EventLineupTabs.tsx` (new: `seen` / `lineup` / `genres` right-hand tabs, quick-add, set-type/B2B/guest controls)
- `src/components/event-detail/EventModals.tsx` (new: merge/link picker, fill-gaps, confirm missed/delete dialogs)

---

## Strict Invariants & Boundaries

- **Zero visual or behavioral regressions:** Preserve `PosterHeader` rendering (including Festival Logos and monochrome stub portraits), `scrollBehavior()` reduced-motion checks, `pickBusy` sharing, `clearRetainedCandidates(eventId)` on stale-pick `400`, and `FormatPicker` gating on `event.editionId`.
- **Same-event poll stability invariant:** `useEventDrafts` MUST key reset effects strictly on `event.id` (never on the whole `event` object reference) so background `GET /api/events` refreshes never clobber an open `openRow` input.
- **Zero broken exports** from `EventDetail.tsx`.
- `npm run build` (`check-demo-isolation.mjs`) must pass cleanly.

---

## Implementation Plan

1. Audit every `useState`, `useEffect`, and mutation handler in `EventDetail.tsx`, grouping them by section and verifying exact dependency arrays (`event.id` vs. `event.*`).
2. Extract `useEventDrafts.ts` encapsulating save tracking, `openRow`, optimistic seen updates, and flash indicators cleanly separated from render JSX.
3. Extract `EventEditionStrip.tsx`, `EventFactsCard.tsx`, `EventLineupTabs.tsx`, and `EventModals.tsx`.
4. Wire them inside `EventDetail.tsx` with explicit prop interfaces so Wave 5 Slice 1 can mount and test `EventEditionStrip`, `useEventDrafts`, and `CheckDetails` cleanly without mocking the entire app.

---

## Acceptance Criteria & Verification

- `src/components/EventDetail.tsx` is <= 650 lines.
- `npm run typecheck --silent && npm run lint --silent` passes (`designSystemDrift.test.ts` clean).
- `npm test --silent` passes (`FalseAuto === 0`).
- `npm run build` passes cleanly.
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

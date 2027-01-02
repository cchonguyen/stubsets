# Spec: Wave 5, Slice 1 — Targeted React Component Tests for Proven UI Hotspots

**Branch:** `test/ui-hotspot-rtl`  
**Type:** Targeted Frontend Regression Coverage  
**Depends On:** Wave 4, Slice 4 (`w4-s4-split-event-detail-sections.md`)

---

## Problem Statement

Pure TypeScript helper tests cannot catch React hook wiring bugs—stale closures, wrong `useEffect` dependency arrays, missing `disabled` propagation during `pickBusy`, or conditional JSX unmounting buttons prematurely. Adding a small, fast `happy-dom` + `@testing-library/react` harness strictly for StubSets' **3 proven stateful UI failure zones** closes that gap in milliseconds without Playwright CI overhead or flaky visual snapshots.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `package.json` & `package-lock.json` (devDependencies ONLY: `happy-dom`, `@testing-library/react`; wire new UI test glob into `test` script if total runtime stays < +2s, otherwise add `test:ui` and verify CI execution)
- `tests/helpers/domEnv.ts` (new: minimal `happy-dom` global window/document setup & cleanup helper for `node --import tsx --test`)
- `tests/ui/checkDetailsFlow.test.tsx` (new: `CheckDetails.tsx` interaction tests)
- `tests/ui/eventDetailPollAndDrafts.test.tsx` (new: `useEventDrafts` / `EventEditionStrip` / stale-400 tests)
- `tests/ui/appPollMerge.test.tsx` (new: `App.tsx` background poll merge state-retention test, or extracted poll-merge hook test)

---

## Strict Invariants & Boundaries

- **Strictly devDependencies, zero browser binaries:** Use `happy-dom` + `@testing-library/react` on top of existing `node --import tsx --test` (do NOT add Playwright, Cypress, Jest, or Vitest).
- **Hotspots only (no low-signal snapshot bloat):** Limit to 12–20 high-signal behavioral tests covering real past failure modes. Do NOT write snapshot tests or CSS layout assertions.
- **Zero network calls:** Mock `fetch` / API callbacks in every UI test; fail immediately on unmocked `fetch`.
- **Keep `/demo` bundle unaffected:** `devDependencies` must never leak into production `dist/` (`npm run build` + `check-demo-isolation.mjs` clean).

---

## Implementation Plan

1. **Bootstrap lightweight DOM helper (`tests/helpers/domEnv.ts`):**
   - Install `happy-dom` and `@testing-library/react` as `devDependencies`.
   - Create a reusable `withDom()` / `before`/`after` harness that registers `happy-dom` globals (`window`, `document`, `navigator`, `HTMLElement`, `Event`, `CustomEvent`) and runs RTL `cleanup()` after every test so there is zero cross-test pollution.
2. **Test Suite 1 — `tests/ui/checkDetailsFlow.test.tsx`:**
   - **4-state `inferredFormat` toggle:** `null` -> checked by default; equal -> read-only `✓` omitted from payload; conflict -> unchecked by default (`replaceFormat` omitted) and clicking diff toggle sends `replaceFormat: true`; `null` inferred -> hidden.
   - **`stagedPerformers` chip defaults:** non-festival `<= 6` matched acts checked by default; festival / `> 6` acts unchecked by default; already-seen acts disabled (`Added`); unmatched acts read-only (`Unlinked`).
   - **Run 1 candidate retention & invalidation:** Partial apply keeps Run 1 candidates visible; editing `Search as...` or changing `eventId` invalidates cached candidates; `clearRetainedCandidates(eventId)` wipes stale cache cleanly.
   - **Paste toggle persistence:** Clicking `"None of these"` (`status: 'resolved'`, `candidates: []`) keeps `"Paste event / ticket text…"` accessible without re-running Check details.
   - **`pickBusy` & accessibility:** Buttons disable while `pickBusy` is true; `aria-live="polite"` checking state and `"Anchored to: ..."` pill render cleanly without `"using "` duplication.
3. **Test Suite 2 — `tests/ui/eventDetailPollAndDrafts.test.tsx`:**
   - **Background poll stability (`PR #1855` regression):** Opening an inline field (`openRow`) and receiving a refreshed `event` prop with the same `event.id` keeps the editor open and preserves the user's in-progress text; switching to a different `event.id` resets `openRow`.
   - **Stale-pick `400` recovery:** When `onPick` rejects with a stale-candidate `400`, `clearRetainedCandidates(eventId)` runs, inline error displays in `EventEditionStrip`, and reload triggers cleanly.
   - **Tier 0 `editionId` & `FormatPicker` gating:** Unlinked event keeps `FormatPicker` gated (showing read-only `formatLabel(event.format)` fallback); once `editionId` hydrates, `FormatPicker` unlocks.
4. **Test Suite 3 — `tests/ui/appPollMerge.test.tsx`:**
   - Verify background `GET /api/events` slim-poll merge preserves rich details (`details.candidates`, `details.notes`, `details.checkedAt`) already hydrated on the currently open event instead of overwriting them with slim list rows.

---

## Acceptance Criteria & Verification

- `npm run typecheck --silent && npm run lint --silent` passes.
- All new `tests/ui/*.test.tsx` tests pass cleanly in < 2s with zero React `act()` warnings or leaked DOM handles.
- `npm test --silent` passes (`FalseAuto === 0`).
- `npm run build` passes cleanly.
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

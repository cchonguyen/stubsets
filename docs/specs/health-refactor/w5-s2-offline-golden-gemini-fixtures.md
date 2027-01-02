# Spec: Wave 5, Slice 2 — Offline `geminiPages` Fixtures in `eval:golden`

**Branch:** `test/golden-eval-offline-pages`  
**Type:** Offline AI Extraction & Grounding Regression Harness  
**Depends On:** Wave 3, Slice 5 (`w3-s5-split-events-details-pipeline.md`)

---

## Problem Statement

`tests/eval/goldenEval.test.ts` runs 38 offline cases and holds `FalseAuto === 0`, but exercises `geminiPages: 0` offline—leaving `AutoDate`, `AutoVenue`, and `AutoReg` at `0%` in the offline scorecard while `checkedCandidate()`, `isVerbatim`, `stripMarkdownLinks`, and `performers[]` extraction from fetched pages are only tested in isolated unit tests or live on production.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- `tests/eval/goldenSchema.ts` (optional `mockUpstream.pages` / deterministic mock reader fixture schema, strictly PII-checked by `findForbiddenPiiKeys`)
- `tests/eval/fixtures/goldenEvents.json` (add sanitized, zero-PII static page-text fixtures to 6–8 existing cases + 1–2 negative hallucination-trap cases)
- `tests/eval/goldenEval.test.ts` (wire offline mock `GuardedReader` + blocked-fetch page replay exercising `checkedCandidate()` and `isVerbatim`)

---

## Strict Invariants & Boundaries

- **100% offline & zero live API spend:** `globalThis.fetch` remains hard-blocked inside `goldenEval.test.ts`. `.tmp/eval-brave-budget.json` MUST remain completely untouched.
- **Zero PII in fixtures:** Every added fixture MUST pass `findForbiddenPiiKeys` and contain only public event/concert listing text (no emails, usernames, receipt order numbers, or personal notes).
- **Preserve all 25 existing Brave cassettes & existing assertions:** Never delete or weaken existing Brave/Clashfinder cassettes or LOO masking invariants.
- **Strict `FalseAuto === 0` invariant:** Include at least 2 adversarial negative fixtures (e.g., an ambiguous artist/year listing and a mock reader returning an ungrounded/non-verbatim quote) asserting `checkedCandidate()` rejects ungrounded claims and `FalseAuto` stays strictly `0`.
- **Never write to `source_documents`:** Confirm offline reader page evaluation remains Stage-1 candidate-only.

---

## Implementation Plan

1. **Extend `goldenSchema.ts` cleanly:**
   - Add an optional `mockUpstream.pages?: Array<{ url: string; html?: string; text?: string; mockExtraction?: ... }>` field (or reuse existing fixture shape if already present) validated by `findForbiddenPiiKeys`.
2. **Author 6–8 sanitized offline page fixtures across all buckets:**
   - Cover:
     - `series_shorthand` (festival/weekender page with multi-day span + venue + region)
     - `tour_venue` (single-night tour stop with explicit date, venue, city/region, and openers)
     - `afterparty_sibling` (afterparty page at a different venue from parent show, verifying `chooseOnly` + no parent binding)
     - `club_underground` (sparse small-club promoter page with inline Markdown links testing `stripMarkdownLinks` + `isVerbatim`)
     - `ambiguous_negative` (2 traps: wrong-artist/same-venue page and simulated LLM hallucination whose `dateQuote` is not verbatim in the page text -> must be rejected by `isVerbatim` with `FalseAuto === 0`).
3. **Wire offline page replay in `tests/eval/goldenEval.test.ts`:**
   - Feed mock pages through the real `detailsGemini.ts` / `checkedCandidate()` / `isVerbatim` pipeline using a deterministic offline mock `GuardedReader` (never touching real Gemini SDK or network).
   - Add an explicit assertion checking that at least 6 offline page fixtures executed, verbatim-valid extractions lift offline `Cand@3Date`/`Cand@3Venue` (or dedicated `PageEval` metrics), hallucinated quotes are rejected, and `FalseAuto === 0`.

---

## Acceptance Criteria & Verification

- `npm run typecheck --silent && npm run lint --silent` passes.
- `npm run eval:golden` runs in < 1s completely offline with `FalseAuto === 0`, 0 network calls, and all 25+ Brave cassettes intact.
- `npm test --silent` passes (`0` failures).
- `.tmp/eval-brave-budget.json` untouched.
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

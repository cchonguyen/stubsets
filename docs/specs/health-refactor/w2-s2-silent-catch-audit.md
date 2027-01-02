# Spec: Wave 2, Slice 2 — Silent `catch` & Error-Observability Audit

**Branch:** `chore/silent-catch-observability`  
**Type:** Reliability & Observability Hardening  
**Depends On:** Wave 2, Slice 1 (`w2-s1-auth-and-store-type-safety.md`)

---

## Problem Statement

Static diagnostics flagged ~20 silent `catch` blocks in `src/server/` (`entities/routes.ts`, `entities/canonicalManage.ts`, `events/braveBudget.ts`, `events/details.ts`, `events/genreCsvApply.ts`, `events/refusedHosts.ts`, `lineup/gemini.ts`, `lineup/responseCache.ts`, `lineup/search.ts`, `lineup/store/supabaseStore.ts`, `portraits/job.ts`, `portraits/resize.ts`, `portraits/storage.ts`, `reader/recall.ts`, `share/links.ts`). Some are intentional best-effort fallbacks (e.g., cache delete), while others can silently hide DB errors, JSON parse corruption, or upstream breakage in production Cloudflare logs.

---

## Target Files

- `.spec/PROGRESS.md` (anchor unique slice ID)
- Confirmed files from the ~20 `src/server/` `catch` sites listed above (only files where logging or error propagation is genuinely improved)
- Targeted unit tests verifying secret redaction (`logServerError` / `redactSecrets`) and expected fallback behavior

---

## Strict Invariants & Boundaries

- **Privacy & secret hygiene:** Every added error log MUST use `logServerError(label, err)` or `redactSecrets(...)` from `src/server/lineup/http.ts`. NEVER log raw HTML, pasted ticket text, user emails, personal notes, or API keys.
- **No noisy test spam:** Intentional best-effort catches (e.g., invalid user-provided URL in `new URL()`, missing optional cache entry) should NOT spam `console.error` during normal control flow—document them clearly with a concise `// Best-effort: ...` comment instead.
- Do NOT break intentional graceful degradation (e.g., R2 cache miss falling back to Postgres, `BudgetExhausted` returning collected candidates).
- Zero migrations; zero live API calls.

---

## Implementation Plan

1. **Inspect and classify every flagged `catch` block in `src/server/`:**
   - **Class A — Expected control flow / benign fallback:** (e.g., `new URL()` parse check, best-effort R2 cache delete, `reader/recall` regex/parse guard). Keep silent, add a 1-line rationale comment explaining why silence is safe.
   - **Class B — Unexpected infrastructure/store/upstream failure currently swallowed silently:** Add concise, secret-redacted `logServerError('<subsystem>: <op>', err)` (or `console.warn` with `redactSecrets` for degraded non-fatal fallbacks like `braveBudget`, `refusedHosts`, `portraits/storage`, `supabaseStore` fallback paths) while preserving existing return contracts.
   - **Class C — Buggy swallow masking real data corruption or auth failure:** Re-throw or return an explicit error status (only where clearly broken; verify against all existing tests).
2. **Add regression coverage:**
   - Verify no newly added `console.error`/`console.warn` bypasses `redactSecrets` when logging arbitrary thrown `Error` objects.
   - Add targeted unit tests for any Class B/C fix confirming degraded paths still resolve safely and emit redacted diagnostics.

---

## Acceptance Criteria & Verification

- `npm run typecheck --silent && npm run lint --silent` passes.
- `npm test --silent` passes with `0` failures and `FalseAuto === 0`, with no unexpected noisy error logs during passing tests.
- `ci-gate.mjs pr` and `pr-scope-check.mjs --strict` pass.

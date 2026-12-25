# Golden Dataset Evaluation Harness (Slice 0)

Offline, zero-PII regression harness for measuring Stage 1 capture/blurb decomposition, anchor inference, and enrichment accuracy before shipping Unified Enrichment changes.

## Core Rules
- **Offline by default:** `npm test` and `npm run eval:golden` make **zero** live network or LLM calls. `tests/eval/goldenEval.test.ts` hard-blocks `globalThis.fetch`.
- **Brave automated test budget:** Hard-capped at **250 searches/month** (leaving **750/month** reserved for live users on the 1,000/month free tier).
  - Usage is tracked locally in `.tmp/eval-brave-budget.json` (gitignored), keyed by `YYYY-MM`.
  - Default `--max-brave=25` per run (~10 targeted refresh runs/month).
  - Live recording runs **only** via explicit opt-in CLI (`npm run eval:record`). Never run it in CI, git hooks, or `npm test`.
- **No paid LLM billing by default:** `eval:export` is strictly read-only Supabase selects; `eval:record` never calls paid LLMs unless `--allow-paid-llm` is explicitly passed.
- **Zero PII in git:** Fixtures allowlist public/catalog fields only (`user_id`, `email`, `notes`, `rating`, `companions`, `ticket_price`, and raw ticket bodies are rejected by `findForbiddenPiiKeys()`).
- **Leave-One-Out (LOO) isolation:** When replaying case `E`, `maskCatalogForCase()` removes `E`'s own `eventSummaries` row and `event_editions` row while keeping unrelated sibling anchor events (e.g., parent festival nights) queryable. In `cold` mode, case-specific artist/venue rows are also removed.

## Commands
- Run offline baseline replay & print scorecard:
  ```bash
  npm run eval:golden
  ```
- Re-export scrubbed baseline fixtures from read-only Supabase (supports `--dry-run` and `--limit=40`):
  ```bash
  npm run eval:export -- --dry-run
  npm run eval:export
  ```
- Check Brave budget and preview a cassette refresh without making network calls:
  ```bash
  npm run eval:record -- --dry-run
  npm run eval:record -- --bucket=afterparty_sibling --max-brave=10 --dry-run
  ```

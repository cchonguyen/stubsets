# Testing

Part of [ARCHITECTURE.md](../../ARCHITECTURE.md).

Verification runs across four tiers:

1. **Typecheck (`npm run typecheck`):** Runs `tsc --noEmit` on both the root app/server config and `worker/tsconfig.json`.
2. **Static hygiene lint (`npm run lint`):** Runs `tests/lint/*.test.ts` (code comments, design-system drift, doc link integrity, unique `.spec/PROGRESS.md` slice IDs, session handoff fields, and the `as any` type-safety ratchet).
3. **Behavioral unit, worker, offline AI eval & UI hotspot suite (`npm test`):** Runs `tests/*.test.ts`, `packages/ticket-scanner/tests/*.test.ts`, `tests/eval/goldenEval.test.ts` (standalone shortcut: `npm run eval:golden`; zero live API calls, 25+ Brave cassettes plus 8 offline `geminiPages` fixtures with `FalseAuto === 0`), and `tests/ui/*.test.tsx` (`happy-dom` + `@testing-library/react` behavioral tests for `CheckDetails`, `useEventDrafts`/`EventEditionStrip`/`YourNightCard`, and `mergeSlimEvents`). Includes free-tier budget and egress ratchets (`tests/egressReduction.test.ts`, `tests/postgrestPagination.test.ts`, `tests/workerFetch.test.ts`, `tests/workerQueue.test.ts`, `tests/errorObservability.test.ts`).
4. **Postgres 18 migration, RLS & RPC privilege suite (`npm run test:rls`):** Runs `tests/rls/*.test.ts` in the path-filtered `.github/workflows/db-migration-check.yml` workflow against `postgres:18-alpine`, replaying all migrations from `0001` through latest and enforcing backup-FK safety, RPC privilege contracts, and atomic canonical writes.

Add a test with every new adapter, rule, or budget-sensitive path.

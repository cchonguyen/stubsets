See [REQUIREMENTS.md](REQUIREMENTS.md), [ARCHITECTURE.md](ARCHITECTURE.md) and [AGENTS.md](AGENTS.md) for the app, how it works and the rules.
@AGENTS.md
@.claude/harness-rules.md
Typecheck: `npm run lint --silent` (runs `tsc` only; no linter is configured). Unit tests: `npm test --silent` (Node test runner over `tests/*.test.ts` and `packages/ticket-scanner/tests/*.test.ts`). Run both before committing.
Harness state lives in `.spec/`, starting with `.spec/SESSION_HANDOFF.md`. AGENTS.md wins over harness rules.
Migrations run on merge: Supabase's GitHub integration applies each new `supabase/migrations/` file to production when it reaches `main` (the "Supabase Preview" check shows the result). Use the next 4-digit number (`0087_name.sql`), make it safe to run once on live data, and never apply it by hand first: a version in the production log with no file here fails the check and blocks later migrations. The Worker build can go live a few minutes before the migration is applied (seen with 0084 on 2026-12-15), so code that selects a new column must ship in a PR after the migration, or tolerate the column being absent for that window.

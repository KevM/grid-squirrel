# full-history

Shared pieces of the full history opt-in: the rules that decide whether the walk back to install
(`history-archive/backfill-history.ts`) may run for a site. Design:
`docs/superpowers/specs/2026-12-12-full-history-opt-in-design.md`.

- `walk-sql.ts` — `historyWalkDataSql` (timezone, a stored day with samples, a rate plan) and
  `historyWalkOptedInSql` (opted in, or walk already started), the clauses `findSites` uses. The pg_cron gate
  `history_backfill_due()` repeats them in SQL; `history-backfill-gate.postgres.test.ts` checks the two agree.
- `history-backfill-gate.postgres.test.ts` — private-socket Postgres test of `findSites` against
  `history_backfill_due()` for each prerequisite and opt-in state, and that the migration applies twice.

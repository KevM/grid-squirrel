# Full history

Shared pieces of the full history opt-in: the rules that decide whether the walk back to install
(`history-archive/backfill-history.ts`) may run for a site, and the access state the apps show.
Design: `docs/superpowers/specs/2026-12-12-full-history-opt-in-design.md`.

- `server/walk-sql.ts` — `historyWalkRatePlanSql` and `historyWalkStoredDataSql` (the two prerequisites the walk
  needs, also used for the access state's `blockedBy`), `historyWalkDataSql` (timezone plus both) and
  `historyWalkOptedInSql` (opted in, or walk already started), the clauses `findSites` uses. The pg_cron gate
  `history_backfill_due()` repeats them in SQL; `server/history-backfill-gate.postgres.test.ts` checks the two agree.
- `server/history-backfill-gate.postgres.test.ts` — private-socket Postgres test of `findSites` against
  `history_backfill_due()` for each prerequisite and opt-in state, and that the migration applies twice.
- `contracts/history-access-contract.ts` — the access state contract the apps read (`HistoryAccess`, `HistoryAccessBody`,
  the day and settle constants). Mirrored in Swift; change both sides together.
- `domain/history-access.ts` — `resolveHistoryAccess` (pure rules: covered, loading, locked, available; `progress` from the
  walk's started and checked days, `completedAt` once the walk finished).
- `server/history-access.ts` — `readHistoryAccess` (one query per
  site; `null` when the site is missing or has no timezone). `GET /api/site/[id]/history/access` returns it read-only.
- `domain/history-access.test.ts` — unit tests of the rules. `server/history-access.postgres.test.ts` — `readHistoryAccess`
  against the migrated schema: each blocker, the precedence, loaded-back in site-local time.
- `server/site-activity.ts` — `touchSiteActivity` (the web render and `POST /api/site/[id]/activity`): counts the
  site-local day once, starts the solar layout scan on the first counted day, then returns the access state.
  Verified TRMNL dashboard polls use `countActivityDay` after rendering to share that counter and
  scan start without reading the offer or opting in. Late polls cannot move the date backward.
  `recordSiteActivity` is the count alone. `server/site-activity.postgres.test.ts` covers both on the migrated schema.
- `presentation/full-history-copy.ts` — `fullHistoryCopy(access, installed)`: the exact words, action and reason for each
  access state, shared by the dashboard card, the history picker, Savings and Payback, and the settings entry.
  `fullHistoryDoneText(access)` is the one-time finish notice (covered with a `completedAt`; the card applies the
  30-day window and the once-per-device check).
- `server/opt-in.ts` — `optInFullHistory` (`POST /api/site/[id]/history/opt-in`): sets `history_opted_in_at` once, only
  when the state is `available`, and logs `site.history.opted-in`; any other state returns its current access.
  `server/opt-in.postgres.test.ts` covers the opt-in, the untouched states and a retry.

[FullHistoryCard](components/FullHistoryCard.tsx) and [FullHistoryNote](components/FullHistoryNote.tsx) share the offer and opt-in action. [Access requests](access-client.ts) use the signed-in browser session. The [polling hook](use-history-access.ts) checks progress while visible, with one request at a time. [Notice storage](notice-storage.ts) keeps dismissal and completion keys per site.

# Pilot retention rehearsal

[Owner decisions](../../../../../docs/privacy/owner-decisions.md) 1, 3, 5 and 6.
The web rehearsal has no execution mode, schedule, database, provider, notification
or deletion adapter. Use only synthetic fixtures. The separate
[operational rehearsal](../../../../../scripts/operational-retention.mjs) covers
contacts, backups, delivery records, logs and support cases.

Run the retention tests with the web test runner in an isolated copy with
environment file loading disabled. See [examples](rehearsal.test.ts) for the
in-memory adapters. Pass a fixed UTC epoch millisecond cutoff and disjoint
snapshot pages to `rehearseRetention`. Include each account, home, committed
deletion and calendar site once across all pages. Rerun from a fresh snapshot
after a failure. Never add partial totals across retries.

- Only `complete` means all supplied pages were processed. Empty input, failed
  reads and truncation require review. Complete coverage still requires checking
  evidence gaps and does not establish completeness of a real inventory.
- Due counts are projections. `accountsRestorationBlocked` counts due accounts with
  pending or unknown Battery Saver restoration. `restorationBlocked` counts due
  home stages with that condition. These counts can overlap across accounts and homes. Missing notices count member, stage and notice
  combinations whose delivery time has passed, including overdue stages.
  Never send late notices based on these counts. Activity definitions, account
  notice and recovery rules, delivery tolerance, export readiness, raw versus
  derived data separation and recovery fidelity need review. Battery Saver
  restoration must be resolved. Both home stages remain blocked.
- Archive verification requires the complete committed deletion manifest and
  one post-commit check per deleted home after writers drain. Verify the storage
  namespace, list the full home prefix including orphan uploads and settled-year
  files, and check references and tombstones. A sweep return or empty queue alone
  cannot establish erasure. Keep the original primary deletion time on retries.
  Escalate pending cases at seven days and review late proof even if clean.
  Backup expiry is separate. The one-business-day blocked-request escalation
  needs a staffed calendar and remains manual.
- Calendar inventory includes dormant sites, independent of sync, reads and
  subscriptions. An end time equal to the cutoff is due. Count legacy processed
  identifiers separately. Only aggregate counts leave the batch. Existing reads
  hide ended trips, but physical cleanup still depends on sync, reconciliation
  or unsubscribe. Any future worker must recheck under lock and use the existing
  [transactional pruning path](../ev-calendar/ev-calendar-repo.ts) to preserve
  the energy estimate exactly once. Rehearse concurrent edits, retries and
  unsubscribe before enabling anything.

Live inventory completeness, durable deletion tracking, provider readback,
trip-end timing and operator escalation remain unverified. Obtain explicit
owner approval before any live rehearsal or automation. Keep evidence limited
to counts, cutoff, coverage and reviewer disposition.

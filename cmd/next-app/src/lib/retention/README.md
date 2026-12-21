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

## Decision 3 · Disconnected homes

Use [the synthetic dry run](energy.test.ts) to check both deadlines. Each member
needs either attested continuous intervals or a complete home-specific history
from a known connection state through the exact cutoff. Include all members,
including anyone outside the selected Tesla connection. Order events by time
and use source order for ties. Never infer a complete history from silence.
A missing source, ambiguous ordering or a coverage gap requires unknown evidence
or a fresh verified start. Reset roster coverage after membership changes.

Historical views, reports, completed exports, useful connected app activity
and useful synchronization restart both periods. An export offer alone does
not count. Failed sync, maintenance and empty polls leave both periods running.
A reconnection stops both until the household disconnects again. Use the latest
continuous start across the roster. Project six and twelve UTC calendar months
independently from that instant. The second deadline does not depend on the
first stage running. Account expiry is independent.

At six months only raw Tesla readings are in scope. Keep derived history and
all other home data until the twelve-month projection. A raw-stage count is
a deadline count, never proof that raw data still exists. With two members,
no receipts, unknown restoration and only the raw export available, the fixture
projects one blocked stage and four missing notices at six months. At twelve
months it projects two blocked stages, eight missing notices and one unavailable
export. No identifiers leave the aggregate rehearsal.

### Release gates for both stages

- Verify roster, activity and connection coverage across clients and automated
  use. Recheck under lock immediately before any future action. Cancel stale
  notices and expiry on a reset. Pending or unknown Battery Saver restoration
  blocks both stages, including after a member leaves.
- Verify every member can export the affected data and receives an export offer
  30 and seven days before each deadline. Verify delivery, deduplication,
  timing tolerance, missed notices and retry rules before scheduling anything.
- Demonstrate Tesla re-download coverage and compare timestamps, gaps, units
  and values. Inventory compact days, settled-year files, archives, caches
  and references. Prove raw removal preserves calculated history, bills,
  savings and summaries even in mixed records. Verify complete remaining
  home removal across stores and validate backup restore handling separately.
- Obtain safety, privacy and release owner sign-off on evidence and timing.
  Keep notices and both expiry stages disabled. The synthetic projection
  verifies no live storage, recovery, delivery or deletion behavior.

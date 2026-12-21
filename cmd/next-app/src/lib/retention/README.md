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
and use source order for ties. Reject blank, padded or duplicate member keys before matching notices.
Never infer a complete history from silence.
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

## Decision 1 · Account inactivity

Use [reviewAccount](account.ts) with the [synthetic examples](account.test.ts).
The batch report remains a coarse count of deadlines. Its interval alone
cannot establish eligibility. The detailed review has no executor.

1. Start at the beginning of continuous evidence, no earlier than account
   creation. Supply ordered events through the exact cutoff. Restart evidence
   after a gap. Attribute intentional authenticated interactions to the actor,
   Tesla sync to the account actually used, Battery Saver to the responsible
   account and TRMNL to the owning account. Only successful automated use
   counts. An empty poll, maintenance or another member's activity does not.
   Unknown attribution must block review. Never infer activity from logs alone.
2. Project 12 UTC calendar months with month-end clamping. Check email delivery
   at 30 and seven days before that deadline. Require the same account, clock
   start and deadline, plus sign-in and staffed account recovery instructions.
   Test both routes, including loss of access to the original sign-in method.
   A support request requires verified ownership. Treat timing as exact until
   the owner approves a tolerance and missed-notice policy. Never catch up by
   shortening the warning period. A reset invalidates both receipts.
3. For final review pass the original account and clock start with a fresh
   snapshot. Verify all memberships and Battery Saver state again. Preserve
   every shared home and its history. Sole-member counts describe potential
   scope only. Pending or unknown restoration blocks the entire account.
4. Before enabling, demonstrate durable event coverage, retry-safe email
   receipts and recovery, then race activity, departures and reserve changes
   against the final check in a disposable database. A future executor must
   lock and reread inside the existing deletion transaction, enforce its
   restoration checks and verify sign-in removal, Tesla revocation and archive
   cleanup separately. Obtain privacy and owner approval for a reviewed rollout
   with independent controls for notices and deletion. No switch exists here.

## Decision 10 · Recovery copies

Run `node --test scripts/operational-retention.test.mjs` from the repository
root in isolation. Use the [fixtures](../../../../../scripts/operational-retention.test.mjs)
with `dryRun`. Inventory every original creation time, including legacy root,
weekly, pre-migration, PITR and archive versions. Re-upload never renews age.
At 90 elapsed days flag a copy before assigning the newest 14 daily, eight
older Monday UTC weeks and ten pre-migration slots. Manual findings still
require review. The existing workflow's count rotation is unchanged.

Supply the required recovery window start independently of available copies.
Each retained, verified PITR interval needs inclusive `from` and `through`
times. Measure age from the earliest retained instant in each interval. Check continuity through five minutes before the cutoff, the strictest
[loss target](../../../../../docs/operations/recovery-rehearsal.md#service-recovery-targets).
Measure actual loss and recovery time for each service separately. A gap
requires replacement coverage and escalation before pruning.

Rehearse with jobs and outbound calls disabled. Compare a complete independent
manifest through the cutoff with isolated readback using matching opaque
synthetic keys. Include every deleted record and revoked access path, including
sessions and grants. Quarantine all historical command intents including
uncertain attempts. Verify no runnable work remains across queues and retries.
Review active reserve obligations separately before resuming operations.
Missing evidence or a mismatch blocks sign-off. Empty lists require verified
empty inventories listed in `verifiedEmpty`. Compare `expectedRecords` and `expectedAccess` from the independent manifest with the exact surviving sets. No report authorizes restart or purge.

Before a separate owner-approved implementation, restrict access to recovery
operators, verify all inventory and restore checks against the intended
survivors, rehearse rollback and recheck immediately before each removal.
Review late copies and any exceptions with privacy and operations. Record only
aggregate counts, gaps, elapsed time and reviewer disposition.

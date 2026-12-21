# Offline recovery rehearsal

Operations runs this drill before pilot expansion, quarterly and after recovery changes.
Assign a controller, database operator and independent reviewer. Record names privately.
Follow [incident response](incident-response.md#practice-and-close) for escalation.
This exercise uses fictional data only. It cannot authorize a restart or prove backup coverage.

## Run locally

From the repository root with Node.js 22 or later, copy only the two rehearsal files
into a fresh directory. No package install, application startup or service access is needed.

```sh
(
  set -eu
  work=$(mktemp -d)
  cp scripts/recovery-rehearsal.mjs scripts/recovery-rehearsal.test.mjs "$work/"
  cd "$work"
  env -i PATH="$PATH" node --test recovery-rehearsal.test.mjs
)
```

Every test must pass. Record counts, skips and failures separately from recovery
measurements. Missing, skipped or failing cases leave the drill open. Discard the
temporary copies after review.

The controller checks the ordered snapshot at sequence 40 before cleanup, including
rows that will disappear. Through freeze 44, deletion removes the former account
and its dependents. Separate events revoke a grant, remove a membership and
invalidate a session. The member account and owner's access survive. The final
inventory must match the controller's separate expectations.

Three commands and four jobs retire, including one of each absent from the snapshot.
A changed decision, even another terminal outcome, must hold without returning state.
The mock worker accepts only the fresh read check at 45. Reintroducing work or losing
retirement records must block that check too.

The input and reference are separate copies of a fixed fictional scenario. This
tests drift and reconciliation logic. It trusts the source attestation and cannot
authenticate evidence, discover missing real events, validate a database restore,
exercise real worker safeguards or check physical reserve. Never feed records or
backups into it. Test runtime measures only the simulation.

## Owner-only recovery gates

1. Start the clock at disruption. Record detection and write freeze separately.
   Confirm actual point-in-time coverage, retention and the latest clean recoverable
   transaction. [Daily backups](../database-backups.md#what-runs) alone cannot
   establish the [service recovery targets](#service-recovery-targets).
2. Rehearse cold provisioning and [restore](../database-backups.md#restoring) in a
   disposable isolated target with synthetic data. Independently confirm the target.
   Block outbound traffic, user access, schedulers, callbacks and workers before
   restoration. Keep them blocked through review. Verify schema, integrity, sequence
   state, authorization policies, migration history and dependencies outside the dump.
3. Obtain an independent, complete history from the recovery point through the freeze.
   Verify boundaries and gaps against a separate inventory. Inventory commands and jobs before
   removing accounts. Reapply deletions and dependent cleanup, membership changes,
   session invalidations and revoked grants. Check old access fails and intended
   shared access survives. Missing evidence means hold.
4. Quarantine pending, claimed, sent and uncertain writes, including later commands
   absent from the snapshot. Check ownership, authoritative readback and newer owner
   intent using mocks. Never replay a timeout. Escalate uncertain ownership immediately.
   Follow the [Battery Saver procedure](incident-response.md#battery-saver).
5. Disable restored schedules and quarantine leases, retries and callbacks. Include
   jobs created after the snapshot. Match every command and job to one reviewed
   outcome. Preserve retirement records across a simulated process restart. Against
   mocks, expire leases, redeliver queue messages and advance the scheduler past
   missed runs. Require zero duplicate effects and no catch-up writes.
6. Compare all seven emergency controls with their last trusted state. Require an
   independent reviewer to confirm no unresolved commands or jobs, no stale access and zero
   replay before simulating a worker restart against mocks. Verify the next fresh read succeeds without writing.
   Keep real jobs disconnected. Record hold on any discrepancy, assign remediation
   and repeat. Dispose of the isolated target and confirm cleanup.

## Measurement record

Use UTC timestamps with dates. Keep evidence private and report only sanitized results.

| Field | Record |
| --- | --- |
| Exercise date, build, controller, operator, reviewer | |
| Agreed objectives and approving owner | |
| Coverage window, source and latest clean transaction | |
| Disruption, detection and freeze | |
| Acquisition, provisioning and restore start/end | |
| Integrity and authorization checks complete | |
| Deletions, memberships, sessions, revoked grants and retained access verified | |
| Commands inventoried, unresolved, replayed | |
| Jobs inventoried, unresolved, replayed and next read result | |
| Control review, simulated restart and independent acceptance time | |
| Recovery point gap = disruption minus latest clean transaction | |
| Recovery time = independent acceptance minus disruption | |
| Hold or pass, exceptions, owner, due date, retest and cleanup | |

## Service recovery targets

Owner selected 2026-12-20. These are internal objectives pending measurement.
Score each service separately, including the dependencies needed to use it safely.

| Service | Maximum data loss (RPO) | Time to restore (RTO) |
| --- | --- | --- |
| Active Battery Saver state | 5 minutes | 30 minutes |
| Accounts, authentication and permissions | 1 hour | 4 hours |
| Settings, rates and jobs | 1 hour | 4 hours |
| Historical energy readings | 24 hours | 48 hours |
| Derived reports and forecasts | Rebuild from verified inputs | 48 hours |

A recent snapshot can still miss a reserve change. Keep automation paused until
the current reserve and pending operations are reconciled. Use mocks in drills.
Record unknown
coverage as unverified and incomplete recovery as a hold. Separate simulated
measurements from independently verified service recovery. Never shorten the
reconciliation checks to meet a time target.

## Evidence still required

These targets remain unverified until an independent
reviewer records a timed exercise. Attach private references to coverage and
retention evidence, a successful isolated restore with a verified transaction
boundary, the independent through-freeze inventory, access denials and retained
access checks, mock delivery counts, control review and signed acceptance.
Record disposal separately. A configured retention period or backup creation
timestamp alone cannot establish the recovered transaction boundary.

Use the same UTC clock for all milestones. Investigate missing or out-of-order
timestamps before scoring. Record one result per service against the
[approved targets](#service-recovery-targets). Compare its verified recovery
point gap with its RPO and the time from disruption through independent
acceptance of that service with its RTO. Include dependencies and review time.
For derived reports and forecasts, verify the rebuild from verified inputs
and measure elapsed time through acceptance.

Report data loss and elapsed time separately. Keep the exercise on hold if any
service misses a target, evidence is incomplete or a safety gate fails.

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

Every test must pass. The positive case models snapshot 40 and a write freeze at
42. A later deletion removes the former account and its access. A separate revocation
removes one grant while preserving the member and the owner's shared home access.
Two restored commands and a third issued after the snapshot retire without replay.
The controller supplies the expected final access and command inventory separately.
Negative cases must return a hold without releasing restored state. Missing, skipped
or failing tests leave the drill open. Discard the temporary copies after review.

The model trusts the fixture's source attestation and command decisions. It cannot
authenticate evidence, discover missing real events, or check physical reserve.
Never feed records or backups into it. Test runtime measures only the simulation.

## Owner-only recovery gates

1. Start the clock at disruption. Record detection and write freeze separately.
   Confirm actual point-in-time coverage, retention and the latest clean recoverable
   transaction. [Daily backups](../database-backups.md#what-runs) alone cannot
   guarantee one hour of data loss. Agree objectives before scoring the exercise.
2. Rehearse cold provisioning and [restore](../database-backups.md#restoring) in a
   disposable isolated target with synthetic data. Independently confirm the target.
   Block outbound traffic, user access, schedulers, callbacks and workers before
   restoration. Keep them blocked through review. Verify schema, integrity, sequence
   state, authorization policies, migration history and dependencies outside the dump.
3. Obtain an independent, complete history from the recovery point through the freeze.
   Verify boundaries and gaps against a separate inventory. Inventory commands before
   removing accounts. Reapply deletions and dependent cleanup, membership changes,
   session invalidations and revoked grants. Check old access fails and intended
   shared access survives. Missing evidence means hold.
4. Quarantine pending, claimed, sent and uncertain writes, including later commands
   absent from the snapshot. Check ownership, authoritative readback and newer owner
   intent using mocks. Never replay a timeout. Escalate uncertain ownership immediately.
   Follow the [Battery Saver procedure](incident-response.md#battery-saver).
5. Compare all seven emergency controls with their last trusted state. Require an
   independent reviewer to confirm no unresolved commands, no stale access and zero
   replay before simulating a worker restart against mocks. Verify the next check.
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
| Deletions, revoked grants, retained access verified | |
| Commands inventoried, unresolved, replayed | |
| Control review, simulated restart and independent acceptance time | |
| Recovery point gap = disruption minus latest clean transaction | |
| Recovery time = independent acceptance minus disruption | |
| Hold or pass, exceptions, owner, due date, retest and cleanup | |

One hour of data loss and four hours to restore are **proposed**. Record unknown
coverage as unverified and incomplete recovery as a hold. Separate simulated
measurements from independently verified service recovery. Never shorten the
reconciliation checks to meet a time target.

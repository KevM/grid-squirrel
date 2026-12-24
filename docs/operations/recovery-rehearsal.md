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

## 2026-12-21 synthetic restore — pilot on hold

Local origin/main at `a3c07dd1be9ff38021976fbd8254945f5944989a`.
One operator ran a disposable drill without independent acceptance. No live
services participated. All timestamps below are UTC on December 21.

- 43/43 offline model tests and 5/5 isolated restore cases passed with zero
  skips. The latter covered populated-target refusal, ZIP, legacy directory,
  rollback and bad inputs. Temporary copies used Node 26.15.1's test runner
  and boolean checks in place of Vitest. A local launcher ran the TypeScript
  verifier directly with Node. The restore script itself was unchanged.
- A temporary driver used PostgreSQL 18.7 with TCP disabled and a private
  socket. It recorded the source fixture transaction's commit at 12:51:24.740,
  dumped schema and data locally, then changed the mock reserve from 80% to
  65%. It saved the mock readback separately and destroyed the source.
- Disruption, detection and freeze were simultaneous at 12:51:24.995.
  The dump was already local. Cold provisioning and a target identity check
  preceded restore at 12:51:25.558–12:51:25.670 (112 ms). At 12:51:25.689
  the two joined history rows, total, next sequence value and old reserve
  matched expectations.
- The mock blocked a fresh read on the unreconciled image. By 12:51:25.733
  it had applied one account deletion with dependent cleanup, one grant
  revocation, one membership removal and one session invalidation, preserving
  the owner's access. It retired three commands and four jobs, including one
  later item each, checked seven synthetic switch values and updated only
  the local reserve copy from the mock readback.
- By 12:51:25.804 a new Node process had reloaded the reconciled image,
  rejected 14 delayed deliveries (two per retired ID) and performed one
  permitted read. Zero replay writes. A materialized sum rebuilt from the
  two verified rows by 12:51:25.815. Both clusters and temporary files were
  removed.

| Service | Synthetic gap / target | Elapsed to local check / target |
| --- | --- | --- |
| Active Battery Saver | 255 ms / 5 min, one missed reserve change | 809 ms / 30 min |
| Accounts and permissions | 255 ms / 1 h, four access events reapplied | 809 ms / 4 h |
| Settings, rates and jobs | 255 ms / 1 h, queue and controls only | 809 ms / 4 h |
| Historical readings | 255 ms / 24 h, two local rows | 694 ms / 48 h |
| Reports and forecasts | Aggregate rebuilt, forecast untested | 820 ms / 48 h for aggregate only |

The gap uses the shared fixture commit and disruption timestamps. Elapsed
times exclude independent review. These are component timings on a tiny
fixture, with access and queue state stored as JSON. The test supplied the
decisions and checked mock delivery permissions. It did not exercise real
authorization, lease expiry, scheduler catch-up or provider commands.

Operations still needs authorization and independent review for actual PITR
coverage, retention, acquisition and a representative isolated restore with
managed roles, policies, migrations and external history. Verify through-freeze
inventory, access denials, reserve ownership and newer intent, worker and
control behavior, and full rebuilds before recording service acceptance.
No pilot gate closes on these timings.

## Repeatable PostgreSQL and responder drill · 2026-12-21

The rehearsal used base `a531280188bbc1a09add6a4612ca16e921853002` plus
the new `scripts/recovery-postgres.test.mjs` fixture. Use a checkout containing
that fixture (for example, `44809ace`). Run from the repository
root as an unprivileged user with Node and a matching PostgreSQL toolchain
on a trusted PATH. Tested with Node 26.15.1 and PostgreSQL 18.7.

```sh
(
  set -eu
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  cp scripts/recovery-rehearsal.mjs scripts/recovery-rehearsal.test.mjs \
    scripts/recovery-postgres.test.mjs "$work/"
  cd "$work"
  env -i PATH="$PATH" HOME="$work" node --test recovery-*.test.mjs
)
```

The new test creates its own source and cold target under a private temporary
directory. Both use a Unix socket with TCP disabled. It accepts no backup or
target arguments. It uses a local custom-format dump and a fictional schema.
A missed timing objective prints `within=false` and requires HOLD even when
functional assertions pass.

47 tests passed, zero skipped. UTC on December 21, the source transaction
committed at 14:01:55.993. The dump was already local at disruption, detection
and freeze at 14:01:56.060. Provisioning began at 14:01:56.169. Restore ran
from 14:01:56.654 to 14:01:56.670. Both clusters stopped and cleanup succeeded.

| Component | Synthetic gap / RPO | Elapsed to local check / RTO |
| --- | --- | --- |
| Reserve and retired commands | 67 ms / 5 min | 1,173 ms / 30 min |
| Account and access paths | 67 ms / 1 h | 839 ms / 4 h |
| Settings, rate and jobs | 67 ms / 1 h | 1,173 ms / 4 h |
| Two history rows and sequence | 67 ms / 24 h | 637 ms / 48 h |
| Materialized sum | Rebuilt | 1,184 ms / 48 h |

The backup omitted six separately committed statements covering a deletion,
grant revocation, session invalidation, membership removal, two later work
items and changes to reserve, rate and one pause setting. After reconciliation the relational inventory
matched the frozen source. A restricted role tested grant and session denial
separately, membership removal with a fresh login and preserved owner access.
All seven pause values matched. A missing lease retirement blocked the mock
restart check. After repair and PostgreSQL restart, three commands and four
jobs stayed retired. Fourteen duplicate deliveries and a scheduler scan past
all due times found zero eligible writes. A fresh read succeeded.

In-memory sinks failed primary delivery for warning and recovery. The backup
received both without acknowledging. The simulated release owner accepted both.
Separate tests covered backup acceptance and missing or stale receipts. A
fictional deletion request retained its receipt time across escalation. The
private reply reached the local sink at 14:01:57.253 after mock verification
and a deletion check. Deadlines were simulated immediately.

**HOLD.** One operator supplied the journal, decisions and mock verification.
These timings exclude acquisition, staffed response and independent acceptance.
The drill cannot establish PITR or retention, managed roles and migrations,
application authorization, actual reserve and ownership, real worker behavior,
external history or forecast recovery. Complete the owner-only gates above and
[verify staffed delivery and support](incident-response.md#support-rehearsal)
through independent routes before accepting recovery.

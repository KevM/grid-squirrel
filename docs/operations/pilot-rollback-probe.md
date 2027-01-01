# D1 offline rollback probe — 2026-12-21

**HOLD.** This is local evidence for [D1](launch-verification.md#d-rollback-cutover-and-pilot)
and [candidate acceptance](candidate-acceptance.md). No deployed fallback is certified.

## #699 decision and tested forward fix

Local `origin/main` was `a531280188bbc1a09add6a4612ca16e921853002`.
No historical revision qualifies unchanged. Its parent has identical web app
source but lacks #699's backup listing retries and failure reporting. Earlier
revisions also predate that change. Do not promote an old artifact.

For a defect in **new Battery Saver starts only**, pause starts first. If the
start gate itself is suspect, the tested containment patch on that exact base
replaces only the declaration in
[`battery-hold-repo.ts`](../../cmd/next-app/src/features/battery-saver/server/battery-hold-repo.ts)
with `const startsAllowedSql = 'FALSE';`. The original Git blob is
`2bc3cfd572d3ed129b8de8914572708d5326051d` and the replacement is
`9b1fb86015d37314a07bff3ad09c585aec919ab9`. This pins a source variant,
not a built artifact. The patch exists only in the rehearsal copy. It leaves
all 166 migration files (directory tree `93e04f1129a24113088503821c192adaa82ebe83`),
backup and deploy guards, archive ownership checks, purge heartbeat and
diagnostic redaction untouched. These are preservation claims by patch scope.
The fixture does not execute the entire ledger or exercise archive storage.

Run the three processes as below with `PILOT_ROLLBACK_CONTAINMENT=1` on
**every** leg. Use the original, replacement and original blobs respectively.
All three passed with synthetic data on one socket-only PostgreSQL 18.7
cluster. Seed alone installed the fixture, now including the heartbeat migration.
Focused ESLint and TypeScript passed. No full build or full suite ran.

- Seed left seven pauses, an overdue hold and a second home's pending start
  claim. Its synthetic expiry was extended to one hour for process changes.
- Fallback temporarily cleared only the synthetic start pause. Even then,
  entry and dispatch renewal failed closed without a mock read or write.
  The unmodified candidate failed this negative control at the `startsAllowed()` check.
  Fallback reinstated the pause at revision 9, detected a missed purge slot,
  kept the redacted audit and restored the hold once to 20%.
- Return observed all pauses, revoked access and the heartbeat advance.
  It purged one overdue audit, confirmed an empty replay and verified reserve
  once across two passes with zero writes. After synthetic resumption at
  revision 16 the pending claim could renew and was released without dispatch.
  The ordinary three-leg restart also passed with containment unset or zero
  (tested with zero), ending at revision 14.

Keep the real pause set through replacement and recovery. Drain old workers
and reconcile claims, uncertain writes, overdue holds and pending readbacks.
A new binary cannot recall an already dispatched command. Hold for a reviewed
fix if restoration, verification or another subsystem is affected. Rebuild
through the guarded release path on current main, repeat the drill with the
actual fix and authorize resumption separately after reconciliation. The
return leg here proves continuity only. See [remaining gates](#before-authorizing-rollback).

## Historical restart evidence before #699

| Process | Git revision | Passed |
| --- | --- | ---: |
| Seed | 683583651754255b7f4c288714e41adad65e7493 | 263 |
| Fallback | a3c07dd1be9ff38021976fbd8254945f5944989a | 263 |
| Return | 683583651754255b7f4c288714e41adad65e7493 | 263 |

#694 is the preceding web change before #695's release safeguards. The immediate
parent of the candidate differs only in iOS test tooling. #694 retains the same
web source tree, package manifest and lock, migration inventory, Vercel configuration
and shared Swift package as the candidate. This tests process replacement and
state continuity. It cannot demonstrate recovery from a defect shared by both
versions or compatibility with older implementations. Use a forward fix for such
a defect. No deployment history or artifact identity was inferred from Git.

## Reproduction and observations

Use separate clean source exports of the two commits with the same
[probe](../../cmd/next-app/src/lib/pilot-rollback-postgres.test.ts) added to both.
The run used existing local dependencies, an empty process environment with
local tool paths and synthetic user, isolated home, Vitest with environment file
loading disabled, and PostgreSQL 18.7 listening only on a private Unix socket.
Use the battery test socket convention on port 55440. Run only this file in
three separate Vitest processes, setting `PILOT_ROLLBACK_PHASE` to `seed`,
`fallback`, then `return` in the order above. Seed recreates the disposable
`pilot_rollback` database. Keep that cluster running between phases. Never point
the test at an existing service. Destroy the cluster after the run.

- Seed ran the hold and activity fixture plus ten selected migrations, including
  identity protection, audit retention and the forward access repair. It started
  one synthetic hold, made it overdue, revoked consent by demoting and reinstating
  the operator, suspended the member, deleted a former audit subject and paused
  all seven controls. Only seed installed schema. The base tables are minimal
  fixtures. This was not a full migration chain or deployed ledger check.
- Both subsequent processes observed revision 7, all pauses, rejection of a stale
  edit and blocked starts. Neither could reuse the revoked grant or initiate a
  grant for the suspended member. Both saw the redacted audit. Fallback retained
  it and restored the overdue hold with one mock write to 20%. The timer path was
  called directly. The probe advanced the resulting verification deadline.
- Return purged one artificially aged audit. Two verification passes made one
  mock read, confirmed the reserve and made zero writes. Resuming each control
  advanced the revision to 14 and allowed starts again.
- Each leg also passed 85 membership PostgreSQL cases on a separate fresh
  socket cluster and 177 cases across 20 files. These independent fixtures
  covered emergency rehearsal and route guards, admin edits, cron SQL with
  scheduler and HTTP doubles, restoration safety, watchdog events, consent,
  retention, authorization, OAuth grants and decisions, TRMNL uninstall,
  Battery Saver routes and the mobile dashboard contract. The 789 executions
  include repeated cases. Only the three probe phases shared application state.
  Focused TypeScript and ESLint checks passed for the probe.

## Before authorizing rollback

Keep the current release queue and migration guards. Revert only reviewed
application changes on current main. Preserve the advanced schema, full inventory,
restore scheduler and verification-aware trigger. Both sources support the
five-minute merged job. Reject older servers that ignore a pause or cannot drain
pending restoration and verification. Check actual ledger contents, trigger,
targets, running jobs and queue before and after each switch. Never replay an
uncertain command. See [release constraints](../../cmd/next-app/README.md#production-migrations)
and [restoration](../battery-hold-monitor-operations.md#rehearsal-and-rollout).

These were real service, repository and route test executions with synthetic
providers. No production build, running Next server, signed-in client, widget,
real scheduler, alert delivery or provider was exercised. Rebind to the frozen
builds after pending changes. On authorized isolated beta repeat B4–B5 per
version, including each signed-in blocked and surviving path, in-flight work,
revocation, recovery and timed alert receipt and clearance. Separately repeat
C6–C8 on both hosts with old and current clients, routing, sessions, email,
passkeys, callbacks, existing integrations and consented reconnect. Require
the separate existing C9 observation and owner sign-off before D2. Keep the
three-monitor configuration unchanged.

## Historical integration check after #696

The current probe covers Battery Saver and emergency controls. Support grants and their purge job have since been retired.

The combined security and retention branch at `078ea373` passed the three
probe phases against one disposable, socket-only PostgreSQL cluster. After
seed, the operator applied `20261221071353_support_audit_purge_heartbeat.sql`
to the fixture. The fallback used the web library sources from #696
(`2e2f2e07`) with the new probe added. Return used the combined branch.
All three phases passed with the same stored state and synthetic providers.

This run checks continuity across the additive table change. The probe calls
the purge function directly. It does not verify scheduler delivery or missed-run
alerts. The separate account deletion PostgreSQL suite passed 50 cases,
including the heartbeat migration and missed-slot check. Neither result
certifies a deployed fallback. D1 remains open.

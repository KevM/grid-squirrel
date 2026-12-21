# Offline emergency control rehearsal

Use this as supporting evidence for [launch verification B4–B5 and D1](launch-verification.md).
The [PostgreSQL suite](../../cmd/next-app/src/lib/emergency-rehearsal-postgres.test.ts)
uses a fresh database, fictional rows, mocked Tesla clients and an in-memory event sink.
Each case rolls back on a dedicated connection. The suite skips without the Battery Hold
test socket. A skipped suite supplies no evidence.

## Reproduce in isolation

Use an empty working directory with the selected app sources, installed dependencies and
the eight SQL migrations listed in the suite. Use a clean non-login process, disable dotenv
loading in the test runner, set the app source alias and omit application setup scripts.
Start a disposable PostgreSQL cluster with TCP disabled, a private temporary socket matching
the Battery Hold harness and port 55440. Pass only that socket through
`BATTERY_HOLD_TEST_SOCKET` and the local cluster user through `USER`. From the isolated
app root run `vitest run src/lib/emergency-rehearsal-postgres.test.ts`. Require 15 passing
cases and zero skips. Stop the cluster after the run. The standard Battery Hold harness
also includes this file in its broader suite.

## Evidence to capture

- Record each switch separately. Battery Saver starts, Tesla rate plans, registration, AI,
  billing, TRMNL and calendars each cycle through revision 0 → 1 → 2. Check the actor,
  audit direction, stale edit rejection, unchanged neighbors, old singleton seed and
  recovery from a failed read. Registration also exercises returning and new users.
- Pause before dispatch and during a mocked write. The first blocks the command. The
  second leaves a tracked hold that can stop manually. An uncertain start without a
  hold requires investigation even if the watchdog is healthy.
- Check overdue and stale counts after a missed run. A definitive rejection clears the
  attempt. A lost acknowledgement keeps it. At 11 minutes, the watchdog warns and an
  immediate retry cannot send. Readback of the original reserve resolves the hold.
  A later owner change wins even after 15 minutes. Never replay an uncertain command.
- Confirm a legacy status update schedules readback and invalidates the old claim.
  Three failed reads escalate once. A late verification alone can raise the watchdog.
  Record the public status relative to the empty baseline, independently of alert events.
- In the simulated sink, silence opens at minute 16 and recovery clears at 26. A late
  older failure at 27 stays cleared. The next failure sampled at 30 opens on arrival at
  34 and clears at 36. These are fixture times. No monitor or delivery service runs.

## Owner-only acceptance

With separate authorization, repeat the signed-in B4 matrix on web and iOS. Include the
surviving paths, work already past each guard and revoked access after resume. Run
candidate → last compatible build → candidate with providers mocked. Compare all seven
settings, audit revisions, leases, pending attempts and verification work before and after
each hop. Stop on any unrelated change, lost work or duplicate command. Legacy SQL
coverage alone cannot establish binary compatibility.

Confirm responder receipt and recovery using approved drill evidence, including sample,
ingestion, trigger and receipt times. Preserve the three existing monitors. Keep any
physical reserve confirmation or live intervention under separate owner control.

## Offline run on 2026-12-21

Tested local origin/main `629ccd33291fe27ec85fb9e94a2407fa835a4cae`. The web source,
migrations and iOS source matched the initial checkout at `a3c07dd1be9ff38021976fbd8254945f5944989a`.
The final run used isolated source copies, local dependencies, a disposable socket-only
PostgreSQL cluster, synthetic sessions and blocked outbound IP traffic. No provider,
monitor configuration, app, device or delivery channel participated.

- Web passed 368 tests in 27 files with zero skips. This includes 361 existing checks
  (15 in the PostgreSQL rehearsal) and seven temporary admin route cases.
- Each temporary case started a mocked hold, read the admin endpoint, paused through
  POST, rejected the stale resume with 409 and read back the audit and all seven flags.
  It then stopped the hold manually, resumed and checked two audit rows and all flags off.
  Battery Saver, rate plans, registration, AI, billing, TRMNL and calendars each passed
  independently at revisions 0 → 1 → 2. Only the Battery Saver pause denied starts.
- Between pause and stop, the BatteryHoldRepo from
  `3ee8f1d035ea254977100ff3ab228cbc519e4d1b` read start permission and the same active
  hold as the candidate on either side. Each scenario recorded exactly two simulated
  reserve writes including start and stop. This checks older reads only.
- The existing rehearsal passed the missed-run, authorization loss, uncertain start and
  stop, owner override, readback escalation and failed-checker cases above. Simulated
  alerts opened at minutes 16 and 34 and cleared at 26 and 36. The late failure at 27
  did not reopen the alert. An uncertain start without a durable hold raised its own
  warning while the watchdog stayed healthy.
- Swift passed 21 tests in three suites on macOS. A temporary package used the core
  contracts, app state and presentation, and extracted refresh, command and error
  handling with a signed-in dashboard stub, API spy and simulated activity observer.
  A paused start mapped to generic unavailability, invalidated status and blocked a
  second submission until refresh. The host supplied the activity display limit and
  omitted real session management, telemetry, UI and ActivityKit.

These counts include temporary probes and cannot be reproduced by the 15-case command
alone. B4 still needs signed-in UI evidence, including surviving operations, in-flight
work and post-resume revocation for each integration. B5 still needs authorized delivery,
recovery and reserve readback evidence. D1 requires the actual compatible build round
trip and pending-work comparisons described above. No pilot gate was closed.

### iOS pause message follow-up

The 21-test run above injected a rejection into the coordinator. In the shipping source
at that revision, the HTTP client discarded every 5xx body before the coordinator could
see the reason. The start endpoint returns HTTP 503 with `battery_saver_starts_paused`
in the error field when it blocks dispatch. The client now recognizes this combination
only for a start, explains the temporary pause and keeps the existing status timestamp.
Other server failures still require fresh status. Stop and restore use the usual response
checks.

An isolated macOS Swift package compiled the command and response checks, coordinator
methods, presentation and contract code with synthetic HTTP responses and a dashboard
stub. The new networking and coordinator cases failed before the fix. After the fix,
24 tests in four suites passed, including a different 503, malformed body, wrong status,
restore with the pause body, and successful restore after a refresh. The iOS lint
wrapper passed. The package substituted an in-memory sender for URLSession.

On the combined branch, the unsigned iOS build for testing passed, as did iOS lint
and 989 macOS core tests. The build compiled the app and its tests without launching
the simulator. Simulator execution, signed-in UI, device and live evidence remain
outstanding.

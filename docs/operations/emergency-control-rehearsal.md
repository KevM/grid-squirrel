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

# Battery hold monitor hardening

This PR implements approved plan Tasks 1–2. It reuses `BatteryHold`; there is no
new lifecycle/job table, Apple push workload, activity registration, or iOS UI.

## Verified configuration, October 14, 2026

Read-only production SQL found pg_net **0.20.0** and this installed signature:

```sql
net.http_get(url text, params jsonb DEFAULT '{}'::jsonb,
  headers jsonb DEFAULT '{}'::jsonb,
  timeout_milliseconds integer DEFAULT 5000)
```

`restore-reserve-trigger` ran `*/15 * * * *` in PostgreSQL pg_cron and queues
HTTP through pg_net. Since November 2026 it runs `*/5 * * * *`, only while a hold
is active or a Live Activity needs work, and the route also delivers Live
Activity updates after the check (see
[`battery-hold-live-activity-delivery.md`](./battery-hold-live-activity-delivery.md)). It is separate from the daily Vercel cron configuration.
The generated schedule migration preserves the cadence and existing Vault secret
lookups, setting `timeout_milliseconds := 65000` explicitly.

Vercel project `pwusage`, production deployment `dpl_8BhUy6GddQXh9p9xYAswGnDvz2e6`,
reported Node **24.x**, plan **hobby**, `functionType: standard`,
`functionMemoryType: standard_legacy`, `isUsingActiveCPU: false`, and the existing
function default timeout **10 seconds**. These were inspected through the CLI
API with the existing project/team credentials; the connector lacked that scope.
The new route explicitly exports Node runtime and `maxDuration = 60`, keeping
within the legacy Hobby ceiling without requiring a Fluid Compute change.

References: [Vercel route duration configuration](https://vercel.com/docs/functions/configuring-functions/duration)
and [pg_net request semantics](https://github.com/supabase/pg_net).

## Budgets and failure behavior

| Work | Budget |
| --- | --- |
| Load active holds | 2 seconds |
| Concurrent site attempts | 3 |
| One site, including claim, history, tokens, restore and telemetry | 10 seconds |
| History refresh, within site budget | 4 seconds |
| Failure telemetry / lease cleanup | 1 second each, independently caught |
| Stop admitting additional work | after 30 seconds (`MONITOR_START_CUTOFF_MS`); skipped sites remain active |
| Live Activity reconcile (once per run, after the workers: expire, prune rows retired over 24 hours, sync live rows) | 2 seconds, isolated from the site deadlines, never fails the run |
| Database pool | 3 connections; acquisition 1s; statement 1.5s; lock 1s; query 2s |
| Route / pg_net caller | 60s / 65s |
| Hold processing lease | 120 seconds |
| Uncertain-write resend deferral | at least 15 minutes, with a reserve re-read |

For ten holds, four waves of at most 12 seconds (including both cleanup budgets)
plus the initial query fit inside the route duration with headroom. The worst
case is about 2 seconds to load, up to 30 seconds of admission, 12 seconds for
the last admitted site, and 2 seconds for the Live Activity reconcile: roughly
44 seconds, leaving Live Activity delivery the rest of the route's 55-second
plan (60 seconds allowed, 65 for pg_net). The run summary
reports `activitiesSynced`, the number of registrations advanced; `null` means
the reconcile was deferred (it timed out or failed, and the next run retries).
The timing test (`battery-hold-monitor-timing.test.ts`) models the full reconcile
budget, so raising it or adding a second step trips the guard that keeps
delivery's share of the route. This bounds
attempts under the tested conditions; it does **not** guarantee Tesla restoration
within 120 seconds or successful upstream responses. Work admission also bounds
larger queues; inspect skipped counts if the fleet grows beyond the tested size.

Live Activity registration and hold creation both lock the parent `Site` row
before locking or inserting a hold. Registration rechecks the latest hold and
the four-hour ended window after acquiring that lock, inside its transaction.
A replacement committed while registration waits is therefore rejected with
`410 hold_ended`; a replacement started after registration holds the site lock
waits for registration to commit. These locks cover database work only, with no
Tesla or APNs calls inside the transaction.

Real fetches receive the request-local abort signal. Token refresh, retry delays,
body reads and DB acquisition share that deadline; no retry starts after expiry.
A canceled or disconnected request can still have reached Tesla. A durable marker
written before the command prevents an immediate blind resend. Subsequent checks
read the current reserve: original confirms restoration, another user-selected
reserve cancels the hold, and the hold target defers a resend for one poll interval.
An explicit typed 401/403 rejection clears the attempt timestamp and reason
under the active claim owner, allowing immediate retry after reauthentication.
Transport failures (including a lost response to the post-refresh retry) retain
the marker. If clearing the rejected attempt fails, it remains conservative.
Token-refresh lock release and atomic revocation run in an independent one-second
cleanup scope after cancellation; failed cleanup falls back to lock expiry.
The existing manual/recent-hold reserve protections remain in place for first
attempts. Reconciliation checks reserve changes even for manual retries.

An atomic claim on the active hold id serializes overlapping monitors and manual
stop. Owner-conditioned release cannot release a successor's lease; an old hold
snapshot cannot issue a restore against a replacement hold. The lease is longer
than this function's lifetime and I/O budget. This is conservative coordination,
not exactly-once delivery across Tesla and PostgreSQL.

Timer and elapsed Auto deadlines precede history. Pending uncertain restorations
also reconcile before history. Fresh clocks are captured when queued holds start
and again after history. Load-driven early restoration requires a valid sample
within 20 minutes; stale/failed telemetry never disables a deadline restore.
Existing Site history-import and live-refresh claims remain separate and intact.

The route emits eligible, attempted, skipped, failed, completed and runtime counts
plus safe per-site statuses. No upstream errors or credentials appear in the cron
response/log summary. Telemetry and lease-release failures cannot stop peers.
Successful cron SQL means the request was queued; inspect pg_net HTTP responses
and endpoint logs to establish actual completion. A caller timeout proves neither
cancellation nor restoration.

## Reproduction and evidence

From the isolated worktree's `cmd/next-app`:

```sh
npm run test -- --run
npm run test:hold:postgres
npm run test:hold:timing
npm run test:compact
npm run lint
npm run build -- --webpack
```

The timing harness uses synthetic dependencies and deliberately hung I/O; it
never sends Tesla commands or reads credentials. The wall-clock run attempted
**10/10** holds, recorded **10 failed / 0 completed**, took **40,005 ms**, and peaked
at **3 workers**. `/tmp/battery-hold-monitor-timing.json` contains the metrics for
the most recent wall-clock run. Deterministic tests additionally cover delayed
history, one failed site with healthy peers, timer/Auto deadlines, clocks changing
while queued, stale/future telemetry, lost ownership, pending writes, token/rate
limit/body deadlines, late DB acquisition and late command completions.

Isolated PostgreSQL tests exercise the generated claim migration, ten competing
owners, lease expiry and stale-owner operations, manual stop racing a monitor,
replacement-hold identity, persisted uncertainty and retry intervals. The schedule
migration is tested against a local capturing stub; no HTTP request is executed.
CI runs the isolated claim fixture alongside the existing archive fixtures.

Full PostgreSQL-enabled web run: **1,276 passed**, with seven hold integration cases
run separately and one existing unrelated skip. (The final task log records any
later test additions.) Lint, TypeScript and the webpack production build passed.
Default Turbopack encountered the local sandbox's worker port-binding restriction;
webpack is the verified build path, without modifying the user's dev server.

## Rollout boundary

No hosted migration, scheduler change, deployment, or real Tesla command was
performed. Review and deploy both generated migrations with the application;
the claim columns must exist before the new monitor/manual restore code runs.
After deployment, verify the emitted route duration is 60s and the pg_net job
command includes 65000ms before enabling real hold traffic. Observe failed/skipped
counts and pg_net responses over a normal poll interval. Preserve the claim and
uncertainty columns if rolling application code back; old code does not understand
uncertain restoration markers, so avoid rolling back during pending commands.

## Pause new Battery Saver starts

Use this when new activations are suspect. This control covers every home using the selected database. It leaves status, notice dismissal, manual stops, compensating restores, scheduled recovery and Live Activity delivery available. It does not affect rate plan writes or Tesla's own app.

Apply the [migration](../cmd/next-app/db-migrations/20261218144822_battery_saver_start_control.sql) before deploying the server. Confirm all serving versions enforce the switch. Older builds ignore it, including after a rollback. A new database allows starts by default. Check the switch again after any database restore.

1. Record the operator, environment, reason and time privately. Confirm the target database and run the following as an authorized operator. Commit the update before verifying through a separate connection.

```sql
UPDATE "BatterySaverControl" SET starts_paused = true
WHERE singleton RETURNING starts_paused;
```

2. Verify exactly one row reads true. No row blocks starts on the new code and requires investigation. A database read failure also prevents a new command. Do not use a live Powerwall start as a probe.

```sql
SELECT starts_paused FROM "BatterySaverControl";
SELECT count(*) AS live_claims FROM "BatteryHoldStartClaim" WHERE expires_at > now();
SELECT count(*) AS active, count(*) FILTER (WHERE safety_expires_at <= now()) AS overdue
FROM "BatteryHold" WHERE status = 'active';
```

3. The final authorization point is the start lease renewal statement. A renewal that saw the prior state may still dispatch, including Tesla client retries. Repeat the checks after claims drain and reconcile newly active holds and uncertain writes with the [incident lead](operations/incident-response.md#battery-saver). Claims can also represent site maintenance. Never delete claims or disable the restore job to enforce a pause.
4. For otherwise valid starts with a usable Tesla connection, web and iOS share the same POST route. Expect HTTP 503 with error `battery_saver_starts_paused` and [blocked start telemetry](operations/observability.md#battery-saver-start-pause). An empty event stream can simply mean nobody tried.
5. After the incident lead approves resumption, run the update with `starts_paused = false` and confirm one false row. Check the next legitimate start and subsequent restore. A pause has no automatic expiry.

Rehearse on disposable PostgreSQL with `bash scripts/test-site-membership.sh` from the web app. Run `npm test -- --run battery-hold-start-safety.test.ts battery-hold-service.test.ts battery-hold/route.test.ts` for the mocked command paths.

## Verify the reported reserve

A start changes the expected reserve to the target. A restore changes it back to the original. Each transition queues a read on the same hold in the same database transaction. The API still acknowledges the command immediately. A later match confirms what Tesla reports at that time, without proving which actor changed it. A quick stop can supersede the start before the first read.

After five minutes, the next gated cron run can read site info. It runs restoration and Live Activity delivery first. If at least eight seconds remain in the 55-second budget, the verifier claims up to three due rows for one minute and reads them concurrently with four-second deadlines. Failed or mismatched reads become eligible after four minutes, normally on the next five-minute tick. Three completed failures end verification and emit an alert event. A crashed worker can be retried when its claim expires. An empty queue adds no scheduled HTTP requests.

Verification never sends a command. It ignores superseded work, including a newer hold on another site row for the same hardware. A restore in progress takes precedence over start verification. Cancellation clears pending work. Uncertain restores still follow the existing reconciliation and 15-minute retry guard. A start that times out before a hold exists generates an immediate warning and needs operator investigation. It has no durable hold to check.

For triage, inspect the latest hold privately. Compare status, target, original reserve, verify_result, verify_attempts and verify_due_at with the current Tesla app reading and the owner's intent. An unavailable connection may need reauthorization. A mismatch can reflect an owner override or cached data. Do not replay a write based on these diagnostics. Follow the [incident guide](operations/incident-response.md#battery-saver) and [alert instructions](operations/observability.md#reserve-verification-alerts).

### Rehearsal and rollout

Run `bash scripts/test-battery-hold.sh` from the web app. The isolated PostgreSQL suites exercise the scheduler gate and forced due times with mocked Tesla responses. They cover a missed check, late and overlapping results, transient stale data, persistent mismatch, missing access, invalid readings, timeout, lost acknowledgement and a later homeowner override.

Apply both migrations in order before deploying the server. On staging use synthetic homes and a Tesla test double with outbound commands disabled. Repeat the cases above, confirm queue and alert recovery, and ensure empty queues stay quiet. Never seed simulated overdue holds against real grants. For a rollback to a server without verification, restore the prior restore-reserve-trigger definition from the November 23 cron migration to avoid repeated idle requests. Retain the schema and restore scheduler.

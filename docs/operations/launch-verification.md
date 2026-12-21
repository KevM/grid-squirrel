# Grid Squirrel launch verification

The release owner runs this checklist in order for each candidate. Start at **HOLD** with registration
limited. Use the [candidate evidence matrix](candidate-acceptance.md) and a private copy of the
[blank release record](pilot-release-record.md). Tick a box only after every applicable case
passes. Repeat affected checks after any build or configuration change. Prior drills in the [readiness
plan](../plans/production-readiness.md) establish history only.

| Record one row per case and environment | Required entry |
| --- | --- |
| Scope | Check ID, UTC date and time, owner role, environment, host role, server and client builds |
| Result | Expected and observed behavior, PASS / HOLD / unverified, sanitized counts, latency or event names, reviewer |
| Follow-up | Missing evidence or risk, responsible role, due date, retest result and next decision time |

Keep contacts, approvals and attribution private. Share only sanitized summaries. Exclude identifiers,
household readings, provider settings, raw logs, screenshots, links from messages, credentials and
incident details. Missing evidence, unexpected access, uncertain target or any failed expectation means
**HOLD**. Stop the affected work, preserve safeguards, assign a responder and follow [incident
triage](incident-response.md#triage) for suspected harm. Resume only after independent verification and
release owner approval.

## A. Scope and offline checks

- [ ] **A1 · Release owner** —
  Identify the candidate, last compatible release, review window, primary and backup responders, staffed
  hours and independent contact route. Record who may authorize each environment, test identity, change,
  rollback and communication. Confirm candidate build, lint and test evidence for web, iOS and widget.
  Keep public registration limited through pilot review.
- [ ] **A2 · Engineering and security** —
  Review changes since the [May audit](../../Security.md) against applicable ASVS Level 2 controls.
  Include linking and recovery, passkeys, domain transfer, session revocation, device storage, shared
  homes, admin access, Tesla writes, calendars, AI, billing and TRMNL. Run isolated regression cases
  with fictional users and mocked providers. Check redaction with synthetic sensitive fields. Record
  independent scope, gaps and fix retests privately. Hold for unresolved critical findings.
- [ ] **A3 · Operations** —
  Run the [offline recovery tests](recovery-rehearsal.md#run-locally). Require every positive and
  negative case to pass, including rejection of incomplete evidence and zero replay. Record test counts
  separately from restore measurements.
- [ ] **A4 · Engineering** —
  Using the [email capacity cases](email.md#shared-production-and-beta-capacity), simulate shared daily
  and monthly warnings, stale or missing observations, throttling, exhaustion, bounce, retry and
  recovery. Verify bounded retries, safe sign-in feedback, accurate counts and independent warning
  routing to a test sink. Unknown capacity must block expansion.

## B. Owner-authorized isolated rehearsal

Use disposable synthetic accounts and homes only. Before any hosted test, obtain the environment owner's
approval and independently verify the project, [Dev marker](../dev-database-copy.md#the-dev-marker)
where applicable, serving builds and isolation from customers. Block provider egress and use test
doubles for commands, mail, callbacks and alerts. If beta cannot isolate a scenario, use a matching
isolated staging build and leave the beta check open. Never exercise real Tesla commands, including
automatic restoration during deletion.

- [ ] **B1 · Engineering** —
  Sign in on web and iOS as an owner, another member and an unrelated user. Compare dashboard, history,
  settings and connected app scope with the [authorization rules](../../Authentication.md). Deny
  unrelated access and home commands without the caller’s own verified Tesla authority.
  Deny platform changes to non-admins. Run the matrix’s support and membership races.
  Remove membership and revoke grants. Verify fresh
  requests lose access while the remaining member retains it. Exercise cancelled, duplicate and
  account-switched linking, expired and reused challenges, removed passkeys and revoked carry-over
  sessions. Require no unintended link, session or data disclosure.
- [ ] **B2 · iOS, web and privacy owners** —
  Follow the [deletion cases](../privacy/launch-review.md#owner-verification-with-disposable-accounts)
  and [server contract](../../Authentication.md#6-account-deletion). Open deletion directly from iOS
  Settings and sign-in gates and from web. Check demo exclusion, browser identity, expired session and
  cancellation before confirming. Use separate fixtures for sole home, shared departure and
  rejection of legacy requests to delete a home for everyone. Verify intended membership, archive cleanup, calendars, forecasts,
  displays and connected apps. Simulate active Battery Saver with and without another usable member.
  Where restoration is required, failed or uncertain confirmation must keep account and session intact
  with 409. Verify safe completion after mocked recovery.
- [ ] **B3 · iOS owner** —
  Leave a second device offline during deletion or revocation. Force-quit, relaunch, reconnect and
  switch accounts. Repeat for local sign-out and simulated cleanup failure in both sign-in modes. Record
  what remains visible before the device learns of deletion. Require stale data to be identified, no
  false success offline, rejection of old access on reconnect and no prior account data after cleanup or
  account switch. Inspect widgets, notifications, Live Activities and cached history. Hold for leakage
  or a discrepancy with disclosures.
- [ ] **B4 · Admin and engineering** —
  Run every row below in signed-in [Emergency controls](incident-response.md#emergency-controls). Record
  baseline and revision. Demonstrate authorized success, pause one switch, refresh and verify the audit
  change, blocked path and surviving path. Check work already in flight separately. Reject a stale edit.
  With approval restore only the changed setting, verify audit and fresh success, and ensure revoked
  access stays revoked. Record seven individual outcomes. Stop on any unrelated switch change.

| Switch | Block while paused | Verify while paused |
| --- | --- | --- |
| Battery Saver starts | New starts from web and iOS | Manual stop, scheduled restore, verification and watchdog using mocks |
| Tesla rate plans | Sending a plan | Local preview and bills |
| Registration | New email and Tesla accounts | Existing sign-in and reconnect. Use a fresh code after resume |
| AI | MCP, registration, approval, exchange and refresh | Denial, listing and revocation |
| Billing | Integration creation and external bill reads | First-party bills, listing and revocation |
| TRMNL | Setup, management, lookup, webhook and updates | Uninstall and user sessions |
| Calendars | New syncs and transient map stops | Saved trips, settings and removal |

- [ ] **B5 · Operations and engineering** —
  Simulate a missed run, overdue hold, repeated failures, lost authorization, uncertain write, failed
  checker and later owner override. Follow the
  [watchdog](observability.md#battery-saver-restoration-watchdog) and [reserve
  rehearsal](../battery-hold-monitor-operations.md#rehearsal-and-rollout). Verify overdue and failed
  checks are detectable, mismatches escalate, superseded work is ignored, recovery clears alerts and
  healthy empty queues stay quiet. Record trigger and clear times at the test sink. Never retry an
  uncertain command manually.
- [ ] **B6 · Operations and independent reviewer** —
  Run all [incident exercises](incident-response.md#practice-and-close) and [isolated restore
  gates](recovery-rehearsal.md#owner-only-recovery-gates) with synthetic data. Time disruption through
  independent acceptance. Inventory commands before reconciling deletions, memberships, sessions and
  grants through freeze. Verify all seven settings, no stale access and zero unresolved or replayed
  commands before a mocked restart. Verify the next check and disposal. Keep real workers disconnected.
  Record measured recovery time and recovery point gap separately.

## C. Owner-only service verification

The following steps require separate authorization from each service owner. This checklist grants no
access or approval to deploy, change providers, rotate credentials, contact customers or modify
monitors. Use designated test identities and consenting owners only. Keep destructive cases in B. **No
real Tesla commands** in any phase. If read-only operation cannot be assured, stop.

- [ ] **C1 · Security and operations** —
  Obtain owner attestations for MFA, least privilege, branch protection, scanning, dependency alerts,
  preview retirement and environment isolation across source control, hosting, DNS, database, Tesla,
  email, Apple and logs. Require evidence of recovery without the primary device, test rotation and the
  separate credential owner's disposition of shared credentials, older checkouts, signing changes and
  sign-in notice. Confirm actual point-in-time coverage against [service recovery targets](recovery-rehearsal.md#service-recovery-targets) and B6. Daily backup success alone cannot establish coverage.
- [ ] **C2 · Email owner** —
  Verify [sender and delivery](email.md) authentication, current limits and fresh account-wide usage
  including beta and other senders. Budget for cohort sign-ins, retries and other mail in both windows.
  Confirm allowlisted delivery, webhook outcome, independent warning and recovery receipt with approved
  test destinations. Record headroom and delivery delay. Never exhaust live quota. Hold for missing
  monitoring, stale totals or insufficient margin.
- [ ] **C3 · Support and privacy owners** —
  From an approved external test mailbox verify inbound receipt, assignment and reply. Confirm [private
  reporting](../../.github/SECURITY.md), private reports where available and reviewed security.txt
  contact and renewal ownership before publication. Rehearse lockout, duplicate accounts, shared removal
  and privacy requests under [support procedures](incident-response.md#support-and-communications).
  Require verified ownership, deadlines and escalation without manual bypass. Approve staffed hours
  before promising response times.
- [ ] **C4 · Privacy and release owners** —
  Reconcile the 16 recorded [owner decisions](../privacy/owner-decisions.md) and sign off the
  [privacy review](../privacy/launch-review.md) against B1–B3 and the D5 diagnostics checks,
  including retention by data type, shared visibility, deletion exceptions and backups, vendors, terms, launch regions, notification
  duties and App Store disclosures. Keep disconnected-home expiry disabled pending [policy
  approval](../../TODO.md#tesla-disconnection-and-retention-2026-12-16).
- [ ] **C5 · Operations and support** —
  Follow [pilot monitoring](pilot-monitoring.md). Verify ingestion and exactly three Axiom monitors,
  **Service failures**, **Auth and account health** and **Cron heartbeat and daily email cap**. Confirm
  Battery Saver alert and recovery receipt by responders using authorized drill evidence. Verify
  independent five-minute home, health and sign-in checks on beta before cutover and production after
  cutover, legacy coverage and email and Discord outage and recovery receipt using a disposable target.
  Rehearse notices for all six service categories on private staging. Confirm fallback access during DNS
  failure, expiry, customer-channel test receipt and backup escalation. Record both transitions
  separately. Silence alone fails verification.

### Signed-in matrix

Run C6–C8 first on beta and repeat on production after D2. Record each host, web browser and physical
iOS build separately. Before the move verify current routing and preserve a valid legacy test session.
Apply the [domain rules](../../Authentication.md#domain-move-and-carry-over) for the actual phase.

| Environment | Legacy host | Launch host |
| --- | --- | --- |
| Beta | pwusagebeta.fm.rodeo | beta.gridsquirrel.app |
| Production | pwusage.fm.rodeo | gridsquirrel.app |

- [ ] **C6 · Web owner** —
  Check TLS, expected deployment and healthy `/api/health` on both hosts. After the move verify
  signed-out navigation and login reach the intended launch path without loops, signed-in carry-over
  preserves the account, and legacy API, discovery and callback paths remain served. Verify no passkey
  offer on the legacy host. Check existing AI refresh and TRMNL behavior with controlled integrations.
- [ ] **C7 · Web and iOS owners** —
  Follow [email and passkeys](../../Authentication.md#emailed-sign-in-and-passkeys). On each client
  receive and verify a fresh email code, reach the correct dashboard, enroll a passkey on the intended
  host, sign out and sign back in with it. Verify Apple association, native prompt and same-host
  browser/app use. Confirm both methods in the authentication dashboard. Sign out everywhere and verify
  rejection on both clients and hosts, then recover with a registered passkey.
- [ ] **C8 · Account owner** —
  With separate consent for account linking, verify fresh Tesla connection and reconnect from web and
  iOS, correct return destination, intended membership and fresh read-only data. Verify no duplicate
  account. Distinguish session sign-out from [Tesla
  disconnect](../../Authentication.md#disconnect-tesla). Never disconnect a needed restore connection.
- [ ] **C9 · Operations and consenting home owner** —
  Observe an existing eligible real [delayed
  readback](../battery-hold-monitor-operations.md#verify-the-reported-reserve). Wait for normal
  verification after five minutes. Compare the latest non-superseded expected state privately with the
  reported result, owner's intent and Tesla app. Record only phase, delay, attempts and match outcome.
  No sample means unverified. Never create a hold, force a job or change reserve. Escalate mismatch,
  uncertainty or missing access under [Battery Saver response](incident-response.md#battery-saver).

## D. Rollback, cutover and pilot

- [ ] **D1 · Release and engineering owners** —
  Rehearse candidate → last compatible build → candidate on isolated beta. Run B4–B5 with mocked
  providers on each version. Separately repeat C6–C8 on authorized beta hosts after confirming the
  isolated drills are closed. Check old clients, existing integrations, email, passkeys, both domains,
  migrations, scheduler and [trigger
  compatibility](../battery-hold-monitor-operations.md#rehearsal-and-rollout). Record exact safe build,
  routing and schema constraints. Reject any build bypassing a pause or losing restoration. If no
  rollback is safe, hold and prepare a forward fix.
- [ ] **D2 · Release owner** —
  Require A–B, C1–C5, beta C6–C8, an existing production C9 sample and D1 before authorizing a separate
  change window. Follow the [domain cutover](../../TODO.md#domain-move-piece-4b-2026-12-15) and [iOS
  release steps](../../TODO.md#grid-squirrel-rename-step-2-2026-12-13). Verify backup, migrations, old
  writer retirement and email cleanup before enabling accounts. Coordinate aliases, redirect exceptions,
  partner registration, consent origin, passkey domain, Apple association, release API host and minimum
  version. Verify supported clients and expected 426 for obsolete versions. Confirm webhook continuity
  and track deferred legacy retirement.
- [ ] **D3 · Release owner** —
  Repeat C2, C5 and C6–C8 on production and confirm C9 evidence remains applicable. On regression halt
  invitations, notify responders privately and use only the separately authorized compatible rollback.
  Preserve controls, restoration and pending work. Repeat affected checks before reconsidering. Record
  GO for a bounded cohort only with all gates passed, no unresolved critical incident and successful
  recovery drills. Otherwise record HOLD.
- [ ] **D4 · Release owner** —
  Complete the [daily pilot sheet](pilot-monitoring.md#daily-pilot-sheet--release-owner) for seven days.
  Review sign-in and carry-over gaps, mail, overdue holds, stale readings, support backlog, limits and
  cost. Immediately pause expansion for any unexplained command, cross-home exposure, broken recovery or
  widespread sign-in failure. After a week review missed alerts, false alarms, command volume threshold
  and email margin within the existing three monitors. Record a separate expansion GO or HOLD in the
  plan with UTC date, builds, owner, evidence, risks, rationale, cohort size and next review. Require
  the same gates as D3.
- [ ] **D5 · Release owner** —
  Assign the [recurring reviews](pilot-monitoring.md#expansion-and-ongoing-reviews) and verify diagnostics on web Support and iOS Settings → About.
  Confirm no report appears before preview. Cancel must clear it. With synthetic data,
  verify that copied or shared text matches the preview and excludes account details,
  household identifiers, locations and calendar links. Stop if either client sends data automatically.

## Readiness plan coverage

| [Plan section](../plans/production-readiness.md) | Evidence |
| --- | --- |
| 1. Powerwall controls and detection | B4–B5, C5, C9, D1, D4 |
| 2. Security and continuity | A1–A4, B1, B6, C1–C2, C5–C8 |
| 3. Privacy and support | B1–B3, C3–C5, D5 |
| Cutover and pilot | C6–C9, D1–D4 |
| Ongoing | A2, D5 |

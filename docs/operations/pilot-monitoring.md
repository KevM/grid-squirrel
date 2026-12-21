# Pilot monitoring and public status

Owner checklist for [launch readiness](../plans/production-readiness.md#cutover-and-pilot--release-owner).
Hosting, alert delivery, recovery and approval remain unverified. Record dates and
sanitized outcomes privately. Keep names, contacts and incident details out of public copy.

## Before inviting anyone · operations and support

1. Assign a primary and backup, staffed hours, escalation deadline and a contact
   route independent of the affected provider. Confirm both can update the
   [static page](../../status-page/README.md) during loss of app access. Choose
   independent hosting and a fallback address reachable during primary DNS failure.
   Serve only the public files over HTTPS with revalidation on every request.
   Verify the host permits the page’s local and inline scripts. Share the address
   with the cohort in advance. The page itself sends no notifications.
2. Follow [independent uptime checks](observability.md#auth-abuse-and-production-health).
   Verify five-minute external keyword checks on the launch host gridsquirrel.app
   for the homepage title, the healthy result at `/api/health` and the actual
   sign-in heading at `/sign-in`. Check final destinations so a redirect to a
   different page cannot pass. Retain legacy coverage through cutover. Separately
   check the independent page title and that its notices file loads.
3. Use a disposable test target to rehearse failure and recovery without affecting
   customers. Confirm email and Discord receipt for both transitions by primary
   and backup. Compare with the manual Production uptime workflow after checking
   its target. Verify real email and passkey sign-in through dashboard access
   on web and iOS. A page heading alone cannot establish successful sign-in.
4. In private staging rehearse maintenance, outage and recovery for each row below.
   Verify text with a screen reader and narrow view, reload from an independent
   connection, test expiry and confirm each notice reaches the chosen customer
   channel. Record receipt times separately from operator alerts.

## Triage and escalation

A responder acknowledges and records UTC onset, affected workflows and build.
Escalate immediately to the backup if the primary is unavailable or misses the
agreed deadline. For an unexplained command, cross-home exposure, broken recovery
or widespread sign-in failure, pause expansion immediately and follow
[incident response](incident-response.md). Use its existing seven controls.
Never replay a command from an alert. If monitoring is silent, verify external
probes and ingestion before drawing conclusions.

Support posts verified impact and a next update time within staffed coverage.
For maintenance use “We’re updating [service]. [Expected impact]. Our next
update is due by [UTC time].” For continuing incidents use “We’re still
investigating [impact]. [Safe workaround]. We’ll update this page by [UTC time].”
Renew before expiry. Escalate missed updates to the backup. If the page is down,
use the prearranged independent customer channel.

| Service | Outage copy | Owner evidence before recovery | Recovery copy |
| --- | --- | --- | --- |
| App and website | Some people can’t open Grid Squirrel or load their dashboard. | External checks clear and affected clients load signed-in dashboards. | The dashboard is loading again. |
| Sign-in and email | Some people can’t sign in or are waiting longer for email. | Fresh email delivery, verification and passkey sign-in reach the dashboard. | Sign-in emails are arriving and sign-in is working again. |
| Tesla connection | Some homes can’t refresh their Tesla connection. | Affected connections refresh and a fresh reading arrives. | Connected homes can refresh again. |
| Energy readings and history | Readings may be out of date. Check the time of your last reading. | Source times advance and affected history gaps close. Report partial recovery separately. | New readings are arriving and history has caught up. |
| Battery Saver | Battery Saver may have trouble restoring your reserve. Check your backup reserve in the Tesla app. | Confirm intended reserves independently for affected homes and a clean watchdog sample. | We’ve verified reserve restoration for the affected homes. |
| Integrations | [Integration] updates are delayed. Your information may be out of date. | Confirm delivery at the affected display, calendar or connected app. | [Integration] is receiving new updates again. |

Narrow copy to confirmed impact. Publish recovery through the same channels,
verify receipt and close under the incident guide. An expired alert is insufficient.

## Daily pilot sheet · release owner

Record UTC date, build, reviewer, cohort size, observation window and missing data.
Use only the [three existing Axiom monitors](observability.md#axiom-personal-monitor-budget).
These are documented settings. Verify live coverage separately.

| Source | Record each day |
| --- | --- |
| Service failures · 5 min | Cron, sending, quota, webhook, TRMNL, Tesla configuration and control-read errors. Record [watchdog](observability.md#battery-saver-restoration-watchdog) overdue, stale, uncertain and late verification counts separately because they overlap. Record [reserve alerts](observability.md#reserve-verification-alerts) and verified outcomes. The initial volume rule is 10 dispatches in 10 minutes. Investigate even one unexplained command. |
| Auth and account health · 15 min | Review [auth dashboard](observability.md#auth-abuse-and-production-health) successes and failures by method, latency, rate limits, missing verifications, Tesla refresh and delivery gaps. Compare with external sign-in checks. Count sign-in attempts separately from renders, retries and carried sessions. Flag delivery still missing after 30 minutes. |
| Cron heartbeat and daily email cap · hourly | Record missing jobs and [daily cap warning](heartbeat-and-email-cap.apl) at 80 sends since UTC midnight. Check actual remaining capacity including shared usage separately. |
| Supplementary manual review | Log external downtime, oldest [live source time](../../cmd/next-app/src/lib/mobile-dashboard-contract.ts), missing timestamps and delayed history outcomes. A stale hold check measures a different condition. Record open tickets, oldest unanswered, provider headroom, daily cost and monthly projection from owner summaries. |

Capture action, assignee, due date and next check. Proposed manual prompts pending
owner approval include readings older than 15 minutes at two active homes, routine
tickets unanswered for one staffed business day and consumption above 80% of
an agreed allowance. These do not change alerts or delay mandatory escalation.

## Expansion and ongoing reviews

After seven days record date, builds, owner, daily evidence, recovery drills,
false alarms, missed incidents, proposed threshold changes, unresolved risks,
decision (GO or HOLD), reason, next cohort size and review date in the launch
plan. Hold for unresolved critical incidents, missing recovery evidence or
unaddressed stop conditions. Review the initial command threshold and email
headroom before expansion. Keep any future tuning within the three groups.

Assign named owners and backups privately with last review, next due date and
actions for the [recurring schedule](../plans/production-readiness.md#ongoing).
Operations and support review failures and tickets daily. Engineering and release
review dependencies and costs weekly. Operations and privacy review access and
retention monthly. Engineering and operations rehearse restores and incidents
quarterly. Security rehearses secret recovery twice yearly. Release commissions
an independent security review annually. Engineering verifies rollback and
security regressions every release.

## Independent publishing drill

Start with the [empty static page](../../status-page/README.md). From the repo root
run `env -i PATH=/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin HOME=/var/empty node --test status-page/status.test.mjs`.
The simulated page checks all six services, invalid notices, concurrent incidents
and independent expiry. It cannot verify hosting, accessibility or delivery.

**Pending owner authorization.** Use a private staging audience and fictional
incidents only. Record one row per service and transition with UTC publish,
independent reload, customer test receipt, responder acknowledgement, expiry,
reviewer and outcome. Use the service table above for impact and recovery proof.

1. With app sign-in and primary DNS unavailable to the test client, have the backup
   independently access the host and publish maintenance at the fallback address.
   Verify HTTPS and revalidation of both files from a second connection.
2. Stage overlapping outages. Withhold primary acknowledgement and time backup
   escalation. Recover one service only after the reviewer confirms its evidence.
   Reload and verify the other outage still appears. Repeat for all six services.
3. Let a notice expire on an open page. Require Unverified within one refresh
   interval. Simulate a missing notices file and check the fallback text. If the
   status host fails, keep it unavailable to the test audience through both
   transitions for an affected service. Have the backup use a customer channel
   accessible without the app, primary DNS, status host or transactional mail.
   Confirm the test recipient sees the correct service and outage, then the
   matching recovery after reviewer clearance. Record both receipt times.
   Responder alerts and a later page reload cannot establish either receipt.
   If the backup misses the agreed deadline, escalate independently to the
   release owner and keep HOLD.
4. Withdraw drill notices and verify the empty page independently. HOLD for stale
   claims, missed deadlines, inaccessible fallback, missing receipts or inability
   to publish without the app. Require a repeat pass before release review.

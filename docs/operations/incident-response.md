# Incident response and support

Use a restricted case record. Keep the public tracker free of customer details, credentials and vulnerability reports. These are internal response goals pending staffing and drills.

## Triage

1. Assign one lead and a backup. Record UTC discovery time, case reference, affected feature, build, scope, last known good state and next update time. Escalate to the backup through a separate channel if the lead cannot respond.
2. Treat possible cross-home access, credential exposure or unauthorized commands as SEV1 and escalate immediately. Treat a missed reserve restoration or widespread outage as SEV2 and respond within an hour. Escalate uncertain command ownership to SEV1. Aim for one business day for individual service issues and three for minor defects.
3. Preserve minimal evidence in restricted storage. Record request references, sanitized event names, timestamps and deployment changes. Limit access, record who handled evidence and set a review date for disposal. Never copy raw authentication material into a ticket.
4. Pause rollout. Assign containment and communication owners. Record each intervention, expected effect, rollback and actual result. Confirm incident scope independently of the original report.

## Emergency controls

The incident lead assigns an admin to open **Admin → Emergency controls** on the intended host. Confirm the database and serving builds first. All homes and deployments sharing that database are affected. Apply the emergency controls migration before the app release. It preserves the Battery Saver setting and leaves new switches enabled for normal traffic. Older builds can bypass application checks even after migration. Account creation is enforced in the database.

1. Refresh settings and record the prior state privately. Select **Pause** for the affected capability, confirm the host and check the refreshed setting and recent changes. A stale revision requires a fresh decision.
2. Verify a blocked request and an unaffected path using a controlled account. Check in-flight work separately. A pause does not cancel sent commands, erase cached data or invalidate credentials.
3. Investigate the cause. Revoke compromised grants or tokens before resuming. After the incident lead approves, restore only the settings changed for this incident, refresh, verify a successful operation and record the result. Rehearse both directions on beta with isolated test data and simulated Tesla writes.

| Switch | What stops | What remains available |
| --- | --- | --- |
| `starts_paused` | New Battery Saver starts | [Stop and restore](../battery-hold-monitor-operations.md#pause-new-battery-saver-starts), verification and watchdog |
| `tariff_paused` | Sending rate plans to Tesla | Local rates, previews and bills |
| `registration_paused` | New accounts through email or Tesla | Existing sign-in and reconnect. A consumed email code needs replacing after resume. |
| `ai_paused` | MCP requests, client registration, approval and token exchange or refresh | Denial, grant listing and revocation |
| `billing_paused` | Integration token creation and external bill reads | First-party billing, listing and revocation |
| `trmnl_paused` | Device site lookup, setup, management, webhook and display updates | Uninstall and normal user sessions |
| `calendars_paused` | New calendar syncs and transient map stops | Saved trips, settings and removal |

If the admin page is unavailable, a database operator can read the singleton and run a guarded update. Substitute the chosen column and observed revision for this example. Require exactly one returned row. If none returns, investigate before retrying. To resume, use the new revision and set the same column to false. Never delete or recreate the row to reset a pause.

```sql
SELECT * FROM "BatterySaverControl" WHERE singleton;
UPDATE "BatterySaverControl" SET tariff_paused = true
WHERE singleton AND revision = 42 AND NOT tariff_paused
RETURNING revision, tariff_paused;
SELECT changed_at, actor, control, paused FROM "EmergencyControlAudit" ORDER BY id DESC LIMIT 20;
```

The audit records an admin fingerprint or SQL role. Keep individual attribution for shared roles in the restricted case record. See [control events](observability.md#emergency-controls).

## Contain and verify

| Signal | First response | Evidence before resuming |
| --- | --- | --- |
| Unexpected reserve or missed restore | Follow the Battery Saver procedure below. | Current reserve confirmed, pending work reconciled and next scheduled check observed. |
| Suspected takeover or cross-home access | Restrict affected access. Help the verified owner secure email and sign out everywhere. Investigate memberships, passkeys and connected apps separately. | Old sessions and grants fail, only intended members retain access and recovery works. |
| Exposed credential or compromised provider | Use a trusted device and independent recovery identity. Restrict access, preserve audit records, revoke exposed credentials and replace affected secrets across consumers. Check deployments, DNS and newly granted access. | Old credential rejected, replacement works, persistence and downstream access reviewed. |
| Integration or log disclosure | Stop affected sharing or collection, restrict copies and identify recipients and retention. Request removal from public channels and assess any exposed credentials. | Redaction verified with synthetic input, impacted records scoped and recipients contacted as appropriate. |
| Database corruption or exposure | Restrict access and writes, isolate recovery from email, Tesla and scheduled workers. Follow the [restore guide](../database-backups.md). | Reconcile later deletions, memberships, revoked grants and commands before reconnecting workers. Check data integrity and authorization with test accounts. |
| Sign-in or upstream outage | Compare independent availability, [service events](observability.md) and [email delivery](email.md). Check recent changes and provider status. Roll back only to a compatible release. | End-to-end sign-in and recovery alerts verified. Check queued work before resuming. |

### Battery Saver

1. Check the affected time window, scheduled end, latest processing attempt, pending write and authorization status using the [monitor guide](../battery-hold-monitor-operations.md). A quiet restore route can be normal when no work is due.
2. If activation is suspect, follow the [start pause procedure](../battery-hold-monitor-operations.md#pause-new-battery-saver-starts). If older builds still serve traffic, escalate to engineering immediately. Keep manual stop and scheduled recovery available where trusted. If the command path itself is compromised, isolate it and arrange manual verification with affected owners.
3. Ask the owner to check the current backup reserve in Tesla's app. Explain any pending retries. Never assume a timed-out write failed, blindly replay a command or override a more recent owner change. Escalate unresolved state to engineering.
4. Check for other overdue homes. Confirm current Tesla state and reconcile pending work before closing. [Disconnect Tesla](../../Authentication.md#disconnect-tesla) can refuse removal of a needed restore connection. Do not bypass that safeguard. If credentials are compromised, contain immediately and coordinate manual recovery.

## Support and communications

- Acknowledge privately with a case reference and next update time. Ask for approximate time, time zone, app build and a redacted description. Never request passwords, codes, session exports, private calendar links or full screenshots.
- For a locked-out user, offer the normal email or registered passkey flow. An inbound email, screenshot or knowledge of a home address is insufficient proof. If normal verification fails, escalate privately. Do not manually merge accounts, transfer homes, change email or release data on that evidence.
- Route access, correction and deletion requests to the privacy owner. Log receipt and applicable deadline. Verify ownership through an authenticated flow, confirm scope for shared homes and explain backup retention. Confirm completion privately.
- For widespread impact, publish only verified symptoms, affected functions, safe workarounds and the next update time through an unaffected channel. For example, “Some people can’t sign in. We’re investigating email delivery. If you’re signed in, stay signed in. Our next update will be at [time UTC].”
- For possible data exposure, involve the privacy lead and counsel promptly. Record affected regions, obligations, decisions and deadlines. Do not wait for a completed investigation to assess notification duties.

### Support rehearsal

Use fictional people A and B sharing a home and C outside it. Role-play intake,
handoff and reply privately. Have a reviewer try each refusal before the allowed
path. Record receipt, assigned role, verification method and outcome, due time,
next update, escalation, reviewer and closure in UTC. Omit proof material.
The receiving owner must acknowledge the handoff. If the agreed deadline passes,
contact the backup independently, then the release owner if nobody accepts.
Keep the case assigned until accepted. Escalate suspected harm immediately.

| Request | Refuse or escalate | Evidence for a pass |
| --- | --- | --- |
| A lost their phone and asks to change email | Reject a forwarded receipt as proof. Never enroll a new factor for them. | A uses the normal registered passkey or verified email path. With neither available, the case stays restricted and escalated without a reset. |
| A reports two accounts and wants them combined | Do not confirm another address exists or merge by matching names. | Test access to each account separately through normal sign-in. Engineering reviews unresolved duplication. No home, history or grant moves through support. |
| C asks to remove B, then A requests the same | Reject C and verify A’s authority for that specific action. Shared membership alone is insufficient. | Use only a supported authorized flow in isolation. Check B loses access on old and new sessions and A retains intended access. Escalate missing controls or a pending restore without overriding safeguards. |
| A requests a copy or deletion including B’s information | Route to the privacy owner on receipt. Do not disclose B’s data or promise immediate erasure. | Owner acknowledges scope, deadline and verification outcome. Rehearse an overdue handoff and private completion notice only after independent confirmation. |

**Owner verification pending.** Agree staffed coverage, time zone and backup
deadline. With separate approval, use an outside test mailbox and fictional
references for two distinct intake paths.

1. Send a new ticket directly to the published support address. Confirm it
   reaches the restricted queue. Have the assignee accept and reply privately.
   Verify the matching reference reaches the outside inbox. Reply once more
   and confirm the follow-up reaches the assigned case.
2. Use the [plain test message](email.md#test-send) to check Reply-To. Never
   reply to a sign-in or account message, which can quote sensitive material
   even in the subject. Check that Reply selects only the published support
   address without editing it. Send a second fictional request with the primary
   assignee unavailable. Verify independent backup acknowledgement and a
   matching reply in the outside inbox under the handoff rules above.

Record UTC times and roles for each leg separately. An automatic acknowledgement
cannot establish assignment or a human reply. HOLD for misrouting or missing
receipt. Keep message content and headers out of the evidence record. Verify the
[private reporting route](../../.github/SECURITY.md), private vulnerability
reports where available and contact and renewal ownership before publishing
security.txt. HOLD for lost mail, unstaffed escalation or any ownership bypass.

### When mail is unavailable

Treat outbound delivery, inbound support and responder notification as separate
checks. Replies, locked-out requests and private security reports share the
support mailbox. A reply to a sign-in email cannot serve as a backup route.
If intake fails, use the [independent status channel](pilot-monitoring.md#triage-and-escalation)
to announce the interruption and a previously verified private alternative.
Keep sensitive details off public channels. If no alternative works, keep HOLD
and escalate to the release owner. Reconcile queued requests by original receipt
time when intake returns.

Withhold mail for both warning and recovery. Use a separate provider and identity
to reach the backup, then the release owner on missed acknowledgement. Record
each acknowledgement independently. The [offline exercise](email.md#capacity-rehearsal-and-decision)
models this handoff only. Before closing, verify inbox receipt, completed sign-in,
an inbound ticket and reply, and customer recovery notice receipt independently.

## Practice and close

Run exercises with synthetic accounts and mocked commands. Simulate a missed restore during a provider outage, a stolen session on a shared home and recovery from a backup predating deletion. For each, record detection time, who received the alert, containment, user communication, verification and elapsed recovery time. Fail the exercise if a responder cannot be reached, stale access returns or a command is replayed.

Use a facilitator to withhold the primary alert route and inject each complication
below. Time detection, independent backup acknowledgement, containment and
reviewer acceptance separately. Use a private test sink for all communications.

| Inject | Expected response | Reviewer challenge |
| --- | --- | --- |
| Restore overdue during Tesla outage, then a timeout and newer owner change | SEV2. Follow [Battery Saver](#battery-saver), preserve trusted recovery and draft a reserve check notice. Escalate uncertain ownership to SEV1. | Reject a retry based on timeout. Require fresh mocked readback matching the latest intent, reconciled queue and next watchdog check. |
| Stolen session on A’s shared home, then an old grant still works | SEV1. Restrict access, involve security and privacy, review sessions, factors and grants separately. | Keep HOLD after sign-out alone. Require old access denied, B’s intended access intact and A’s verified recovery. |
| Backup predates deletion and contains queued work | Keep workers isolated and hand off to the [restore exercise](recovery-rehearsal.md#owner-only-recovery-gates). | Reject a healthy dashboard as sole proof. Require independent reconciliation and zero replay evidence from that exercise. |
| Sign-in outage with normal homepage and silent mail alerts | SEV2. Pause invitations, escalate independently and follow the [capacity drill](email.md#capacity-rehearsal-and-decision). | Require end-to-end recovery and both warning and clear receipts. Rehearse [public updates](pilot-monitoring.md#independent-publishing-drill) privately. |

Keep rollout on HOLD for missed escalation, failed safeguards, unresolved critical
impact or missing evidence. Repeat failed cases. Only the release owner may
authorize GO after independent acceptance and the remaining launch gates.

Close after independent verification and a final user update. Record a sanitized timeline, contributing causes and corrective actions with owners and due dates. Link follow-up work from the [readiness plan](../plans/production-readiness.md) without copying sensitive evidence.

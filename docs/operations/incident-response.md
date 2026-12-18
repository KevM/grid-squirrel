# Incident response and support

Use a restricted case record. Keep the public tracker free of customer details, credentials and vulnerability reports. These are internal response goals pending staffing and drills.

## Triage

1. Assign one lead and a backup. Record UTC discovery time, case reference, affected feature, build, scope, last known good state and next update time. Escalate to the backup through a separate channel if the lead cannot respond.
2. Treat possible cross-home access, credential exposure or unauthorized commands as SEV1 and escalate immediately. Treat a missed reserve restoration or widespread outage as SEV2 and respond within an hour. Escalate uncertain command ownership to SEV1. Aim for one business day for individual service issues and three for minor defects.
3. Preserve minimal evidence in restricted storage. Record request references, sanitized event names, timestamps and deployment changes. Limit access, record who handled evidence and set a review date for disposal. Never copy raw authentication material into a ticket.
4. Pause rollout. Assign containment and communication owners. Record each intervention, expected effect, rollback and actual result. Confirm incident scope independently of the original report.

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

## Practice and close

Run exercises with synthetic accounts and mocked commands. Simulate a missed restore during a provider outage, a stolen session on a shared home and recovery from a backup predating deletion. For each, record detection time, who received the alert, containment, user communication, verification and elapsed recovery time. Fail the exercise if a responder cannot be reached, stale access returns or a command is replayed.

Close after independent verification and a final user update. Record a sanitized timeline, contributing causes and corrective actions with owners and due dates. Link follow-up work from the [readiness plan](../plans/production-readiness.md) without copying sensitive evidence.

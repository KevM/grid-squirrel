# Support access history

The authorization service must await `recordSupportAccess` for every start and
view before releasing data. Pass stable identifiers, the same customer-visible
reason throughout a grant, and category labels for each view. Keep raw records
and private notes out of these fields. Use the grant start time for `started`.
Only a pending, unexpired, unrevoked grant can receive a start notification.
While it remains pending, retries must reuse the same grant ID and time.
Never treat an audit row as authorization.

An unconfirmed start stays internal. A missing verified address, suppressed
message, quota error, delivery failure or storage error rejects the call. A
successful send means provider acceptance. A failure after acceptance can leave
a customer with an email and no active access. The grant service discards failed starts. A new request requires fresh consent.
Deleting a grant, including through membership removal, closes its audit history.
Repeated end events preserve the first recorded end time. End authorization immediately
on revocation even if recording the end fails. Retry failed audit writes.
Removing the operator's administrator role or disabling either the operator or
the granting customer permanently revokes their pending and active grants in
the same transaction. Restoring the role or reactivating either account requires
new consent. Grant insertion locks both user rows so concurrent status changes
cannot miss a grant.
History counts an unclosed session as ended after 24 hours.

Only the granting member receives the start email. The history query returns
that member’s sessions while they remain authorized for the home. Account
does not currently expose support access or history.
Suspension and pending archive erasure hide the entry and current home name.
In shared mode, other current members can see and revoke active grants without
seeing the reason or personal history. Legacy mode limits these actions to the
owner. Both modes require an active account, unsuspended access and a home
that is not paused for archive erasure.

Platform switches use the existing EmergencyControlAudit
trigger and admin history. They have no individual household target and send
no support email. Site-specific operational notices belong with the affected
operation and must never broadcast to unrelated homes.

## Account deletion and audit expiry

[Decision 12](../../../../../docs/privacy/owner-decisions.md) applies to access
audits independently of support cases. The first deletion of the customer or
home clears both identifiers, the reason and notification state in the same
transaction. Each session receives a fresh random reference, with no lookup
table. The administrator ID, session and view times, deletion time and
`history_status` category survive. Review the allowlist in the
[retention migration](../../../db-migrations/20261221002730_support_audit_retention.sql)
before adding categories. Removing membership or revoking access alone does
not start this clock. Deleting an administrator closes their grants and keeps
the administrator identity in other customers’ history.

### Rollout and verification

1. Before rollout check migration ordering and count audits missing a matching
   customer or site, without exporting details. The migration rejects orphans.
   If any exist, pause for owner review of original deletion dates and approved
   disposal where dates are unknown. Never reset the clock to rollout time.
2. Apply the retention and [heartbeat migrations](../../../db-migrations/20261221071353_support_audit_purge_heartbeat.sql)
   after the audit and grant migrations, before deploying either route.
   The singleton starts at the rollout slot. It contains no customer data.
   Confirm the application role can read and update it.
   Verify the application role can execute `public.purge_support_audits()`.
   Rehearse shared and sole deletion, revocation, late inserts and replay on
   disposable data. Never restore identified rows to roll back.
3. The daily user check at 08:21 UTC and the independent purge-only job
   at 20:21 UTC delete eligible rows and dependent views in one statement.
   Eligibility begins at 89 elapsed days (2,136 hours), including equality.
   Verify both schedules and a successful response from the purge-only route
   after deployment. The second run leaves room for scheduler delays before
   the 90-day limit. A missed run can consume that margin. Investigate missed
   runs immediately. The next successful run flags overdue rows before removal
   with `support-access.purge.overdue` without logging identifiers.
4. Check existing logs for `support-access.purge.failed` and verify the count of
   eligible rows is zero after each run. On failure investigate permissions,
   migration state and locks. An authorized operator can retry with
   `SELECT public.purge_support_audits();` and verify the returned count.
   A direct function call does not advance the route heartbeat. Check the
   oldest eligible age and overdue count first so recovery preserves evidence.
   Never shorten a hold. At hold expiry check eligibility and verify removal
   separately. Recheck after restores. Live execution remains pending.
5. Check the heartbeat after each expected completion. Its last_slot should
   equal the latest 08:21 or 20:21 UTC slot. A stale or absent row requires
   immediate investigation even if both routes are silent. A successful route
   after a gap emits `support-access.purge.missed` even for an empty queue.
   The update and purge commit together. A replay within a slot cannot cover
   a future slot. A delayed call counts toward the slot when it actually runs.
   Cross-check deployment and scheduler history for the individual endpoint.
   One missed run can exhaust almost all margin. Recover before the oldest
   unheld record reaches 90 days and escalate late proof separately.

### Incident exceptions

Before expiry, require restricted approval documenting purpose, the minimum
fields needed, named custodian, access restrictions, review date and explicit
finite expiry in the separate incident register. Record only the random
reference there for correlation. An authorized custodian sets `preserve_until`
on that single already-redacted row and verifies one row changed. Never restore
identifiers or put incident notes into the audit. Confirm custodian and approval
authority before using this process. Review on the documented date, clear the
timestamp on early release and require fresh approval for any extension.
At expiry run the purge and verify absence of the reference in both tables
once 89 days have elapsed. Record the outcome in the restricted register.

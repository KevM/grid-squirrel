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
Removing the administrator role or disabling the operator account permanently revokes
pending and active grants in the same transaction. Restoring the role or reactivating
the account requires new consent. The grant
insert locks the operator row so a concurrent demotion cannot miss it.
History counts an unclosed session as ended after 24 hours.

Only the granting member receives the start email and sees that session in
Account → Support access history while still a member. Other current members
can see and revoke active grants without seeing the reason or personal history. Platform switches use the existing EmergencyControlAudit
trigger and admin history. They have no individual household target and send
no support email. Site-specific operational notices belong with the affected
operation and must never broadcast to unrelated homes.

# Pilot retention verification, 2026-12-21

Tested local origin/main at `683583651754255b7f4c288714e41adad65e7493` plus
[the five new mock checks](../../cmd/next-app/src/lib/history-archive/erasure-offline.test.ts).
[Owner decisions](owner-decisions.md) govern the comparisons. Owner choices do
not authorize expiry, public guarantees or submission.

## Follow-up in the same worktree

The original observations below describe the baseline before implementation.
The follow-up corrects masked email wording and both source manifest summaries,
traces widget runtime logging and conditional export, and rejects padded member
keys in the dry run. Neither expiry path has an execution adapter. The archive
worker checks ownership again under lock and at proof, rejects ambiguous keys
and distinguishes late verification. The daily user check reports outstanding
escalations without resuming them. The two existing audit routes share a
[slot clock](../../cmd/next-app/src/lib/support-access/README.md#rollout-and-verification).
Apply its migration before either route. A slot gap is visible on recovery.
Silence still requires operator review.

The follow-up used the same isolated approach plus component render and
mocked cron tests. 81 Vitest and 15 Node tests passed. Scoped lint, TypeScript
compilation and isolated bundles passed. The full application build and
repository-wide tests were excluded to avoid configuration loading.
A separate disposable socket-only PostgreSQL rehearsal passed 14 checks. It
used synthetic tables, the audit and archive migrations, in-memory objects
and application queries. It covered slot gaps, rollback, duplicate runs,
89 and 90 days, active and expired holds, concurrent reservations, a new
reference during proof, early retry rejection and late recovery. These
checks do not cover the complete migration chain or provider races.
See [widget evidence](ios-app-store-answers.md#widget-request-evidence)
for the remaining signed-build and recipient questions.

## Original offline evidence

75 passed, zero skipped. Node 26.15.1, Vitest 5.1.2. Used an isolated temporary
source copy, clean process environment, empty home, installed dependencies,
environment file loading disabled and no project startup. Run only the listed
TypeScript suites with Vitest, mapping the app and library aliases to copied
sources. Use throwing placeholders for mocked service dependencies. Run the
operational suite separately with Node's test runner. Focused ESLint and strict
TypeScript compilation passed for the new test. No full app build or database
execution. Results cover control flow and projections only.

| Suites | Passed | Evidence and limits |
| --- | ---: | --- |
| account-deletion-request, account-deletion-service | 5 + 22 | Mock route, selection, shared homes, restoration and follow-up failures. No real transactions or hardware. |
| retention/account, energy, report, rehearsal | 4 + 6 + 7 + 9 | Fixed clocks, activity attribution, notices, membership, incomplete evidence, deadline equality, late proof and unresolved business calendar. |
| history-archive/erasure-storage, erasure-offline | 2 + 5 | Mock response and listing checks plus actual attempt logic against scripted query results and in-memory keys. The clean case saves the year and orphan before removal, checks each and relists. Retained object and late write escalate. Foreign locator and stale reservation leave both homes intact. |
| scripts/operational-retention | 15 | Synthetic contact, delivery, recovery, log and support inventory. No evidence of provider enforcement. |

## Policy and implementation

- **Implemented on request, decisions 4–5.** After confirmation and safety
  checks the service removes eligible primary data immediately, retaining
  other members' homes. Blocked requests require escalation within one business
  day. Logging that target does not establish a staffed calendar or delivery.
  Verify concurrency, ownership, recovery, independent Tesla revocation and
  device cleanup separately.
- **Initial archive attempt implemented, retries manual.** The transaction
  records a manifest per dropped home. The database starts 168 hours at the
  insert statement, slightly earlier than the post-commit service estimate.
  Preserve the original deadline. After commit the service attempts verification.
  Three attempts total, retries at least an hour apart. Pending at deadline or
  proof after deadline requires escalation. Verify writer drain, tombstones,
  references, full namespace, version history and backup expiry independently.
  No scheduled retry or observed deadline delivery. A cleared queue is insufficient.
- **Disabled, decisions 1–3.** Account inactivity projects 12 months independently.
  Interaction or successful attributed Tesla, Battery Saver or TRMNL use resets it.
  Require recovery and a fresh activity, membership and restoration check.
  Home clocks start together at the latest continuous inactive and disconnected
  start across all members. Six months covers raw Tesla readings only. Twelve
  covers remaining data including derived history. Other homes retain history
  until deletion. Any member's reconnection or useful activity resets both.
  Failed sync, maintenance and empty polls do not. UTC calendar month clamping
  and exact notice timing are rehearsal assumptions. Both tracks need 30-day
  and seven-day notices, per member and stage for homes, export for homes and
  clear restoration. No expiry or notice execution in the rehearsal. Verify
  complete events, receipts, locked rechecks, raw/derived separation across
  compact records and archives, export and recovery fidelity before approval.
- **Audit purge wired in source, decision 12.** First customer or home deletion
  triggers redaction of both IDs, reason and notification state, rotates the
  reference and restricts view categories to history_status. Administrator
  identity and times remain. Revocation alone does not start expiry. Views
  cascade. Eligibility starts at 2,136 elapsed hours inclusive, maximum 2,160,
  subject to documented holds with explicit expiry. Verify removal at hold end.
  Support cases use a separate 90 days from closure. Hosting and Axiom limits
  are one and 30 days from ingestion respectively. Recovery copies have a
  separate 90-day cap from creation alongside count limits.
- **Synthetic schedule check.** Extracted 08:21 and 20:21 UTC from the
  check-users and second-purge migrations and eligibility from the retention
  migration. For each of 1,440 minute-aligned deletion times, added 89 days
  then selected the first, second or third eligible slot. Assuming instantaneous
  success, no holds and no delay, worst ages were 89d 11h59m, 89d 23h59m and
  90d 11h59m. With two consecutive misses 1,438 exceeded the cap and two hit
  equality. This models timing only. Migration guards, deployment, permissions,
  execution, backlog and overdue handling require separate verification.

## Disclosure comparison and follow-up

Parsed both source plists. All five app rows match the [draft answers](ios-app-store-answers.md)
for email, user ID, coarse location, other user content and other data, each
linked for app functionality. Both declare tracking off and zero tracking domains.
The widget declares zero collected types despite independent refresh with home
and session context. The privacy page describes that transmission. Determine
persistence and recipient use before deciding collection. The launch review's
three-type summary predates the five-row manifest. The privacy page also describes
other members' email addresses without specifying masking. Decision 4's identity
supplement and the repository's memberLabel use masked addresses.

Likelihood estimates use 1 (unlikely) to 5 (observed or certain under the stated
condition). Impact describes the consequence if unresolved.

| Prior status | Likelihood | Impact and proposed follow-up |
| --- | ---: | --- |
| Known, open | 5 | High. Expiry projections cannot enforce limits. Keep disabled and close the evidence gates above. |
| Known, partially addressed | 4 | High. Failed archive attempts can outlive seven days without staffed follow-up. Assign ownership and rehearse deadline reconciliation. |
| Known timing risk, newly quantified | 3 | High. Two missed purge runs generally breach the cap. Verify both runs and define recovery before the next deadline using existing operations. |
| Existing disclosure gate, open | 3 | High. Widget and recipient collection may be understated. Reconcile signed app, extensions, SDKs, Maps, calendars, diagnostics, identifiers, financial data, AI and marketing with actual processing and store answers. Hold submission. |
| Newly observed wording drift | 5 | Medium. Correct the stale launch summary and specify masking during privacy copy review. No evidence of an unmasked disclosure in this check. |

**Pending separate authorization.** Live provider, deployment, schedule,
database, backup, delivery, escalation, signed build, device and App Store
Connect checks. No live configuration or monitor access. Preserve the three
existing Axiom monitors. Privacy and release approval remain open.

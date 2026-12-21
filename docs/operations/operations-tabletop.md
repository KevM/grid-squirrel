# Operations drill handoff · 2026-12-21

**HOLD.** Reviewed local `origin/main` at `2e2f2e07f1a8c6a4e6522176c875b8d25a7f7ffb`
through #696. No remote refresh, frozen candidate or #697 evidence assumed.
Use [launch verification](launch-verification.md) for ordering and the private
[pilot record](pilot-release-record.md) for results. This note grants no authority.

## What can be reused

- B5 and C5 have different witnesses. The [offline control run](emergency-control-rehearsal.md#offline-run-on-2026-12-21)
  observed simulated transitions. The [December 18 drill](../plans/production-readiness.md)
  established historical inbox receipt. Neither proves candidate routing or current backup receipt.
- B6 and C1 share the [recovery record](recovery-rehearsal.md#measurement-record).
  The December 21 local restore excluded independent acceptance. A daily backup and
  fast local checks leave point-in-time coverage and service deadlines unverified.
- C2 and C3 have [offline mail and consent evidence](candidate-acceptance.md#december-21-offline-run-through-695).
  Acceptance, inbox delivery, successful sign-in, ticket receipt, assignment and reply
  are distinct outcomes. C4 has [16 choices](../privacy/owner-decisions.md) pending verification and approval.

## Shortest owner sequence

1. **Release owner** completes A and B1–B4 first. Freeze builds and configuration,
   agree staffed hours, time zone, response deadlines, primary and backup routes
   and nominate an independent reviewer. Obtain scoped approvals for staging,
   synthetic identities, target creation and disposal. Verify isolation independently.
2. **Operations and engineering · B5–B6.** Use one isolated window and private sinks.
   Combine the overdue outage inject with B5, the stolen session with B1 evidence,
   the pre-deletion backup with the timed B6 exercise and the silent sign-in outage
   with A4 fixtures. Run [all four challenges](incident-response.md#practice-and-close)
   with primary routing withheld. Capture each detection, backup acknowledgement,
   containment, trigger, clear and review separately. Include the quiet queue and
   broken checker controls. Follow the [restore gates](recovery-rehearsal.md#owner-only-recovery-gates)
   on a disposable synthetic target. Inventory before cleanup, test expired leases and
   missed schedules across mock restart, verify all seven controls and disposal.
   Score each service through independent acceptance. Keep real workers disconnected.
3. **Security and service owners · C1.** Review [access evidence](production-access.md)
   and actual retention and recoverable boundaries against B6. Obtain separate
   credential-owner attestations. Carry P8 forward to C5 and keep C1 open until then.
4. **Mail, support and privacy owners · C2–C3.** Approve test destinations and
   communications separately. Check [headroom](email.md#capacity-rehearsal-and-decision)
   before sending. Use the same approved outside mailbox for separate sign-in
   and ticket threads. Verify authentication, delivery event, receipt, assignment,
   reply and absent-assignee escalation. Run [support challenges](incident-response.md#support-rehearsal)
   privately and confirm private reporting and renewal ownership before publication.
   Under decision 4 reject both C and A asking to remove B. In isolation B may
   leave through their own authorized flow. Check B loses access and A retains it.
5. **Privacy and release owners · C4.** Bring forward D5 diagnostics evidence
   for review with B1–B3. Require implementation and disclosure sign-off on all
   choices. Keep disconnected-home expiry disabled.
6. **Operations and support · C5.** Obtain separate routing, recipient and private
   publishing approvals. Verify ingestion and exactly three existing Axiom monitors.
   Record Battery Saver trigger and recovery receipts separately from independent
   mail warnings and disposable uptime transitions. Verify both responders receive
   email and Discord outage and recovery, five-minute beta probes and legacy coverage.
   Use one [private publishing session](pilot-monitoring.md#independent-publishing-drill)
   for six services, DNS loss, expiry and fallback. Capture customer test receipt
   separately. Withdraw notices and verify baseline. Repeat C2 and C5 after D2
   on production under D3. Leave actual reserve observation to C9.

Stop on uncertain target, unsafe egress, real commands, stale access, missing history,
unresolved work, replay, missed objectives, changed monitor count or missing receipt.
Preserve isolation, escalate suspected harm immediately and keep the current assignee
until handoff is acknowledged. Never retry an uncertain write. Require independent
retest and release owner approval before resuming.

## Offline timing exercise

Copy [the standalone test](operations-tabletop.test.mjs) alone into an empty directory
and run `env -i HOME=/var/empty PATH=/usr/bin:/bin:/opt/homebrew/bin node --test operations-tabletop.test.mjs`
there with Node 24+. Six cases passed without skips on Node 26.15.1. Five check
the [service limits](recovery-rehearsal.md#service-recovery-targets), including late
review and incomplete rebuilds. One models delayed intake and acknowledged handoff.
The 10 and 20 minute offsets are fictional. These tests validate arithmetic and
role-play expectations only. They measure no service, staffing or delivery.

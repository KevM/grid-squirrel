# Pilot release record

**Start on HOLD with registration limited. All live results are unverified.** Make one private
copy per candidate. Keep this repository copy blank. Use [launch verification](launch-verification.md)
for the cases and [production readiness](../plans/production-readiness.md) for scope and history.
This record grants no authority to make changes. Never issue real Tesla commands during verification.

## Freeze the candidate · Release owner

| Baseline | Private entry |
| --- | --- |
| UTC window, release owner, cohort limit and next review | |
| Primary and backup roles, staffed hours, independent escalation confirmed | |
| Candidate commit, server deployment, iOS and widget archive builds, supported client range | |
| Environment and host roles, routing phase, schema revision and configuration revision | |
| Last compatible commit and deployment, installed client builds, migration and scheduler constraints | |
| D1 round trip evidence, rollback authority and stop conditions | |

Reconcile each PR below against the exact candidate, including any merged changes. Record included revisions or excluded scope,
affected checks and any remaining gap. A branch, merge or earlier drill cannot establish deployment
or acceptance. Hold if required behavior or evidence is missing.

| Pull request | Candidate disposition and revision | Checks to repeat | Owner and blocker |
| --- | --- | --- | --- |
| #676 | | | |
| #677 | | | |
| #678 | | | |
| #679 | | | |
| #680 | | | |
| #681 | | | |
| #682 | | | |

## Evidence index

Link each entry to sanitized, candidate-specific case records by check ID, UTC time, role, environment,
host role and build. Include expected and observed results and independent reviewer. Separate offline,
isolated, beta and production evidence. Keep contacts, identifiers, provider settings, raw logs and
incident details out. Use PASS, HOLD or unverified. Blank, skipped or stale evidence is unverified.

| Gate | Accountable roles and source | Evidence reference | Result |
| --- | --- | --- | --- |
| A1–A4 | Release, engineering, security and operations · builds, review, [recovery](recovery-rehearsal.md) and [mail capacity](email.md) | | |
| B1–B3 | Web, iOS and privacy · access, [deletion and device cleanup](../privacy/launch-review.md) | | |
| B4–B6 | Admin, engineering, operations and independent reviewer · [controls and restoration](emergency-control-rehearsal.md), [incident exercises](incident-response.md#practice-and-close) and measured restore | | |
| C1–C5 | Service owners · [production access](production-access.md) and credential owner attestation, recovery coverage, mail, support, [privacy decisions](../privacy/owner-decisions.md), [app and widget disclosures](../privacy/ios-disclosure-audit.md) and [monitoring](pilot-monitoring.md) within three Axiom monitors | | |
| Beta C6–C8 | Web, iOS and account owners · both hosts and clients | | |
| Production C9 | Operations and consenting owner · existing read-only sample, absent sample stays unverified | | |
| D1 | Release and engineering · candidate → fallback → candidate, controls and both hosts per [rollback guide](domain-cutover.md#rollback-and-follow-through) | | |
| D2 | Release owner · separately authorized [cutover](domain-cutover.md) and iOS release checks | | |
| D3 | Release owner · production C2, C5 and C6–C8 repeated, C9 applicability reconfirmed | | |
| D4 | Release owner · seven [daily sheets](pilot-monitoring.md#daily-pilot-sheet--release-owner) and threshold review | | |
| D5 | Release owner · recurring reviews assigned and support links verified on both clients | | |

## Blockers and retests

| Check and gap | Responsible role and due UTC | Fix revision | Retest evidence, result and reviewer | Next review UTC |
| --- | --- | --- | --- | --- |
| | | | | |

Hold on any failed or unverified required case. After a fix, build or configuration change, repeat
affected cases and dependent gates on the resulting candidate. Require independent verification and
release owner approval to resume. If rollback is unsafe, hold for a forward fix. After rollback,
repeat D3 before reopening.

## Decisions · Release owner

| Decision | GO / HOLD | UTC and owner | Evidence, residual risks and rationale | Cohort limit and next review UTC |
| --- | --- | --- | --- | --- |
| Enter D2 change window | | | | |
| D3 invite bounded pilot | | | | |
| D4 expand after seven days | | | | |

- Require A–B, C1–C5, beta C6–C8, production C9 and D1 before D2.
- Invite only after D2 and D3 pass, recovery exercises succeed and no critical incident remains open.
  Keep public registration limited.
- Pause expansion immediately for an unexplained command, cross-home exposure, broken recovery or
  widespread sign-in failure. Follow [triage](incident-response.md#triage).
- Reapply D3 criteria at D4. Record the separate expansion decision in the readiness plan using
  only a sanitized summary. No automatic expansion.

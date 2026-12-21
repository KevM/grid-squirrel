# Production access and infrastructure evidence

**HOLD · All owner checks are unverified.** Use this worksheet for C1 of
[launch verification](launch-verification.md), with B6 for recovery and C5 for alerts.
It grants no access or change approval. The release owner keeps registration limited
until the [readiness plan](../plans/production-readiness.md) gates pass.

## What the repository establishes

| Source | Evidence and boundary |
| --- | --- |
| [CI](../../.github/workflows/ci.yml) | Defines Run Tests, Build App and label-gated preview deployment. The [production workflow](../../.github/workflows/production.yml) serializes releases from main, backs up before applying pending migrations and verifies the ledger before deployment. Manual dispatch follows the same rules. Run Tests checks expected documentation skips. Build App is separate. The legacy check name `Verify Migrations (Prod -> Dev)` reports disposable PostgreSQL rehearsal or a verified no-change skip. It provides no evidence of production copy access. Workflow conditions cannot establish effective branch rules or who can run privileged code. |
| [Application roles](../../cmd/next-app/src/lib/auth-checks.ts), [emergency controls](../../cmd/next-app/src/app/api/admin/emergency-controls/route.ts) and [support access](../../cmd/next-app/src/lib/support-access/README.md) | The server checks current database roles. Admin authority includes emergency controls. Home membership and consent for limited support access are separate decisions. Source cannot establish who holds these powers or whether MFA covers them. |
| [Dependabot](../../.github/dependabot.yml) | Schedules weekly npm and GitHub Actions updates. This does not establish vulnerability alerts, secret scanning or notification delivery. |
| [Application connections](../dev-database-copy.md#application-connections) and [authentication isolation](../../Authentication.md#authentication-key-isolation) | Describe local Development, marked Dev for Preview, separate Production and distinct signing scopes. Pool checks exclude independent clients, dumps and migrations. Current deployment bindings remain unknown. |
| [Database backups](../database-backups.md#what-runs) and [recovery gates](recovery-rehearsal.md#owner-only-recovery-gates) | Describe private daily and pre-migration backups and an isolated rehearsal. Neither proves current permissions, point-in-time coverage or measured recovery. |
| [Pilot monitoring](pilot-monitoring.md) and [launch verification](launch-verification.md) | Specify independent checks and escalation. Prior drills in the readiness plan cannot confirm current recipients, fallback access or delivery. |

## Match access evidence to the A1 candidate

Use the release owner's private [A1 record](launch-verification.md#a-scope-and-offline-checks)
to match each serving build to its reviewed revision and last compatible rollback.
Confirm the primary and backup can exercise their assigned authority during the
staffed window and reach each other independently of the service under review.

- **P3 · Check actual jobs.** Web CI can pass Run Tests for a documentation-only
  change with lint, suites and Build App skipped. [iOS CI](../../.github/workflows/ios.yml)
  filters paths and skips test jobs on draft pull requests. Record which jobs ran
  and why any were skipped. Obtain build, lint and test evidence covering the
  candidate web app, iOS app and widget before crediting A1.
- **P2 and P5 · Check each entry point.** The main branch condition on web releases
  does not cover independent manual runs. Verify permitted callers, source revisions
  and effective grants for [backups](../../.github/workflows/db-backup.yml),
  [egress reports](../../.github/workflows/egress-check.yml) and
  [contact sync](../../.github/workflows/sync-resend-contacts.yml). Check each
  [cron target](../../.github/workflows/provision-cron.yml) against its own
  environment approvals. Record denial evidence for unauthorized roles and refs.
- **P5 · Verify retirement separately.** Removing the preview label leaves the
  current deployment online. Another labelled pull request can move both shared
  beta hostnames. Confirm both resolve to the approved build when collecting
  evidence. For superseded builds, verify direct deployment URLs and any remaining
  aliases are retired or isolated. Record counts and outcomes only.

## Owner-only verification

Security coordinates the access review. Assign a primary and backup privately for
each row. Apply **P1, P2, P5 and P9 to every row** and record each environment
separately. The last column identifies the authority to check and the outcome to
record alongside the general checks. These are acceptance criteria for review.

| Service | Accountable owner | Scope and required outcome |
| --- | --- | --- |
| Grid Squirrel administrators | Application owner | Review grants and who can change them. Verify ordinary users cannot operate emergency controls and admin status alone grants no home access. Require synthetic evidence that removal blocks privileged actions and restoring the role cannot revive a support grant without fresh consent. |
| GitHub and Actions | Repository maintainer | Only approved roles can change rules, workflows and release environments. Untrusted changes cannot grant themselves production access. |
| Vercel | Hosting owner | Production deployment, rollback and alias changes require release authority. Preview contributors cannot promote themselves. |
| Registrar and DNS | Domain owner | Registration, delegation and production record changes are restricted. Beta changes cannot redirect production. |
| Supabase and private Blob storage | Database owner | Runtime, migration, backup, retention and restore rights match separate duties. Verify P6–P7. |
| Cloudflare R2 | Storage owner | Production and development energy history archive buckets use separate credentials. Preview and development roles cannot write or delete production archives. Confirm PR rehearsal has no production grants. Review any remaining copy access separately. Verify P6. |
| Tesla | Integration owner | Partner administration and production callback changes are restricted. Beta uses its intended registration and cannot authorize production changes. |
| Email and inbound support | Mail owner | Sender administration, webhook changes and mailbox access are limited by duty. Beta delivery stays restricted even with shared quota. |
| Apple Developer and App Store Connect | iOS release owner | Signing, app association, tester management and release rights match duties. Test builds target the intended service. |
| Axiom, external uptime and status | Operations | Log access, routing, muting and publishing are restricted. Responders retain independent access during failure. Verify P8. |

| Check | Owner | Accept only when | Sanitized evidence |
| --- | --- | --- | --- |
| P1 · MFA | Security and service owner | Every privileged human path including direct, federated and emergency access enforces MFA. No unreviewed bypass remains. | Covered / total privileged users, enforcement result and bypass count |
| P2 · Least privilege | Service owner | Human, automation and integration grants match approved duties. Remove stale or unexplained access and independently confirm revocation. Ordinary roles lack administrative rights. | Role classes, reviewed count, excess grants remaining and denial result |
| P3 · Protected branches | Repository maintainer | Effective rules cover main and any release branches. Require reviewed pull requests and applicable passing checks. Verify required checks come from the approved source on the current revision, failed checks block merge, skipped jobs match intended scope, and direct pushes, force pushes, deletion and bypass are restricted to approved exceptions. Separately verify who can create or move [TestFlight release tags](../../.github/workflows/ios-release.yml) (`ios-v*`) and dispatch releases, including permitted source revisions. | Branch or tag class, required check names, blocked outcomes and reviewed exception count |
| P4 · Scanning and alerts | Security and repository maintainer | Verify secret scanning coverage and push protection where supported, dependency alerts for shipped ecosystems, private routing, receipt and triage ownership. Review exclusions and unresolved critical alerts. Require reviewed equivalent coverage for any unsupported control. | Separate coverage, last successful signal, receipt and outstanding critical count per control |
| P5 · Environment separation | Engineering and service owner | Confirm effective project, origin, data target and privilege boundaries for Development, Preview and Production. Verify Dev marker where required and independent target checks outside pools. Confirm production access is denied to ordinary preview code, including during PR verification. Review approvals and scrub boundaries for any separately authorized [data copy](../dev-database-copy.md). Verify obsolete previews are retired or isolated. | Environment class, expected versus observed target class, denial, scrub and retirement outcomes |
| P6 · Backup permissions | Database and storage owners | Confirm private storage, authorized backup reads from source and writes to storage, restricted retention and deletion, and explicit restore approval. Public, preview and ordinary app roles cannot retrieve backups or restore. Verify any bundled excess rights are constrained and reviewed. | Allowed and denied operations by role class, privacy result and latest successful backup age |
| P7 · Restore readiness | Operations and independent reviewer | Verify actual point-in-time coverage against the owner-selected targets for each service. Pass B6 in isolation with synthetic data, blocked egress, reconciled deletions and revocations, all seven controls verified, zero unresolved or replayed commands and verified disposal. Each service meets its data loss or rebuild objective and restore deadline, including review. | Coverage window, agreed and measured data loss and recovery time, unresolved and replay counts, disposal verdict |
| P8 · Independent alerts | Operations and support | Pass C5 with exactly three existing Axiom monitors. Verify five-minute external home, health and sign-in coverage. On a disposable target confirm outage and recovery receipt over email and Discord, backup escalation and a route independent of the failed provider. Verify fallback status access during DNS failure. | Monitor count, coverage by host role, trigger and clear receipt times per channel, backup acknowledgement and fallback result |
| P9 · Recovery access | Service owner and backup responder | Demonstrate approved recovery without the primary device or an unavailable dependency. Verify identity checks, required access, audit trail, MFA continuity and removal of temporary access. | Scenario, elapsed time, backup role, access regained and cleanup verdict |
| P10 · Rotation handoff | Credential owner and release owner | Obtain separate attestation of isolated test rotation, replacement accepted and prior test access rejected, plus disposition of shared access, older checkouts, signing changes and sign-in notice under C1. | Test outcome, disposition status, notice readiness and remaining blockers only |

Use one [measurement record](recovery-rehearsal.md#measurement-record) per
[service](recovery-rehearsal.md#service-recovery-targets), including dependencies.
The generic 60/240-minute limits in the rehearsal notes apply only to accounts
and settings groups. Active Battery Saver state requires at most five minutes
of data loss and restoration within 30 minutes. Daily backup completion alone
cannot establish either result.
Keep credential review and historical cleanup with the credential owner. Do not
collect values, inventories or historical copies here.

## Private decision record

Copy one row per check and service into the private release record. Use existing
approved evidence or separately authorized owner drills only. Never exercise real
Tesla commands. Exclude identities, contacts, settings, raw output, screenshots,
customer data and incident details.

| Check / service / environment / build | UTC / owner / reviewer | Expected / observed summary | Result | Gap / owner / due UTC / retest |
| --- | --- | --- | --- | --- |
| P1 / hosting / production / candidate | Pending | MFA coverage pending | Unverified | Hosting owner to supply evidence |

Missing evidence, uncertain scope or a failed expectation keeps the release on
**HOLD**. Record the gap privately and repeat affected checks after changes.
Security and operations require independent review before recommending PASS to
the release owner. Passing this worksheet alone does not authorize cutover.

# Final candidate acceptance

**HOLD.** The historical upgrade fixture uses #687 `e3acd95e`. The updated stack
includes the merged #683 and #684 changes, customer deactivation at
`20261220185801` and a forward repair for earlier pilot schemas at
`20261221002731`. No frozen candidate,
deployment, signed archive or owner approval is established here. Earlier deployments and
the beta pause drill at `8925129c` in [production readiness](../plans/production-readiness.md)
are historical evidence only.

Use this matrix with [launch verification](launch-verification.md). In a private copy of the
[blank record](pilot-release-record.md), expand each row into one result per scenario, environment,
host and client. Bind every result to the full integrated commit, deployment, schema and configuration
revision, routing phase, app and widget builds and UTC window. Separate source review, executed tests,
observed service behavior and owner sign-off. Record skips, missing fixtures and unavailable targets as
unverified. Reopen affected rows and their dependent decisions on any change.

## P0 · Before freezing a build

Verify these behaviors together on the integrated candidate. A green branch run cannot close these rows.

| Case | Changes since the historical fixture | Required regression on the integrated tree | Deployment or owner evidence still open |
| --- | --- | --- | --- |
| A1/B1 · Schema | #683 changes shared-home privacy at `20261220183000`. #684 changes support revocation at `20261220183004`. Both version numbers already existed in the historical fixture. Test customer deactivation separately at `20261220185801`. | Run the focused probe below and the full migration chain on fresh and previously migrated synthetic schemas. Compare ordered versions and contents, including parallel work. Check reapplication and fallback compatibility. | Database owner must reconcile applied history. If older contents ran, require a generated forward migration and rerun upgrade tests. A matching timestamp alone cannot prove the fix ran. |
| B1/C3 · Consent | #683 cleans up failed activation, preserves a committed start after response loss and hides pending history. #684 checks matching, pending, unexpired, unrevoked consent before notification and ends grants on deactivation. | Combine support-access grants, audit and lifecycle PostgreSQL tests with account-deletion PostgreSQL eligibility cases. Race revocation, membership loss, demotion and deactivation before notification and during activation. Reject mismatched grants, prevent duplicate mail and views, preserve valid end history and require fresh consent after reactivation. | In isolated staging verify grantor-only mail sink and history, household revocation across instances, 24-hour expiry, named read-only access and separate emergency audit. Verify platform roles alone confer no home control. |
| B1/B2 · Membership | #683 clears retired TRMNL handoffs and refuses merges with secondary support grants or installations. | Exercise site-membership and account-deletion PostgreSQL cases. Test handoff table present and absent, blocked merge with each dependency, uninstall and permission loss during grant exchange. Preserve unaffected installations, members and homes. | Verify old clients and pending requests cannot regain access. Check masked identity, owner-only integration management and each caller's Tesla authority with mocks. |
| B1/B2 · Calendar jobs | #683 defers car routing after immediate forecast invalidation. #687 includes shared driving estimates, orphan cleanup and scheduled retention. | Run job-sync-hook, calendar-retention and cron route tests. Race a job edit with owner departure, unsubscribe and trip end. Require no stale repopulation or duplicate energy, including retry after failure and paused sync. | Show sharing notice before connection. Other members see only future departure, vehicle and estimate. Verify physical detail removal at deadline, retained energy, scheduler lag, legacy places and mapping approval. |

### Offline probes

From the candidate root with Node 26 and local PostgreSQL tools on PATH, run in a clean environment.
The shell probe uses a new private Unix socket, no TCP listener, minimal synthetic tables and only
the two baseline SQL files and their forward repair. The upgrade probe requires local Git history containing `e3acd95e`. It skips replay of recorded versions. Both probes check the result before testing reapplication. Any nonzero exit
or missing result is HOLD. If fixes move to forward migrations, extend the probe to apply those
reviewed files in order and test the actual upgrade path before relying on it.

```sh
env -i PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin HOME=/var/empty \
  /bin/sh docs/operations/launch-migrations.sh
env -i PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin HOME=/var/empty \
  /bin/sh docs/operations/launch-migrations.sh --upgrade
env -i PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin HOME=/var/empty \
  node --experimental-vm-modules --test docs/operations/domain-cutover.test.mjs \
  docs/operations/email-rehearsal.test.mjs scripts/recovery-rehearsal.test.mjs \
  scripts/operational-retention.test.mjs
```

Before any upgrade, verify the applied operator and customer deactivation triggers
against the merged migrations. A current admin role cannot establish uninterrupted
consent. If either trigger was absent or incomplete, keep support reads disabled
until all outstanding grants from that period have expired or been revoked and
fresh consent has been obtained. The repair cannot reconstruct past deactivations.
Verify the installed purge starts at 2,136 hours. Hold rollout for a forward
migration if an earlier version was recorded with a different cutoff.

On #687 the probe failed retired handoff cleanup, revocation for already inactive operators and
revocation through reactivation. Inactive inserts, demotion through repromotion and the unaffected
operator passed. Substituting only the two pinned lower SQL files in a disposable fixture passed
all six. The four Node suites passed 60 tests on the baseline. These are local observations only.
No application suite, complete schema upgrade, provider delivery or recovery time is inferred.

### December 21 freeze review through #697

**HOLD.** The tree merged at `08eeccc864e0d28bd2f7f53e998c8e126000bdac` matches
the reviewed snapshot `19a8938f34066efc85107ea3c12cf82e376bf9e8`. This is a
source baseline. No deployment, signed archive or fallback artifact is certified.

- The freeze review compiled fresh Swift 6.4.3 Wasm with all 18 required
  exports. Binaryen 133 was unavailable. Repeat the optimized build and full
  web, iOS and widget checks against the final candidate. The isolated Webpack
  build passed after Turbopack stalled under network isolation.
- Use #696 (`2e2f2e07`) as a compatibility reference only. Keep all 166 migrations,
  including the support audit purge heartbeat. Preserve release guards, reserve
  restoration and verification. A wholesale downgrade would remove archive
  ownership checks, purge monitoring and webhook redaction. Prepare a selective
  revert or forward fix that retains these protections.
- The [D1 probe](pilot-rollback-probe.md#integration-check-after-696) predates
  the final webhook response change. Repeat the round trip on named builds.
  Check the deployed ledger, both purge slots, archive ownership and webhook
  errors before acceptance. Confirm who can authorize rollback.
- Follow the [operations drill handoff](operations-tabletop.md) for independent
  acceptance, delivery and escalation. Client fixtures cannot establish signed-in
  access on either host or cleanup on a second physical device.

### December 21 offline run through #695

**HOLD.** Local `origin/main` was `629ccd33291fe27ec85fb9e94a2407fa835a4cae`.
This supersedes the #694 run for these checks only. No release freeze or compatible fallback
was identified. The results below use synthetic data and mocked services.

| Check | Observed result |
| --- | --- |
| Focused SQL | 9/9 checks each on fresh and original #687 upgrade fixtures, including customer and operator reactivation and retired handoffs. |
| Full SQL | 165 migrations and isolated scrub passed in clean order and with `scripts/test-dev-migrations.sh --production-order`. Separate full replays started with original #687 `e3acd95e` (155 + 10), merged #684 `15665221` (154 + 11) and merged #687 `b7f01d31` (162 + 3). Each passed through scrub. |
| Deployment safeguards | 9/9 production migration checks passed, including rejection of an older inventory after newer SQL. |
| Domain, mail, recovery and operational retention | 71/71 across the four Node suites above. These exercise simulated outcomes only. |
| Web | 1,183/1,183 in 97 selected files, zero skipped. Includes 307 cases in 16 PostgreSQL files, among them 48 account deletion, 85 membership, 28 calendar and 15 emergency rehearsal cases. Also covered email, passkeys, account linking, session revocation, support consent, shared homes, integrations, archive retries and retention. |
| iOS core | 39/39 across AuthGate, OfflineAccess, OneTimeCode, WebAuthnJSON and HistoryAccess on macOS. |

For each historical replay, use the isolated migration harness bootstrap with inert cron and
Vault substitutes. Apply the historical SQL in version order, then append only absent versions
from the candidate in order. Preserve the original #687 contents at `20261220183000` and
`20261220183004`. The focused probe separately checks the forward repair. Successful application
does not establish deployed ledger contents or recover consent lost before the triggers existed.

The web run used a temporary source copy, local dependencies, disabled Vite environment file loading,
a throwing stub behind the retry test's configuration mock, blocked IP egress and three private
socket-only clusters. The older-client calendar case required a local prebuilt Wasm module.
Repeat with freshly built Wasm and the complete lint, build and test suites at freeze.

D1 remains open. The legacy SQL pause and restoration cases and migration inventory rejection
do not establish a safe application downgrade. On an owner-approved isolated target, repeat B4–B5
on candidate, named fallback and candidate again. Verify an uncertain re-invite through sharing
rollback, both hosts, old clients, retained integrations and scheduler compatibility. Keep B1–B3
signed-in and physical-device checks, timed erasure and purge observations, measured recovery,
independent review and owner decisions open. Repeat affected rows on any change.

## P0 · Before authorizing cutover

| Case | Source or existing test lead | Required candidate evidence | Outstanding owner gate |
| --- | --- | --- | --- |
| A1–A2/B1 | Account linking, passkeys, deletion and domain routes | Clean web lint, tests, build, iOS and widget lint, tests and archives. Include old clients, unrelated users, replay, removed credentials and account switches. Record exact suite counts and skipped database cases. | Independent security review and critical retests, C1 access and continuity attestations. |
| B2/B5/C5 | #687 reconnection guards from `20261220200006` through `20261220202550` | Exercise `GS001` for known IDs, hardware and aliases. Race orphan cleanup with publication. Check web and iOS retry notices, healthy siblings, support status denial and restoration after verification. | Verify an uncertain re-invite suspends only the affected member across a sharing rollback. Preserve membership and Battery Saver restoration. |
| B2/B5/C5 | #687 archive erasure manifest, object checks and bounded retries | Run account-deletion, erasure-storage and retry-archive-erasure cases. Exercise shared departure, last member, ambiguous restore, unavailable store, stale worker and exhausted retries. Require 409 with account intact when unsafe. After commit preserve surviving homes and distinguish primary success from pending erasure. | Independently verify drained writers and zero objects, references and tombstones within seven days. Verify blocked-case escalation within one business day and alert recovery within the existing three monitors. |
| B3/C4/D5 | iOS deletion entry, OfflineAccess, HomeCleanup, OfflineWidget and local diagnostics | Test both sign-in modes, seven-day boundary, offline second device, reconnect, failed cleanup, account switch and widget, notification and activity remnants. Preview, cancel and compare shared diagnostic text on both clients. | Physical signed builds and browsers must match disclosed stale access, cleanup and redaction. Verify no automatic transmission before privacy approval. |
| B2/B6/C4 · Parallel work | Audit redaction and purge are implemented. Energy retention is projection-only. Live verification remains open. | On deletion strip customer, home and free text from support audits. Test eligibility at 89 days, the 90-day deadline and documented exceptions. Preserve shared energy, test last-member removal, whole-roster clock resets, notices, export and restoration blocks. | Verify the 08:21 UTC account check and 20:21 UTC purge-only job remove eligible rows within the approved window, incident custodianship, historical orphan review and privacy approval. Keep six-month raw and twelve-month remaining-data expiry disabled. Verify recovery cannot resurrect removed data. |
| A3–A4/B4–B6/C1–C5 | Recovery, mail, emergency and operational rehearsals | Measure isolated restore, deletion reconciliation, zero replay, all seven signed-in pauses, in-flight work and recovery. Exercise independent alerts, shared mail limits and incident drills. | Verify actual recovery coverage, staffed support, provider limits, status and alert delivery. Reconcile all [16 decisions](../privacy/owner-decisions.md), including account inactivity, backup and development copies, regional terms, each recipient and signed App Store answers. Block unresolved essential processing. |

## P1 · Controlled release sequence

1. Release owner requires all P0 evidence, beta C6–C8 on both hosts and clients, an applicable
   existing production C9 observation and D1 round trip before D2. Never create a Tesla command
   for evidence. No sample means HOLD. Recheck consent and retention safeguards on fallback.
2. Obtain separate change authority for D2. Verify migrations, scheduler, legacy routing, supported
   clients and obsolete-client 426. Repeat production C2, C5 and C6–C8 and reconfirm C9 before D3.
   Stop invitations on any regression. Use only the authorized compatible recovery path.
3. Record a separate bounded-pilot decision. Require seven D4 daily reviews, D5 ownership,
   successful recovery and no unresolved critical incident before expansion. Keep exactly three
   Axiom monitors. A pilot decision never implies expansion or App Store approval.

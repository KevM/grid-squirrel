# Grid Squirrel privacy decisions for the pilot

**Internal draft · 2026-12-20 · All 16 owner choices recorded. Implementation, verification and final approvals remain open.** Based on the launch branch and its local diagnostics changes, the [launch review](launch-review.md) and the [readiness checklist](../plans/production-readiness.md). The [privacy page](../../cmd/next-app/src/app/privacy/page.tsx) describes intended behavior. Its wording and effective date still need approval. No live configuration, signed build, provider agreement or store answer was verified here.

Check the selected limits against regional requirements and provider capabilities (14–15). Leave disconnected-home expiry off. These choices do not authorize data removal or establish a public guarantee.

For each approval field, record the selected option or amendment, accountable operator, release owner, privacy reviewer and date. For retention, confirm the purpose, start event, maximum age, removal method and exceptions. Record verification date and sanitized evidence separately. A decision can be approved while implementation is still open. Keep public claims and release checks pending until verified.

[Pilot implementation review](#pilot-implementation-review) tracks the evidence and open work separately from the selected policies.

## Accounts and homes

| Decision | Observed behavior | Options and recommendation | Follow-up | Approval |
| --- | --- | --- | --- | --- |
| 1. Account, email, sign-in methods and Tesla access | The [deletion transaction](../../cmd/next-app/src/lib/account-deletion-repo.ts) removes the user and mobile handoffs. Sign-out leaves server records. Disconnect removes stored Tesla access while Tesla-side revocation is separate. | **Owner selected 12 months of account inactivity, with advance notice before deletion.** Remove sign-in methods on removal, end access on revocation and expire temporary authentication records independently. | Define qualifying activity, including whether automatic reporting counts, when the clock resets, notice timing and recovery options. Verify shared-home and Battery Saver safeguards before enabling deletion. Review temporary record lifetimes and Tesla revocation instructions separately. | Owner choice recorded 2026-12-20 · Implementation and review pending |
| 2. Home settings, saved location, solar layout, jobs, readings, rates, bills and battery history | The [deletion transaction](../../cmd/next-app/src/lib/account-deletion-repo.ts) removes homes left without members. History can survive a member's departure. No single age limit is established by this flow. | **Keep home energy history, rates, bills and Smart Shift results until the home is deleted.** Preserve shared history when a member leaves and the home remains. Remove superseded personal settings when no longer needed. Long-term history supports year-to-year comparisons and bill reconstruction but can reveal household routines. | Engineering to inventory raw, derived and archived records, confirm existing shorter limits and test deletion across all stores. Decision 3 governs inactive, disconnected homes. | Owner choice recorded 2026-12-20 · Implementation and review pending |
| 3. Inactive disconnected homes | The [original proposal](../../TODO.md#tesla-disconnection-and-retention-2026-12-16) concerned readings only. One member disconnecting does not establish inactivity for the home. | **Expire raw Tesla energy readings after six continuous months of both inactivity and disconnection across all members. Expire remaining home data after 12 such months**, including calculated savings, bills, summaries, settings, rates and solar configuration. Both periods start together. Reconnection or qualifying activity resets the clock. Notify members 30 days and seven days before each expiry, offer export and block deletion while Battery Saver restoration is pending. Account inactivity is separate under decision 1. | Verify Tesla re-download coverage and fidelity, preservation of derived history after raw removal, and deletion across all stores. Define qualifying activity. Keep expiry disabled pending verification and review. | Owner choice recorded 2026-12-20 · Implementation and review pending |
| 4. Shared-home visibility and authority | [Deletion review](../../cmd/next-app/src/app/account-delete/page.tsx) shows names and masked addresses when available. Account deletion removes only the departing member from a shared home. Members can see upcoming trips. | **Individual membership only.** Members can remove themselves. Preserve the home and shared history for remaining members. Delete the home automatically when the last member leaves, subject to Battery Saver safeguards. No member can delete a shared home for everyone. | Verify that older clients cannot request deletion for everyone. Test concurrent departures and last-member restoration. Check masking across clients and advance disclosure of trip visibility. | Owner confirmed authority model 2026-12-20 · Implementation and visibility review pending |

### Administrator and shared-home permissions

**Owner decisions · 2026-12-20.** These eight choices supplement privacy decisions 4, 6 and 7. See the [implementation review](#pilot-implementation-review) for source and test coverage. Release verification remains pending.

1. **Support access (B).** Keep administrators limited to platform operations until customer-authorized support access is available. Each grant is read-only, audited, immediately revocable and expires after 24 hours.
2. **Tesla commands (A).** Administrator privileges never authorize Tesla commands. Keep emergency automation stops and previously authorized Battery Saver restoration separate from support access.
3. **Household control (B).** All members can view home energy data. Each person controlling the Powerwall must have their own verified Tesla control authorization for that home, including administrators acting as members.
4. **Member identity (B).** Show other members’ names and masked email addresses, including during account deletion review.
5. **Upcoming trips (C).** Show other members only departure time, vehicle and estimated energy requirements. Keep full appointment details private to the calendar owner. Disclose sharing before connection and apply the trip-end deletion rule in decision 6 below.
6. **Calendar management (A).** Only the connecting member can edit, resync or remove a calendar. Remove their calendars and associated trips when they leave the home.
7. **Integrations (B).** All members can see which integrations are connected. Only the connecting member can manage them. Keep credentials private and revoke affected access immediately when that member leaves.
8. **Support transparency (C).** Maintain an internal audit log, email customers when support access begins and provide customer-visible history showing when access began and ended, the reason and the categories of data viewed. Audit platform emergency controls separately, with household notifications only when directly relevant.

## Deletion and copies outside the account

| Decision | Observed behavior | Options and recommendation | Follow-up | Approval |
| --- | --- | --- | --- | --- |
| 5. Request handling and completion | [iOS](../../cmd/ios-app/PWUsage/Views/Settings/DeleteAccountButton.swift) opens browser review. The [service](../../cmd/next-app/src/lib/account-deletion-service.ts) may need Tesla reconnection or reserve confirmation. A surviving home with another usable member can continue Battery Saver. Archive cleanup follows the transaction. | **Staged deletion.** Remove the account and eligible primary records immediately after confirmation and safety checks. Complete archive cleanup within seven days of primary deletion. Escalate blocked requests within one business day. Confirm primary removal separately from archive erasure and explain any pending work. Backup expiry follows decision 10. | Support to verify ownership for locked-out, access, correction and deletion requests, check browser identity and set staffed deadlines against decision 14. Engineering to rehearse blocked restoration, retries, surviving access and object removal. Never bypass safety checks. | Owner selected staged deletion 2026-12-20 · Implementation and verification pending |
| 6. Calendars and trip estimates | [Account cleanup](../../cmd/next-app/src/lib/account-deletion-repo.ts) removes the creator's subscriptions and trips and flags affected calendars for replanning. The [review](launch-review.md) distinguishes completed-trip energy from upcoming details. [Map review](../../TODO.md) remains open. | **Remove personal trip details at trip end or immediately on unsubscribe, whichever comes first.** Remove the subscription on unsubscribe. Discard titles, times, destinations and trip identifiers. Retain only the resulting energy estimate without appointment or destination details. Avoid permanent route coordinate storage. Disclose upcoming trip visibility to shared-home members before sharing. | Engineering to check cache expiry, removal on unsubscribe and shared forecasts. Reviewer to confirm calendar host processing and Apple Maps storage and display terms before setting any cache limit. | Owner selected trip-end removal 2026-12-20 · Implementation and verification pending |
| 7. AI, bill and TRMNL access | The [privacy draft](../../cmd/next-app/src/app/privacy/page.tsx) describes scoped reads and verified TRMNL uninstall. [Deletion](../../cmd/next-app/src/lib/account-deletion-repo.ts) removes the user's installations. Recipients may retain prior copies. | **Keep integrations authorized without scheduled renewal or inactivity expiry.** Limit access to approved homes and data. End affected access immediately on revocation, loss of permission or account deletion. Remove TRMNL installation records on verified uninstall or account deletion. Explain that recipients may retain previous copies. | Verify centralized connected-app management, surviving members, missed uninstall, old grants and recipient access after removal. Document separate recipient deletion routes. | Owner selected ongoing authorization 2026-12-20 · Implementation and verification pending |
| 8. App, widget and device copies | [Foreground checks](../../cmd/ios-app/PWUsage/App/PWUsageAppModel+Gate.swift) can wait for connectivity. [Local cleanup](../../cmd/ios-app/PWUsage/App/PWUsageAppModel+Session.swift) can fail. Older iCloud layouts and Keychain items may persist. | **Allow offline viewing for up to seven days after the last successful account access check.** Label stale readings with their last update. At expiry, hide cached home data and clear it on next execution. Require successful verification before showing home data again. Clear on sign-out, account switch or confirmed invalidation. Apply the same rules to widgets and Live Activities. Never issue Powerwall commands offline. Dormant devices cannot be remotely wiped on a guaranteed schedule. | iOS owner to test both sign-in modes, cancellation, failed cleanup, second device, reinstall, widget, push registration, notifications and Live Activities. Document user-controlled legacy cleanup. | Owner selected seven days 2026-12-20 · Implementation and verification pending |
| 9. Contacts and message history | [Daily Resend sync](../operations/email.md) preserves existing unsubscribes and removes departed contacts, including unsubscribed ones. A schedule cannot establish successful removal or message expiry. | **Keep delivery records for up to 30 days from send** for troubleshooting and operational support only. Remove deleted users from contacts at the next successful daily sync. Escalate if removal remains incomplete after 24 hours. Preserve minimal unsubscribe preferences subject to privacy review. | Operations to check failed sync, provider copies, re-registration and announcement consent. Reviewer to decide whether a minimal suppression record must survive, for what period and who may access it. | Owner selected 30 days 2026-12-20 · Provider capabilities and suppression policy pending review |

## Recovery, operations and support

| Decision | Observed behavior | Options and recommendation | Follow-up | Approval |
| --- | --- | --- | --- | --- |
| 10. Backups and restore exceptions | [Backup guide](../database-backups.md) retains 14 daily copies, one per preceding week for eight weeks and ten pre-migration copies. Counts impose no age ceiling. Legacy groups need manual review. | **Keep existing count limits and cap recovery copies at 90 days from creation**, including legacy and pre-migration backups. Restrict access to authorized recovery operators. Reconcile deletions and revoked access and prevent replay of historical Powerwall commands before restarting service. | Operations to inventory database, point-in-time recovery, separate archive versions and legacy copies. Confirm recovery coverage before pruning. Rehearse isolated restore with deletion and revocation reconciliation and pending command review before jobs restart. | Owner selected 90 days 2026-12-20 · Recovery verification and implementation pending |
| 11. Development copies | [Copy guide](../dev-database-copy.md) describes retained emails, energy history and separate development archive objects. A database refresh alone cannot prove old objects disappeared. | **Hybrid D+B.** Maintain a persistent development dataset with sanitized historical refreshes and synthetic customer identities. Keep the beta account and its independent Dev Tesla authorization separate from copied records so refreshes preserve live readings while authorization remains valid. Never import production credentials into the development runtime. Use fresh, isolated, approved production-derived copies for migration checks and remove those temporary copies within seven days of creation. | Treat household readings as protected until anonymization is verified. Test migration fidelity, Dev connection continuity and isolation. Prevent commands or customer contact from copied data. Propagate deletions and verify cleanup of temporary dumps, rows and archive objects. Inventory existing copies separately. | Owner selected hybrid D+B 2026-12-20 · Implementation and verification pending |
| 12. Hosting, operational and support records | [Web guidance](../../cmd/next-app/AGENTS.md) and the [privacy draft](../../cmd/next-app/src/app/privacy/page.tsx) identify Axiom events, hosting metadata and support content. Actual fields and limits remain unverified. | **Cap Vercel logs at one day and Axiom events at 30 days from ingestion. Retain support cases for up to 90 days after closure.** The log limits reflect the owner-reported free tiers. A plan change does not automatically extend retention. | Operations to check exports, access and deletion per provider. Support to review stale open cases monthly. For exceptional preservation require documented purpose, minimum fields, named custodian, restricted access, review date and explicit expiry. Verify purge at expiry. | Owner selected adjusted B 2026-12-20 · Provider verification and implementation pending |
| 13. Optional diagnostics | [Web](../../cmd/next-app/src/components/support-diagnostics.tsx) previews browser family and connection status. [iOS](../../cmd/ios-app/PWUsage/Models/SupportDiagnostics.swift) previews app and OS versions. Users can copy or share the preview. Neither app automatically sends a report. | **Keep diagnostics local for launch.** Users explicitly preview the report and decide whether to copy or share it. No direct submission to Grid Squirrel or automatic reporting. | Verify preview, cancellation, redaction and user-controlled sharing on web and iOS. Review any future direct submission separately, including recipients, per-report consent and retention. | Owner selected local previews 2026-12-20 · Implemented in PR #670 · Browser and device verification pending |

## Scope and disclosures

### 14. Launch regions and terms

**Owner decision · 2026-12-20.** Launch web and iOS in the United States, Canada and Australia. English is the initial language. German is the first planned translation and Spanish the second. Translation plans do not add launch countries.

**Follow-up.** The release owner and privacy reviewer should check each country's applicable regional requirements, including language needs, and align web registration and storefront availability. Review terms, license, privacy wording and effective dates. Record request deadlines, transfer conditions and incident notification triggers, recipients, deadlines and backup responder for each market. Resolve conflicts with proposed retention periods before approval.

**Approval** Country selection confirmed · Regional review pending ___ · Terms and notice versions pending ___

### 15. Vendors and other recipients

**Observed.** The [launch review](launch-review.md) and [privacy draft](../../cmd/next-app/src/app/privacy/page.tsx) identify these flows. Neither establishes an exhaustive inventory or contractual limits.

| Purpose | Recipients and data to verify |
| --- | --- |
| Account and energy service | Tesla for authorization and home data, Vercel for requests and hosting, Supabase for database records, Cloudflare R2 for history. Identify backup storage and workflow access separately. |
| Operations and communication | Axiom for events, Resend for contacts and messages, Apple push delivery for registrations and activity updates, support and mailbox providers for correspondence. |
| Location and planning | Open-Meteo for searches and weather, calendar hosts for feed requests, Apple Maps for home and event locations and routing. |
| User-authorized sharing | TRMNL for displays, AI clients for selected home data and bill integrations for scoped estimates. Distinguish independent recipients from contracted processors. |

**Owner decision · 2026-12-20.** Review and approve each provider and data flow individually for the United States, Canada and Australia. Require appropriate privacy safeguards before approval. Defer optional integrations that have not cleared review. Unresolved essential processing blocks launch. This decision approves the review approach only.

**Follow-up.** Operations and reviewer to record each recipient's role, fields, purpose, processing regions, onward transfers, terms, access, retention, deletion mechanism and incident notice commitments. Confirm optional flows can actually be excluded and reconcile exceptions with decisions 6–13.

**Approval** Review approach confirmed · Individual provider and data flow approvals pending ___ · Exceptions ___

### 16. App Store privacy answers

**Observed.** The [app manifest](../../cmd/ios-app/PWUsage/PrivacyInfo.xcprivacy) lists linked email, user ID and other data for app functionality. The [widget manifest](../../cmd/ios-app/PWUsageWidgets/PrivacyInfo.xcprivacy) lists no collected data. Both declare tracking disabled. Signed artifacts and App Store Connect answers remain unchecked.

**Owner decision · 2026-12-20.** Complete a comprehensive privacy audit of the full feature set before App Store submission. Reconcile observed behavior in the signed app, widget and embedded dependencies with privacy manifests, App Store Connect answers and the public privacy policy. Include calendar, routing, energy history, AI integrations and diagnostics. Hold submission until discrepancies are resolved and corrections verified.

**Follow-up.** The iOS and release owners should run the [disposable-account checks](launch-review.md#owner-verification-with-disposable-accounts). For each row record web-only, device-only, server and third-party paths separately, then collection, purpose, linkage, tracking, optionality, build evidence and proposed answer.

| Candidate | Evidence needed before selecting a category |
| --- | --- |
| Contact and identifiers | Match email and user ID to sign-in flows. Check site, installation and push identifiers for device linkage. |
| Location | Compare saved coordinates, weather precision and home and event routing inputs, including persistence. |
| User content and other data | Classify calendar titles, trip times, jobs, home settings, energy, rates and bills individually. Check member visibility. |
| Usage, diagnostics and support | Inspect request metadata, error events and support submissions separately from user-shared diagnostics. |
| Widget and Live Activities | Separate local reads from independent requests, registration, push delivery and cleanup. |

Compare the signed app, extensions and embedded dependencies with actual answers and approved copy. Record discrepancies and retest before submission.

**Approval** Audit required · Submission sign-off pending ___ · Build ___ · Answer revision ___ · Unresolved differences ___

## Pilot implementation review

2026-12-20 · PR #683 at `b063c9c0` plus the local deletion changes. This review separates automated evidence from source inspection. All release gates remain open.

[Deletion database tests](../../cmd/next-app/src/lib/account-deletion-postgres.test.ts) use a disposable local PostgreSQL cluster. The household case applies the OAuth, support and shared-home migrations to a reduced schema. Other cases exercise both tariff/archive creation orders, shared and sole accounts, concurrent departures and reserve safeguards. [Service tests](../../cmd/next-app/src/lib/account-deletion-service.test.ts) mock external effects. [Retention projections](../../cmd/next-app/src/lib/retention/README.md) and [operational tests](../../scripts/operational-retention.test.mjs) use synthetic input only.

| Privacy decision | Evidence | Still needed |
| --- | --- | --- |
| 1 · Accounts | Confirmed requests remove the user and handoffs. Twelve-month inactivity is a dry run. | Define activity, resets, notices and recovery. Verify all sign-in records and independent Tesla revocation. |
| 2 · Home records | Shared tariff and energy rows survive. Last-member removal clears fixture history, jobs and calendars. | Inventory every derived store, cache, shorter limit and archive version. |
| 3 · Disconnected homes | Both clocks require continuous whole-roster evidence. Pending or unknown restoration blocks projections. No expiry worker. | Approve activity and notice rules, demonstrate export and recovery fidelity, and prove raw removal preserves derived history. Keep both stages disabled. |
| 4 · Authority | Tests reject nonempty legacy selections and preserve other members. Database races exercise last-member safeguards. | Check deployed clients and non-account departure paths separately. |
| 5 · Completion | Tests distinguish primary removal from pending archive work and block unsafe removal. A sweep cannot prove erasure. | Durable manifest, independent object checks within seven days, staffed one-business-day escalation and retry evidence. |
| 6 · Trips | Tests remove owned subscriptions, trips and attributed ignored places even on former homes. Unknown owners remain on surviving homes. Ended trips can persist until reconciliation. | Resolve unattributed legacy places, physical trip-end cleanup, legacy identifiers and mapping terms. Verify estimate preservation. |
| 7 · Integrations | PostgreSQL confirms removal of departing OAuth access and installations while preserving other members’ access. | Check in-flight requests, recipient copies and permission loss without account deletion. Review existing grant lifetimes against the renewal decision. |
| 8 · Devices | [Offline access](../../cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/Accounts/OfflineAccess.swift) limits authorized sites to seven days. | Device checks for expiry, stale labels, offline commands, invalidation, widgets, activities and failed cleanup. |
| 9 · Mail | Daily sync exists. The operational rehearsal projects contact escalation and delivery age. | Confirm provider removal, 24-hour follow-up and 30-day expiry. Decide suppression exceptions. |
| 10 · Recovery | Backup selection uses counts. The 90-day ceiling is a rehearsal. | Verify legacy copies, recovery coverage and isolated restore reconciliation before any purge. |
| 11 · Development | The [scrub](../../cmd/next-app/scripts/sanitize-dev-copy.sql) removes support grants, views, audits and subscriptions. | Verify display names and ignored places are sanitized, beta isolation, archive cleanup and seven-day temporary-copy removal. |
| 12 · Operations | One-day hosting, 30-day events and 90-day closed cases are targets. | Verify provider settings, exports and exceptions. Decide separately how long to keep support audits and view categories after deletion. |
| 13 · Diagnostics | Source provides local previews and user-controlled sharing. | Browser and device cancellation, redaction and transmission checks. |
| 14 · Regions | US, Canada and Australia selected. | Regional terms, notices, deadlines and distribution checks. |
| 15 · Recipients | Review approach selected. | Approve each flow and transfer. Keep unapproved optional flows out and block launch on unresolved essential flows. |
| 16 · Store | [Source audit](ios-disclosure-audit.md) exists. | Reconcile signed artifacts, dependencies, traffic, answers and final policy before submission. |

### Household decisions in #683

| Choice | Evidence and remaining checks |
| --- | --- |
| 1 · Support | [Grant tests](../../cmd/next-app/src/lib/support-access/grants.test.ts) exercise named, read-only history status access. The migration fixes expiry at 24 hours. Verify deployment and revocation across instances. |
| 2 · Commands | Source separates platform controls from member commands. Verify emergency stops and authorized restoration independently of support. |
| 3 · Members | Member reads and caller-specific Tesla checks are separate. Verify control denial and revoked mappings on each command path. |
| 4 · Identity | Deletion tests verify masked labels. [Household summaries](../../cmd/next-app/src/lib/shared-home.ts) use the same formatter. Check older clients. |
| 5 · Trips | Summary selects only future departure, vehicle and estimated energy. Verify disclosure before connecting and every client rendering. |
| 6 · Calendars | Owner-scoped management and membership cascades exist. Explicit account cleanup covers attributed records outside current memberships. Check legacy ownership and concurrent sync. |
| 7 · Integrations | Household summaries expose connection labels. Membership triggers remove affected grant links and pending authorizations. Verify owner-only management and revocation during concurrent authorization. |
| 8 · Transparency | [Audit tests](../../cmd/next-app/src/lib/support-access/audit.test.ts) mock notification and history. PostgreSQL closes departing access while retaining identifiers and reason. Confirm receipt, customer history and separately audited emergency notices. |

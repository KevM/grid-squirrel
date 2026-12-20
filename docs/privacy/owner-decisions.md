# Grid Squirrel privacy decisions for the pilot

**Internal draft · 2026-12-20 · All decisions pending.** Based on the launch branch and its local diagnostics changes, the [launch review](launch-review.md) and the [readiness checklist](../plans/production-readiness.md). The [privacy page](../../cmd/next-app/src/app/privacy/page.tsx) describes intended behavior. Its wording and effective date still need approval. No live configuration, signed build, provider agreement or store answer was verified here.

Start with launch regions and recipients (14–15). Use those findings to review the proposed limits below. Leave disconnected-home expiry off. No proposed period is a current guarantee or authorization to purge data.

For each approval field, record the selected option or amendment, accountable operator, release owner, privacy reviewer and date. For retention, confirm the purpose, start event, maximum age, removal method and exceptions. Record verification date and sanitized evidence separately. A decision can be approved while implementation is still open. Keep public claims and release checks pending until verified.

## Accounts and homes

| Decision | Observed behavior | Options and recommendation | Follow-up | Approval |
| --- | --- | --- | --- | --- |
| 1. Account, email, sign-in methods and Tesla access | The [deletion transaction](../../cmd/next-app/src/lib/account-deletion-repo.ts) removes the user and mobile handoffs. Sign-out leaves server records. Disconnect removes stored Tesla access while Tesla-side revocation is separate. | Choose inactivity expiry or account lifetime. **Keep identity records until account deletion**, remove sign-in methods on removal and end access on revocation. Avoids locking out seasonal users but leaves dormant records. | Engineering to verify each session, challenge, passkey and linked account lifecycle, including maximum lifetimes for temporary records. Support to check Tesla revocation instructions. | Pending ___ |
| 2. Home settings, saved location, solar layout, jobs, readings, rates, bills and battery history | The [deletion transaction](../../cmd/next-app/src/lib/account-deletion-repo.ts) removes homes left without members. History can survive a member's departure. No single age limit is established by this flow. | Choose a rolling window or home lifetime. **Keep historical inputs and results until home deletion** for year-to-year comparisons and bill reconstruction. Remove superseded personal settings when no longer needed. Longer histories reveal household routines. | Engineering to inventory raw, derived and archived records, confirm existing shorter limits and test deletion across all stores. Review the disconnected case separately. | Pending ___ |
| 3. Inactive disconnected homes | [Six months](../../TODO.md#tesla-disconnection-and-retention-2026-12-16) is a proposal for readings only. One member disconnecting does not establish inactivity for the home. | Retain under decision 2 or expire readings after six months of both inactivity and disconnection. **Keep expiry disabled** to avoid irreversible loss during outages or long absences. Storage and exposure continue. | Product to define qualifying activity, last usable connection across members, clock reset, advance notice, export and recovery. Review derived history and archive effects before any separate implementation decision. | Pending ___ |
| 4. Shared-home visibility and authority | [Deletion review](../../cmd/next-app/src/components/account/AccountDeleteForm.tsx) shows other members, including available emails, and defaults to leaving. A member can select deletion for everyone. Members can see upcoming trips. | Keep current choices or limit disclosure and require agreement. **Default to leaving, mask emails, disclose trip visibility before sharing and require advance notice and agreement from all members for whole-home removal.** Protects others but can stall disputes. | Product and support to define notice period, unavailable-member resolution and ownership evidence. Test both choices and changed membership without delaying personal account removal. | Pending ___ |

## Deletion and copies outside the account

| Decision | Observed behavior | Options and recommendation | Follow-up | Approval |
| --- | --- | --- | --- | --- |
| 5. Request handling and completion | [iOS](../../cmd/ios-app/PWUsage/Views/Settings/DeleteAccountButton.swift) opens browser review. The [service](../../cmd/next-app/src/lib/account-deletion-service.ts) may need Tesla reconnection or reserve confirmation. A surviving home with another usable member can continue Battery Saver. Archive cleanup follows the transaction. | Choose a single deadline or staged confirmation. **Confirm primary removal separately from archive erasure**, aim for archive cleanup within seven days of commit and escalate blocked requests within one staffed day. More case tracking, less risk of false confirmation or unsafe reserve changes. | Support to verify ownership for locked-out, access, correction and deletion requests, check browser identity and set staffed deadlines against decision 14. Engineering to rehearse blocked restoration, retries, surviving access and object removal. Never bypass safety checks. | Pending ___ |
| 6. Calendars and trip estimates | [Account cleanup](../../cmd/next-app/src/lib/account-deletion-repo.ts) removes the creator's subscriptions and trips and flags affected calendars for replanning. The [review](launch-review.md) distinguishes completed-trip energy from upcoming details. [Map review](../../TODO.md) remains open. | Keep trip history or **remove titles, times and derived identifiers at trip end or earlier subscription removal**. Keep only the resulting charge estimate until replaced or home deletion. Limit route data to the request where feasible. Reduces traceability and may increase routing calls. | Engineering to check cache expiry, removal on unsubscribe and shared forecasts. Reviewer to confirm calendar host processing and Apple Maps storage and display terms before setting any cache limit. | Pending ___ |
| 7. AI, bill and TRMNL access | The [privacy draft](../../cmd/next-app/src/app/privacy/page.tsx) describes scoped reads and verified TRMNL uninstall. [Deletion](../../cmd/next-app/src/lib/account-deletion-repo.ts) removes the user's installations. Recipients may retain prior copies. | Choose periodic renewal or **retain grants only while authorized**, ending access on revocation, loss of scope or account deletion. Remove installation data on verified uninstall or account deletion. Less friction, greater risk of stale grants. | Engineering to test surviving members, missed uninstall, old grants and recipient access after removal. Support to document separate recipient deletion routes. | Pending ___ |
| 8. App, widget and device copies | [Foreground checks](../../cmd/ios-app/PWUsage/App/PWUsageAppModel+Gate.swift) can wait for connectivity. [Local cleanup](../../cmd/ios-app/PWUsage/App/PWUsageAppModel+Session.swift) can fail. Older iCloud layouts and Keychain items may persist. | Require online access or **allow offline viewing for up to seven days after verification**, then hide and clear cached home data on next execution. Clear on sign-out, account switch or confirmed invalidation. Limits offline use. No remote wipe deadline for dormant devices. | iOS owner to test both sign-in modes, cancellation, failed cleanup, second device, reinstall, widget, push registration, notifications and Live Activities. Document user-controlled legacy cleanup. | Pending ___ |
| 9. Contacts and message history | [Daily Resend sync](../operations/email.md) preserves existing unsubscribes and removes departed contacts, including unsubscribed ones. A schedule cannot establish successful removal or message expiry. | Keep delivery history indefinitely or **remove departed contacts by the next successful sync**, escalate after 24 hours and cap delivery records at 30 days from send for troubleshooting. Shorter investigations and possible loss of preference history. | Operations to check failed sync, provider copies, re-registration and announcement consent. Reviewer to decide whether a minimal suppression record must survive, for what period and who may access it. | Pending ___ |

## Recovery, operations and support

| Decision | Observed behavior | Options and recommendation | Follow-up | Approval |
| --- | --- | --- | --- | --- |
| 10. Backups and restore exceptions | [Backup guide](../database-backups.md) retains 14 daily copies, one per preceding week for eight weeks and ten pre-migration copies. Counts impose no age ceiling. Legacy groups need manual review. | Keep count limits alone or **add a 90-day ceiling from creation** for recovery copies, including legacy and migration sets. Restrict to recovery operators. Older rollback points disappear. | Operations to inventory database, point-in-time recovery, separate archive versions and legacy copies. Confirm recovery coverage before pruning. Rehearse isolated restore with deletion and revocation reconciliation and pending command review before jobs restart. | Pending ___ |
| 11. Development copies | [Copy guide](../dev-database-copy.md) describes retained emails, energy history and separate development archive objects. A database refresh alone cannot prove old objects disappeared. | Keep refreshed copies or **prefer synthetic data and limit approved real copies to seven days from creation** for migration checks. Less historical fidelity and more setup work. | Engineering to justify access, scrub identifiers, verify removal of dumps, database rows and orphaned objects, and propagate earlier deletions. Inventory existing copies separately. | Pending ___ |
| 12. Hosting, operational and support records | [Web guidance](../../cmd/next-app/AGENTS.md) and the [privacy draft](../../cmd/next-app/src/app/privacy/page.tsx) identify Axiom events, hosting metadata and support content. Actual fields and limits remain unverified. | Choose one period or **cap Vercel logs at 14 days and Axiom events at 30 days from ingestion, support cases at 90 days after closure**. Shorter troubleshooting history reduces exposure. | Operations to check exports, access and deletion per provider. Support to review stale open cases monthly. For exceptional preservation require documented purpose, minimum fields, named custodian, restricted access, review date and explicit expiry. Verify purge at expiry. | Pending ___ |
| 13. Optional diagnostics | [Web](../../cmd/next-app/src/components/support-diagnostics.tsx) previews browser family and connection status. [iOS](../../cmd/ios-app/PWUsage/Models/SupportDiagnostics.swift) previews app and OS versions. Users can copy or share the preview. Neither app automatically sends a report. | Keep previews local or add direct submission. **Defer direct submission for the pilot.** Users must choose how to share a report. | Before adding direct submission, require per-report consent, sanitized preview and tests excluding credentials, calendar links, locations, household details and identifiers. Decide recipients and deletion on case closure or 14 days after receipt, whichever comes first. | Pending ___ |

## Scope and disclosures

### 14. Launch regions and terms

**Observed.** [Readiness](../plans/production-readiness.md) leaves regional approval open. Utility eligibility and storefront availability do not establish approved territories.

**Options and recommendation.** Open multiple territories or start with a named, reviewed pilot area. Recommend the latter to limit support and compliance work at the cost of reach. No territory is selected.

**Follow-up.** Release owner and reviewer to list countries and applicable subdivisions, align web registration and storefronts, approve terms, license, privacy wording and effective date. For each area record request deadlines, transfer conditions and incident notification triggers, recipients, deadlines and backup responder. Resolve conflicts with proposed periods before approval.

**Approval** Pending ___ · Territories ___ · Terms and notice versions ___

### 15. Vendors and other recipients

**Observed.** The [launch review](launch-review.md) and [privacy draft](../../cmd/next-app/src/app/privacy/page.tsx) identify these flows. Neither establishes an exhaustive inventory or contractual limits.

| Purpose | Recipients and data to verify |
| --- | --- |
| Account and energy service | Tesla for authorization and home data, Vercel for requests and hosting, Supabase for database records, Cloudflare R2 for history. Identify backup storage and workflow access separately. |
| Operations and communication | Axiom for events, Resend for contacts and messages, Apple push delivery for registrations and activity updates, support and mailbox providers for correspondence. |
| Location and planning | Open-Meteo for searches and weather, calendar hosts for feed requests, Apple Maps for home and event locations and routing. |
| User-authorized sharing | TRMNL for displays, AI clients for selected home data and bill integrations for scoped estimates. Distinguish independent recipients from contracted processors. |

**Options and recommendation.** Review all flows together or approve each necessary flow and defer unresolved optional features. Recommend per-flow approval. It narrows exposure but may reduce pilot functionality. Unresolved essential processing blocks approval.

**Follow-up.** Operations and reviewer to record each recipient's role, fields, purpose, processing regions, onward transfers, terms, access, retention, deletion mechanism and incident notice commitments. Confirm optional flows can actually be excluded and reconcile exceptions with decisions 6–13.

**Approval** Pending ___ · Approved recipient list and exceptions ___

### 16. App Store privacy answers

**Observed.** The [app manifest](../../cmd/ios-app/PWUsage/PrivacyInfo.xcprivacy) lists linked email, user ID and other data for app functionality. The [widget manifest](../../cmd/ios-app/PWUsageWidgets/PrivacyInfo.xcprivacy) lists no collected data. Both declare tracking disabled. Signed artifacts and App Store Connect answers remain unchecked.

**Options and recommendation.** Retain current declarations if evidence matches or revise affected answers and manifests after review. Recommend holding submission until every difference is explained. This may delay release.

**Follow-up.** The iOS and release owners should run the [disposable-account checks](launch-review.md#owner-verification-with-disposable-accounts). For each row record web-only, device-only, server and third-party paths separately, then collection, purpose, linkage, tracking, optionality, build evidence and proposed answer.

| Candidate | Evidence needed before selecting a category |
| --- | --- |
| Contact and identifiers | Match email and user ID to sign-in flows. Check site, installation and push identifiers for device linkage. |
| Location | Compare saved coordinates, weather precision and home and event routing inputs, including persistence. |
| User content and other data | Classify calendar titles, trip times, jobs, home settings, energy, rates and bills individually. Check member visibility. |
| Usage, diagnostics and support | Inspect request metadata, error events and support submissions separately from user-shared diagnostics. |
| Widget and Live Activities | Separate local reads from independent requests, registration, push delivery and cleanup. |

Compare the signed app, extensions and embedded dependencies with actual answers and approved copy. Record discrepancies and retest before submission.

**Approval** Pending ___ · Build ___ · Answer revision ___ · Unresolved differences ___

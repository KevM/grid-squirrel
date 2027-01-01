# Privacy and App Store launch review

Original draft based on 5bb05f4f. See the [updated decision review](owner-decisions.md#pilot-implementation-review) for the 2026-12-21 source comparison and outstanding evidence. The [readiness checks](../plans/production-readiness.md#3-privacy-and-support--support-and-release-owner) remain open. The [privacy page](../../cmd/next-app/src/app/privacy/page.tsx) is proposed copy. Confirm its date before publication. No production configuration, provider inventory or App Store submission was inspected.

## Retention decisions

The release owner and privacy reviewer should record the approved purpose, retention trigger, maximum duration, exceptions, removal method, responsible operator and verification date for each row. Counts and schedules below describe documented behavior. They do not establish a deadline for deletion.

| Records | Evidence and current behavior | Open decision or owner check |
| --- | --- | --- |
| Account, sign-in methods and Tesla access | [Account removal](../../cmd/next-app/src/features/account-deletion/server/account-deletion-repo.ts) deletes the user. Signing out, disconnecting Tesla and revoking Tesla access have different effects. | Confirm inactive account handling, sign-in record cleanup, independent Tesla revocation and ownership checks for support requests. |
| Energy, solar setup, location, jobs, rates and battery history | [Account deletion](../../cmd/next-app/src/app/account-delete/page.tsx) ends the departing member’s access. Review shows masked member addresses. A home loses its history when its last member leaves. | Verify all client versions and concurrent departures. Keep disconnected-home expiry disabled. Decision 3 projects six months for raw readings and twelve for remaining data. |
| Battery Saver and archive cleanup | [Deletion service](../../cmd/next-app/src/features/account-deletion/server/account-deletion-service.ts#L59) may require reserve restoration and confirmation. A surviving home with another usable member can retain an active session. Archive cleanup can finish after account deletion. | Assign escalation and retry checks for blocked deletion and failed archive cleanup. Confirm completion before promising a timeline. |
| Calendar subscriptions and trip forecasts | [Calendar cleanup](../../cmd/next-app/src/features/account-deletion/server/account-deletion-repo.ts) removes the departing user’s subscriptions and related trips and marks affected remaining calendars for reprocessing. Other members see departure time, vehicle and estimated energy. Completed trips can affect estimated charge. | Verify trip-end removal of identifiers and preservation of the energy estimate. Review calendar host access, Apple Maps processing and location handling, including temporary route data. |
| Third-party connections and email | [TRMNL cleanup](../../cmd/next-app/src/features/account-deletion/server/account-deletion-repo.ts) covers installations created by the user. [Resend contact sync](../operations/email.md#L34) runs daily. Other apps may keep previously received copies. | Verify surviving and revoked AI, bill and display access separately. Check contact sync failures, message history and unsubscribe records. |
| Device data | [Foreground verification](../../cmd/ios-app/PWUsage/App/PWUsageAppModel+Gate.swift#L132) can wait for connectivity. [Session cleanup](../../cmd/ios-app/PWUsage/App/PWUsageAppModel+Session.swift#L80) can report a local cleanup failure. | Verify offline visibility, retries, app and widget storage, notifications, Live Activities, reinstall and legacy iCloud layouts on separate devices. |
| Backups and development copies | [Backup guide](../database-backups.md#L11) describes 14 daily copies, a weekly representative for eight earlier weeks and ten pre-migration copies. The age sweep includes legacy ZIPs once recovery coverage is verified and enforcement enabled. The [development copy guide](../dev-database-copy.md) separates synthetic PR checks from historical imports. The scrub replaces email addresses. Historical readings remain protected. The policy still allows copies containing emails. | Inventory actual copies, including separately stored archives. Verify access and the selected 90-day backup and seven-day temporary-copy limits from creation. Verify deletions and revoked access are reconciled before restored jobs resume. |
| Support and operational records | [Operational events](../../cmd/next-app/AGENTS.md#L81) go to Axiom. Hosting logs and support submissions may include identifiers and error details. | Confirm fields, access, deletion exceptions and retention separately for Vercel, Axiom and support. Verify voluntary previews, redaction and cancellation separately from operational logging. |

Before approval, confirm processing purposes, regions, transfer terms, deletion handling and notification obligations for launch regions. Include Tesla, Vercel, Supabase, Cloudflare R2, Axiom, Resend, Apple Maps and push delivery, Open-Meteo, calendar hosts, TRMNL, authorized apps and support providers. Review terms separately. No duration or legal conclusion is approved here.

## App Store disclosure reconciliation

The [app manifest](../../cmd/ios-app/PWUsage/PrivacyInfo.xcprivacy#L5) declares Email Address, User ID, Coarse Location, Other User Content and Other Data Types linked to the user for app functionality, with tracking disabled. The [widget manifest](../../cmd/ios-app/PWUsageWidgets/PrivacyInfo.xcprivacy#L5) declares no collected data and tracking disabled. The release owner must compare both with the signed release and actual App Store Connect answers.

| Candidate disclosure | Check before selecting categories |
| --- | --- |
| Contact information and identifiers | Match sign-in and Tesla account data to email and user ID. Review site, installation and push identifiers separately for device linkage. |
| Location | Distinguish rounded saved home coordinates and weather requests from event locations sent for routing. Check actual precision, recipients and persistence for each path. |
| User content and other data | Map calendar titles, trip times, custom jobs, home details, energy readings, rate plans and bill estimates individually. Confirm what members can read and what leaves the device. |
| Diagnostics, usage and support | Verify request metadata, errors, account linkage and support content. Distinguish existing operational events from information users email to support. |
| Widget and Live Activities | The [widget refresh](ios-app-store-answers.md#widget-request-evidence) makes independent requests. Verify signed behavior and retention of linked events. Check server registration, push delivery and end-of-session cleanup. |

For each flow record collection, purpose, linkage, tracking, optionality and supporting evidence. Separate web-only activity, device-only computation, server storage and third-party processing. Resolve differences before submitting answers or changing manifests.

### Owner verification with disposable accounts

1. Open deletion from Settings and each sign-in gate. Test demo exclusion, different browser account, expired browser session and cancellation.
2. Check sole and shared homes, including concurrent departures and rejection of legacy requests to delete a shared home. Verify removal of the departing member’s calendar and displays, surviving forecasts, connected app access and eventual archive cleanup.
3. Simulate active Battery Saver with and without another usable member. Cover reconnection, delayed confirmation and retry without real hardware commands.
4. Return offline, force-quit, reconnect and switch accounts. Inspect a second device, widget, notifications and Live Activities. Check both sign-in modes and local cleanup failure recovery.
5. Record build, scenario, outcome, reviewer and date without personal data. Obtain owner and privacy review before publication.

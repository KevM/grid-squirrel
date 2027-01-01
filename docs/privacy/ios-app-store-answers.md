# Proposed App Store privacy answers for Grid Squirrel

Internal draft · 2026-12-20 · Original baseline `b34d4a94` · Calendar review updated 2026-12-21 at `83b7045b` · **Submission on hold**

Use this worksheet with the [feature and recipient matrix](ios-disclosure-audit.md) and
[owner decision 16](owner-decisions.md#16-app-store-privacy-answers). It covers the app and
extensions together. These are source-based proposals. Nobody has compared them here with a
signed build, live traffic, provider records, published policy or App Store Connect.

## Destination weather review (2026-12-31)

EV Calendars parses optional coordinates from the same subscribed feed as the event address.
The member’s transient map response can include a separate point rounded to hundredths of a degree.
For address-only events the server can supply an approximate U.S. ZIP area or city point from a local Census directory. This adds no external recipient or stored trip data.
Only after opt-in does iOS request hourly forecasts from Apple Weather for those points.
The app matches times locally and retains forecasts in memory. It sends no event text, event
time, user ID or calendar ID with the request. No GPS access, tracking or advertising use.

Keep Coarse Location for App Functionality. Under [Apple’s collection definition](https://developer.apple.com/app-store/app-privacy-details/),
the transient lookup alone adds no proposed category. Verify provider retention and the signed
build before submission. The separate precise-location review for imported calendars and Maps remains open.

## Proposed selections

**Does the app collect data? Yes.** For each row below select **linked to the user** and
**App Functionality**. Account and shared-home associations can identify a user. Propose
**No** for tracking overall and for each row, subject to checking every SDK and recipient
for cross-company advertising, ad measurement and data brokerage. No tracking domains
were identified in either source manifest. Leave additional purposes open as detailed below.

| Data type | Why include it | Scope to confirm |
| --- | --- | --- |
| Email Address | Account sign-in, verification and recovery | Separate transactional mail from announcement contact sync and TRMNL account data. |
| User ID | Account access, home membership, connected services and Live Activity registration | Check whether site and external account identifiers also belong here. |
| Coarse Location | Optional [one-time fix](../../cmd/ios-app/PWUsage/State/Solar/HomeLocationProvider.swift) or [chosen point](../../cmd/ios-app/PWUsage/Views/SolarSystem/HomeLocationSearch.swift), rounded to hundredths and [saved for the home](../../cmd/ios-app/PWUsage/Networking/PWUsageAPI+SolarSetup.swift) | Panel direction, weather, forecasts and optional EV planning. Rounding applies to the saved point, not necessarily searches or destinations. |
| Other User Content | [Custom jobs](../../cmd/ios-app/PWUsage/Networking/PWUsageAPI+SmartShiftJobs.swift), panel layouts, named connections and display settings | Separate calendar links and ignored-place labels from server-imported titles and inferred trips. Check more specific categories. |
| Other Data Types | Battery Saver state and [activity registration](../../cmd/ios-app/PWUsage/State/BatteryHold/BatteryHoldActivityCoordinator+Registration.swift), home energy and derived trip data | Distinguish retained inputs from Tesla imports and downloads. Reclassify identifiers or financial information where appropriate. |

The [app manifest](../../cmd/ios-app/PWUsage/PrivacyInfo.xcprivacy) reflects these five rows.
The [widget manifest](../../cmd/ios-app/PWUsageWidgets/PrivacyInfo.xcprivacy) still lists no
collected types. Its [independent refresh](../../cmd/ios-app/Shared/TodayEnergyWidgetRefresh.swift)
sends site and session context. The [refresh route](../../cmd/next-app/src/app/api/site/%5Bid%5D/days/today/refresh/route.ts)
sets site context and emits events. The empty widget list remains unresolved.
Rendering downloaded readings, opening the app from a control and displaying a Live Activity
do not establish separate uploads. The app registers the activity.

## Widget request evidence

The [power route](../../cmd/next-app/src/app/api/site/%5Bid%5D/power/route.ts)
and refresh route set the home identifier in request context. The
[logger](../../cmd/next-app/src/lib/observability.ts) merges that context into
runtime logs. Completion records include response status and duration. Refresh
can also emit history checks. Configured delivery forwards events to Axiom.
This creates a record outside the response path for service investigation.
A site identifier can link to a household through membership. Sending session
context to check access does not establish that the session itself is logged.

Verify runtime log persistence, Axiom delivery, fields, retention, access and
recipient use with authorized evidence. Compare the signed extension and its
dependencies with the combined store answers. Resolve identifier, usage and
diagnostic classifications and purposes with the privacy reviewer before
submission. Source alone cannot establish an exclusion, a retention period or
third-party tracking behavior.

## Decisions before answering the remaining questions

Treat each row as unresolved. Record the inclusion or exclusion, evidence, linkage, purpose
and tracking decision for each applicable type. Check current questionnaire definitions and
exceptions. Optional use alone does not settle collection.

| Candidate | Evidence and decision needed |
| --- | --- |
| Developer’s Advertising or Marketing | Review announcement audience, actual use of synced email, consent and suppression with the email owner. Add this purpose if applicable. |
| Precise Location, Physical Address, Search History | Trace native Apple Maps queries, pins, directions, event destinations and imported home addresses separately from browser geocoding and Open-Meteo. Check precision, retention and recipient use. |
| Device ID | Establish scope, lifetime and linkability for per-activity push destinations, installations and TRMNL displays. Check passkey metadata separately. Local authentication alone gives no evidence of biometric collection. |
| Other Financial Info | Classify rates, household costs, estimated bills, savings and payback. Check named bill access and AI recipients. Estimates alone do not show payment instrument collection. |
| Sensitive Info and other content | Review calendar titles, ignored places, other people's events, feed access, pruning and consent. The [calendar review](ios-disclosure-audit.md#corrections-before-approval) distinguishes shared summaries, retained return times and delayed deletion. Local reminders alone do not establish collection. |
| Product Interaction, Other Diagnostic Data, Performance Data, Crash Data, Analytics | Inspect app and widget request events, route timings, IP handling, account fingerprints, error reporting and SDK defaults. Distinguish service operation from behavioral measurement. Verify linkage before claiming anonymity. |
| Customer Support, Email Address, diagnostics and attachments | Check emailed submissions, retention, applicable exceptions and support recipients separately. |

## Approval record

- [ ] iOS and SDK owners compare signed Release app and extensions, embedded code, SDK versions,
  signatures, manifests, tracking domains and aggregate privacy report. Verify required reasons
  per binary, including app defaults CA92.1, demo suites, shared storage, package defaults in the
  widget, file timestamps, disk space and exclusion of debug uptime calls. No widget reason
  was inferred from package membership alone.
- [ ] Device and operations owners complete [B2–B3 and C4](../operations/launch-verification.md)
  and the [audit checks](ios-disclosure-audit.md#release-evidence-still-required). Include denial,
  search and map alternatives, shared-home reuse, widget-only refresh, sign-out and deletion.
  Record only sanitized findings. Reconcile server-only, browser, device and third-party paths.
- [ ] Privacy reviewer and release owner resolve regional terms, language, retention, sharing,
  provider use and legal questions for the US, Canada and Australia under decisions 14–16.
  Compare approved policy, permission copy, both manifests and actual store answers. Correct
  discrepancies and retest before sign-off.

Build ___ · Answer revision ___ · Evidence ___ · Open differences ___
iOS owner/date ___ · Privacy reviewer/date ___ · Release owner/date ___

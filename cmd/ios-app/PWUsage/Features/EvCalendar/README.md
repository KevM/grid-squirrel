# EV Calendar

Start with `EvCalendarSession` in `PWUsagePresentation/EvCalendar`. The app’s `EvCalendarModel`
supplies the plan store and device reminders. The dashboard supplies the API, clock, account and
selected home. It reports session changes and checks access when the feature needs it. Views that stay open
across a home switch must check the session generation as well as the home ID before applying edits.

| Folder | Responsibility |
| --- | --- |
| EvCalendarModel | Device storage and notification adapters for the calendar session |
| Trips | All Trips UI, MapKit routes and the app trip editor |
| Map | WeatherKit adapter for the rounded destination supplied by the calendar |
| Reminders | System permission requests, notification delivery and cleanup, and debug controls |
| Settings | Feed transport, session integration and settings views |
| Timeline | Connect the MapKit editor and saved choices to the Smart Shift presentation models |

Smart Shift presentation owns timeline requests, editor reuse, expiry, trip undo impact and charge
simulation. The app supplies the editor with routes and the account-scoped store for saved choices.

[Calendar presentation](../../../Packages/PWUsageCore/Sources/PWUsagePresentation/EvCalendar/)
owns subscription and ignored-place changes, edit ordering, link checks, provider guidance and sync summaries.
The app injects the current session, forecast refresh and trip updates into `EvCalendarSettingsModel`.
The Add sheet injects the app’s ephemeral URL session fetcher. Native tests inject a fake feed and
exercise validation and out-of-order responses without networking or a simulator.

Trip weather presentation owns opt-in scope, attribution retries, cache expiry and the current request. The
app supplies WeatherKit and displays the attribution. Map pins and home coordinates are never substitutes
for a missing weather location.

`PWUsagePresentation/EvCalendar/EvForecastModel` owns shared requests, expiry, cooldown and Smart Shift prompts.
`PWUsageHistory/EvPlanStore` owns protected snapshots, saved choices and location markers.
The native `ChargeReminderSession` owns permission response ordering and decides when to read
saved choices or reconcile a live forecast. The app adapts the system notification scheduler.
The native calendar session coordinates these parts. A calendar sync includes both the forecast and its trips.
A failed session check keeps offline readings while cancelling network work. A changed location hides
old distances until a fresh forecast validates them. Sign-out clears the in-memory plan and reminders.
Only a live forecast may drive a detected-charge prompt or schedule a reminder.

`EvTripCache` shares the verified list across screens. The editor keeps a working list and publishes
confirmed edits. Map coordinates stay in memory. Never log them or put them in a saved plan.
The map reuses stops for 30 minutes, refreshes early for added trips, and backs off for five minutes
after a failure unless explicitly refreshed.

Trip editing, undo, caches, map selection, grouping and site-local date formatting live in
[PWUsagePresentation/EvCalendar](../../../Packages/PWUsageCore/Sources/PWUsagePresentation/EvCalendar/).
The timeline and Smart Shift share the same date rules. Test these helpers in the native package.
The app adds MapKit routing and connects gestures to the editor.

## Related code

- [Core contracts and calculations](../../../Packages/PWUsageCore/Sources/PWUsageCore/EvCalendar/README.md)
- [HTTP client](../../Networking/PWUsageAPI+EvCalendar.swift) and [demo client](../../Demo/DemoAPI+EvCalendar.swift)
- [Smart Shift page](../../Views/LoadTiming/) and [Bill Outlook](../../Views/Bill/)
- [Home location saving](../../State/Home/DashboardCoordinator+HomeLocation.swift)
- [Simulator suites](../../../PWUsageTests/EvCalendar/) and [shared fixtures](../../../PWUsageTests/Fixtures/)

[EV Calendar presentation](../../../Packages/PWUsageCore/Sources/PWUsagePresentation/EvCalendar/) owns trip framing, pin placement, weekly itineraries, and panel sizing. The All Trips and Smart Shift views own MapKit camera positions and supply route bounds to the fit calculation.

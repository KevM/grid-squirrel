# EvCalendar

Pure-Foundation domain for the calendar-driven EV charging forecast:

- `EvCalendarContracts`: wire models mirroring `/api/site/[id]/ev-calendar/*` (member-owned subscriptions with masked host, display color and the last matched car tags, optional read-only household summary with member and integration labels, rolling home charge plan (`EvVehicleChargePlan`, including later windows and charging stop warnings, with a first-session `stopCharge` exposed as `charge1` and `charge2` derived from the ordered sessions), Bill Outlook summary, optional calendar advice, transient map stops with optional Apple place IDs and labels, and trip overrides).
- `EvTransientMapStop.weatherLocation` carries a separate rounded calendar or Census area point for the app’s `DestinationWeather` service. Never substitute map or home coordinates.
- `EvTimeline` decodes the transient member-scoped v1 projection. `EvTimelineDays` checks trip and plan agreement and groups events by three home dates. For display it matches each stop by calendar, event and car across syncs. This keeps cards visible when a trip edit replaces the database IDs before the next projection arrives. `EvTimelineDemo` builds sample projections for the demo and previews, including anonymous demand, skipped sessions with stable keys and charging stops. The package fixture in `EvChargePreview` supplies offline alternatives for native tests in both build configurations and for Debug app tests. The optional temperatureAdjusted flag explains increases based on home weather. Battery percentages already include this adjustment. Point and day percentages can be unknown. Keep it separate from saved forecasts. The web and Swift tests share `Tests/PWUsageCoreTests/Fixtures/ev-timeline.json` in this package.
- `EvChargeSimulation` keeps a separate history of move and skip constraints for each logical session. Only the latest constraints go to the read-only preview endpoint. The next charge option ranks complete later home windows by price and then time. `EvSavedChargePlan` records chosen starts or skips by departure deadline and the resulting charging sessions for local reminders. A changed availability revision suspends saved reminders until the timeline checks those times again. On refresh the app resolves those choices against fresh alternatives. It never persists preview credentials, option keys, or trip details in these choices.
- [CarDrivingUnits](../../PWUsageSmartShift/CarDrivingUnits.swift): conversions and presets between canonical `mi/kWh` and `Wh/mi`, `km/kWh`, `kWh/100km`, plus `#tag` normalization. The editor and Web share character and length limits through `JobRules`.
- `EvChargeConfirmation`: the updated jobs and forecast returned together after a detected charge is confirmed.
- `EvChargeNotificationPlanner`: pure local-notification scheduling rules (48-hour `D1` window, quiet hours, once-per-charge-cycle dedupe, per-charge/day totals only, Smart Shift deep link).
- `EvPlanSnapshot` / `EvSavedTrip`: the last forecast and a trimmed trip list, saved so the page opens without a wait. Saved without `detectedCharge`; trips hold no distance, kWh or coordinates. `isUsable(for:now:)` says whether a car's saved plan can still be shown.
- `EvForecastState` and `SmartShiftAnswerSource.resolve`: which answer a job shows (server plan, on-device estimate, or waiting). A car matches its plan by `vehicleJobId == job.id` only. A loaded plan expires like a saved one (a charge window's end, or the end of the day it was made in the site's zone, counting from `generatedAt`); `EvForecastExpiry.swift` finds the next and the latest expiry so the app can fetch a new plan once.
- `EvTripSummary`: the next three planned trips and the planned / location-not-found counts, plus one calendar’s planned count.
- `EvMapFit`: the map region that holds home and the trips' stops (35% around them, at least 0.02 degrees, the short way across the 180 degree meridian). Pure; points are never stored.
- `EvTripForecast.stableKey`: the one trip-identity rule, shared by saved trips and the app's rows.
- `CalendarLinkRules`: the phone's check of a pasted calendar link, mirroring the server's `normalizeCalendarUrl` (webcal → https, no username or password, not a provider's web page), and `isCalendar` for the start of a feed. The fetch (`CalendarLinkChecker`) and the problem lines (`CalendarLinkRules+Messages.swift`) stay in `PWUsage/Features/EvCalendar/Settings/`.

**App side**

- `PWUsage/Networking/PWUsageAPI+EvCalendar.swift`: HTTP client over `EvCalendarAPI`.
- [EV Calendar](../../../../../PWUsage/Features/EvCalendar/README.md) owns the app models, settings,
  trip editor, location validation, in-memory map stops and notification scheduling.
  `Forecast/EvPlanStore.swift` stores protected snapshots excluded from backup. The per-home marker
  hides an old plan after a move until a validated replacement is saved. `SolarSessionCleanup`
  removes the saved plans at sign-out.
- `PWUsage/Views/LoadTiming/` and `PWUsage/Views/Bill/BillPlannedEvCard.swift` present the Smart Shift
  car timeline, week map and Bill Outlook callout.
- `PWUsage/Demo/DemoCalendar.swift`, `DemoCalendar+Plan.swift` and `DemoAPI+EvCalendar.swift`: the demo's trips and its small stand-in for the server's planner, in memory.

**Tests:** `Tests/PWUsageCoreTests/EvCalendar/`.

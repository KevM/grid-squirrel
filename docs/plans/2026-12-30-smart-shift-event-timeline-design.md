# Smart Shift event timeline

Design for [#806](https://github.com/gridsquirrel/grid-squirrel/issues/806) · 30 December 2026 · iPhone and iPad

**Help the homeowner decide when to plug in.** Show what the next few drives will do to the car’s battery, why a particular home charging window works, and what changes if the driver moves or skips it. The existing planner owns the recommendation. The timeline replaces the separate daily chart and map-led trip summary for a car with a usable plan. Other Smart Shift jobs keep their current experience.

## What the driver sees

1. **Next action.** Lead with a convenient plug-in cue, the proposed charging interval and target, then one reason. For example, “Plug in after soccer” / “8 PM – 12:10 AM · to 80%” / “Without tonight’s charge, Wednesday’s trips would leave you at 10%, below your 20% minimum.” Mention the minimum once when it explains a decision. Keep rates and energy accounting in details.
2. **Battery outlook.** Start at the current charge. Read down one continuous gauge alongside trips and home charging sessions. Tap a day to fold it into a summary of trip count, charging and ending charge. Preserve any low point or required stop even if the day ends above the minimum. Offer Collapse All and Expand All.
3. **Looking ahead.** Surface a later trip only when it changes an action in the visible window. Explain the connection in one sentence. Keep All Trips available for the full list and trip management.

Use today and the next two calendar days in the home’s time zone, initially expanded. This is the proposed interpretation of “three days” for the day headers. Keep the existing rolling ten-day planning horizon and a separate seven-day geographic view. Include a session crossing midnight once, under its start day. Show the next-day end time clearly and carry the actual battery level across midnight. Use absolute instants for ordering and elapsed time, including daylight saving transitions.

When no charge is needed, lead with coverage through the last reliable day. Distinguish an empty calendar from complete coverage, a missing reading and an unavailable forecast. Retain existing prompts for setup, stale estimates and battery corrections. A car without event-level data can still show the existing daily forecast.

### The gauge and cards

Use the soft **Fill** treatment in both appearances. The left edge is empty, the right edge is full. Tint the occupied width softly and leave a neutral track visible. Draw a fine edge with a higher-contrast marker aligned to each event header. The line moves left for driving and right for charging. The vertical axis follows event order, so card height says nothing about elapsed time. Expansion adds vertical space without changing the battery level.

Keep the gauge free of grids, permanent scale labels and a dashed minimum line. Use a soft green fill in the normal range, amber near the driver’s minimum and coral below it. A five-percentage-point amber band is a starting point for testing. Keep the percentage, direction of change and a text or accessibility warning independent of color. Highlight the selected marker. Recalculate marker positions after folding, text resizing, rotation and reordering.

| Card | At a glance | When expanded |
| --- | --- | --- |
| Trip | Calendar color, local time, title, estimated battery after driving and change in percentage points. Destination weather is deferred to [#903](https://github.com/gridsquirrel/grid-squirrel/issues/903). | Destination map, permitted route details and any relevant nearby fast charging. |
| Home charge | Plug-in or charging time, target, gain and estimated cost. Use green overnight and a sun and warm tint for a daytime opportunity. | Before and after levels, duration, wall energy, cost, meaningful savings, reason, trip outcomes with and without this session, Adjust Time and Skip Charge. |

**One card open at a time**, across trips and charges. Start compact. Tap the header again to close it. Keep the selected header visible when another card collapses above it. A trip map opens in place. Tap a POI or a single destination pin for the Apple place sheet. A numbered pin selects its stop. The expand button opens the day map focused on the selected trip. Keep pan and zoom on the full-screen map.

### Trips, chains and map

- Preserve [trip actions](../../cmd/ios-app/PWUsage/Views/LoadTiming/EvTripSwipeRow.swift) through swipe, context menu and a visible accessible menu. Exclude applies to one occurrence. Ignore Place affects that place across trips and retains confirmation. Preserve Include, Combine and Separate, their eligibility rules and existing recovery paths. These are real trip edits. Refresh the plan after success, offer undo where reversible and restore the prior view on failure.
- Group chained stops in one card with connected numbers and a single detail area. A reversible trip edit shows Undo for eight seconds. Use actual legs, including the final return once. Explain whether a displayed percentage is at the stop or back home. Never insert a home charge between stops without a home visit. Preserve unlocated and excluded trips in All Trips and surface gaps in coverage.
- Enter the full-screen map from the outlook header or a trip. Provide Week and individual day filters, calendar-colored numbered pins, grouped repeat visits, a home marker, pan, zoom and fit. Dotted connectors denote linked stops, not a calculated road route. Selecting a pin or swiping the event carousel keeps the other in sync. Cycle through repeat visits. Preserve manual camera movement until the person changes selection or requests a refit.
- Return to the selected trip, unfolding its day and restoring its position. Keep days four through seven in All Trips and the map. Swipe horizontally between stops or tap a page dot. Drag the handle vertically between summary, card and detail heights for the same stop. All Trips opens a separate list. Preserve applied charge choices across navigation. On iPad, keep map and selection visible together where space permits.
- When a home charge may be insufficient, warn **before** the affected departure. Offer nearby compatible fast charging on the destination map when trustworthy data exists. A destination charger cannot solve an unreachable destination. Allow a directions handoff, leave unknown availability unlabeled or explicit, and never assume a public charge occurred. Defer public pricing, itinerary optimization and live charging progress.

## What changes when the driver experiments

The recommended plan remains the baseline. There is no global skip toggle.

| Action | Result |
| --- | --- |
| Drag the charge handle | Show feasible home gaps, explain blocked gaps and preview the resulting levels and cost. Snap to the best feasible time in the chosen gap. Cancel or drop outside a valid gap to revert. |
| Tap the handle or Adjust Time | Offer the same windows, prices, outcomes and unavailable reasons without dragging. Keep trip swipes separate from the handle. |
| Skip to a later window | Offer the least expensive feasible later window before departure. Prefer the earlier start on a tie. |
| Skip entirely | Remove the charging gain, marker and expanded card. Leave a quiet “Charge skipped · Undo” row in its original gap. Keep the gauge flat there. Show the revised trip levels and first shortfall. |
| Undo | Restore that session at its previous simulated time. Recompute dependent sessions. |
| Apply a move or skip | Persist the choice on this device immediately and update enabled reminders. Show the last return home before charging as the plug-in cue, with the charging day and time below. Identify the change in the hero and compact title. For a single change, show the recommended start in the hero. |
| Restore recommendation | Clear saved changes for this car and restore the recommended reminders in one tap. |

Preview the effect on **all** later sessions, including cost, coverage and first shortfall. Hold a skipped window out of the plan so automatic recalculation cannot silently recreate it. Stop projecting after depletion or an unknown required charging stop. Never display negative charge. A short window may offer a partial charge if the planner can quantify it. Show when it still leaves a shortfall.

Hovering is temporary and has no side effects. A completed move or skip persists for this account, home and car. Recheck saved choices against fresh alternatives before using them again. Restore the recommendation when a choice no longer fits. Keep temporary network failures distinct from invalid choices. A saved charge changes local reminders only. It sends no vehicle commands and makes no server-side charging, billing or Battery Saver changes.

## How the recommendation is explained

**Plug-in time and charging time can differ.** Among equally priced feasible overnight windows, prefer the earliest convenient start once the car is home and the cheap period begins. Apply the home’s actual tariff. For an 8 PM–8 AM off-peak period, a 7:30 PM return suggests plugging in on arrival and setting an 8 PM start. An 8:30 PM return can start immediately. Avoid a gratuitous 11 PM garage visit. Show a delayed start as a recommendation unless scheduling is confirmed. Respect departure deadlines, charger speed, capacity, reserve needs and real price differences.

Daytime charging uses the same [charge planner](../../cmd/next-app/src/lib/ev-calendar/charge-planner.ts). Account for solar after household and battery activity, earlier exports in the applicable rate period, remaining full-rate purchases and forgone export credits. A cloudy day can still favor daytime charging. A sunny forecast alone does not establish savings. Do not count the same exports twice, spend another rate period’s credit or carry an expired credit across a billing boundary.

In expanded details, show what the plan can substantiate. The [session contract](../../cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/EvCalendar/EvVehicleChargePlan.swift) gives combined export cushion and grid kWh. Use those two amounts until the planner can distinguish forecast surplus from earlier exports. Never describe billing credits as power physically coming from the roof. Follow [Smart Shift terminology](../voice-and-terms.md) for server plans and on-device estimates. Label a comparison with tonight separately from the planner’s standard savings baseline. The weather and bank switches in the prototype were test controls.

## Data and verification

- [EvBatteryProjection](../../cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/EvCalendar/EvBatteryProjection.swift) provides daily points. Add an optional ordered projection with stable event keys, timestamps, before and after levels, coverage and uncertainty. Reconcile to daily totals including usual driving and shared demand once. Represent unattributed use separately. Never distribute a daily total arbitrarily across cards or subtract wall energy directly from battery capacity.
- Obtain feasible alternatives and repriced outcomes from the planner using the same input revision. Preview known alternatives during drag. Reject late responses for an older car, plan or selection. Preserve the current contract and fallback for older clients and incomplete data.
- Respect [EV calendar privacy and map constraints](../../cmd/next-app/src/lib/ev-calendar/README.md). Only show per-trip distances with the permitted MapKit presentation. Keep stops transient. No persisted route geometry or new logging of locations. Other members’ demand contributes to the plan without exposing their titles, destinations, calendar colors or pins. Missing maps, weather or charger data must leave charging advice usable.

### Acceptance walkthrough

1. **Busy week.** Start at 68%. Tuesday uses 20 points, then charges from 48% to 80%. Wednesday uses 38 points, then charges from 42% to 80%. Thursday uses 23 points and ends at 57%. A Friday drive using 35 points leaves 22%. Show Friday only when it affects the chosen plan. Verify the three-day example with 13 trips, two charges and chained stops.
2. **Skip and move.** Choose Skip entirely on Tuesday and verify 10% after Wednesday’s drives before any later charge. Undo, move the charge earlier, then reset. Verify the same results with touch and the accessible time picker. Reject a drop inside a chain. Check stale responses and an overnight absence.
3. **Daytime.** Compare equal delivered energy with different solar forecasts and same-period credits. Verify a cloudy day can still favor daytime, and that depleted credits can reverse the choice. Check rates across midnight, a billing boundary and two vehicles sharing credits.
4. **Navigation.** Select a repeated destination, filter a day, swipe, return and verify selection, scroll position and the applied charge change. Test exclusion, ignored places, combined trips, unavailable maps and a shared car.
5. **Presentation.** Check compact iPhone, iPad, light and dark appearances, large Dynamic Type, VoiceOver and reduced motion. Verify marker alignment, touch targets, time-zone changes, missing data, no-charge days and a shortfall even at full capacity.

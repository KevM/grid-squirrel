# Day

The day energy screen and the chart behind the Home preview.

- `DayEnergyView` (+ `DayEnergyView+Navigation`) is the screen: a top-bar calendar date picker
  button (with a `Today` jump button on past days), `DayEnergyChart`, and `DayMetricToggleGrid`
  (compact 2×2 metric totals that double as chart series toggles). In landscape it switches to a
  full-bleed canvas with `DayLandscapeTopBar` floating above the charts. The screen owns
  animations, the date picker, chart bindings and the SwiftUI task lifetime.
- `DayEnergyBrowser` in `PWUsagePresentation/Energy` owns selection, swipe limits, chart inspection
  and the clock. It requests historical
  readings through `DashboardCoordinator.flowDay(for:timeZone:)` in the order planned by
  `DayHistory` in PWUsageCore. The selected day loads before adjacent days. A new selection
  cancels the old task, and only the current request can finish the loading indicator.
  Site generation, time zone and local midnight participate in task identity.
- `DayEnergyChart` (+ `DayEnergyChart+Plot`, `DayEnergyChart+Gestures`) is the Swift Charts view
  over a `DayChartModel` (PWUsageCore). `compact` is the Home preview (all four series, forecast,
  and subtle rate-band shading; no axes, readout or touches, so a tap reaches the Home link).
  Wide Home uses the dashboard mode with rate labels, series toggles, pointer hover and
  horizontal touch inspection. Explore days opens the full screen.
  The full screen has a fixed-height readout bar, collapsible Energy and `DayBatterySocChart`
  disclosures, pinch-to-zoom, panning while zoomed, directional-lock day swipes, and instant drag
  scrubbing synced across both charts.
- `DayEnergyNavigation` in PWUsageCore holds the day-range rules: `nil` is today, past days are unbounded, and forward
  stops at `maxDaysAhead` (7) for the arrows, swipes and calendar picker. A future day that becomes
  today after midnight resolves to `nil` (live readings); past days never collapse to today.
- `DayEnergyScreen` chooses the loading, empty or chart state for both orientations. It selects
  live, historical or forecast input and applies rate bands for the displayed day. `DayChartDisplay`
  handles chart visibility, selection, axes and the two disclosures. Gestures and bindings stay in SwiftUI.
- `DayEnergyContent` builds the readings and forecast models and selects the empty message.
  `DayRateOverlay` clips price bands to the visible interval before deciding which labels fit.
  Both live in `PWUsagePresentation/Energy` with `WeekSolarScale`, the scale for the Home preview.
- `DayEnergyPresentation` in `PWUsagePresentation/Energy` formats the scrub readout (including battery SoC), date titles, and the
  VoiceOver summary.

Data source: `coordinator.todayFlowDay` (for today) or `coordinator.flowDay(for:timeZone:)` (for
past days, reading the on-device history store and falling back to `/api/site/[id]/days`), rate
bands from the saved rate plan, and the solar forecast for today. Home (`DashboardView.todayContent`)
links the preview to this screen once the day has readings. Demo mode fills the history store
through `DemoAPI`, so it needs nothing of its own.

Future days (tomorrow through today + 7) render `DayChartModel(futureDayStart:...)` from the solar
forecast and the household's usual-use pattern (`coordinator.solar.householdPattern`). They never call
`flowDay(for:timeZone:)`, are not cached or prewarmed, and show "No forecast yet" when no forecast
covers the day. The chart draws `expectedUse` as a dashed line in the Home colour while Home is on,
and hides the battery SoC disclosure. `DayMetricToggleGrid(expected:)` shows only "Expected solar"
and "Usual use" (when the household has a pattern), still toggling their series. The Home "Next 7
days" card (`Views/Home/WeekSolarCard.swift`) links each bar to `DayEnergyView(coordinator:date:)`;
demo mode's forecast covers nine days.

# Day

The day energy screen and the chart behind the Home preview.

- `DayEnergyView` is the screen: a date header, `DayEnergyChart` and the totals tiles. It calls
  `DashboardCoordinator.dayScreenAppeared()` when it opens. It takes an optional date: `nil` is today
  (live readings); a later day, up to today + 7, shows the forecast and the household's usual use
  (`DayChartModel(futureDayStart:...)`) with "Expected solar" and "Usual use" tiles. The next arrow
  walks forward and the previous arrow back toward today; it stays hidden on today until past days
  ship. `DayEnergyNavigation` holds that arrow and title logic.
- `DayEnergyChart` is the Swift Charts view over a `DayChartModel` (PWUsageCore). `compact` is the
  Home preview (solar, usage and forecast; no axes, bands or touches, so a tap reaches the Home
  link). Otherwise it shades the rate bands and a drag reads the slot and the forecast. A future day
  also draws `expectedUse` as a dashed line in the Home colour.
- `DayEnergyPresentation` formats the scrub readout and the VoiceOver summary.

Data source: `coordinator.todayFlowDay`, read from the on-device history store,
`coordinator.todayRateBands` from the saved rate plan, and the solar forecast, which the day screen
and Home's first live update load when missing. Home (`DashboardView.todayContent`) links the preview to this screen once the day
has readings, and the "Next 7 days" card (`Views/Home/WeekSolarCard.swift`) links each bar to a future
day here. Demo mode fills the history store through `DemoAPI` and the forecast (nine days) through
`DemoForecastStore`, so it needs nothing of its own.

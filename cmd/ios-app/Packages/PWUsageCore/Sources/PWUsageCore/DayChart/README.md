# DayChart

[PWUsageDayChart](../../PWUsageDayChart/README.md) owns the portable chart model, local-day
navigation, totals, history and seven-day outlook. Core re-exports these to the app and widget.

`PowerSparklines` builds recent
and day-so-far normalized sparklines from `EnergyFlowDay` or `SiteDayRecord` flow slots for the Live
power and Today so far tiles. `TodayEnergySnapshot+Sparklines.swift` gives the widget snapshot the
same day-so-far sparklines.

Live and widget integration tests are in `Tests/PWUsageCoreTests/DayChart/` and
`Tests/PWUsageCoreTests/SharedModels/`.

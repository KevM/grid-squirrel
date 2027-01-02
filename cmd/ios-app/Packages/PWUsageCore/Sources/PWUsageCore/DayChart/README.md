# DayChart

[PWUsageDayChart](../../PWUsageDayChart/README.md) owns the portable chart model, local-day
navigation, totals, history and seven-day outlook. Core re-exports these to the app and widget.

`PowerSparklines+SiteDay` adapts `SiteDayRecord` and live responses to the portable
sparkline calculations in `PWUsageDayChart`. `TodayEnergySnapshot+Sparklines.swift` gives the widget snapshot the
same day-so-far sparklines.

Live and widget integration tests are in `Tests/PWUsageCoreTests/SharedModels/`.

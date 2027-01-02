# SolarForecast

Core owns the Open-Meteo client and provider, forecast service, request ledger, automatic cache,
history and site-local day math (`SiteLocalDays`). It re-exports
[PWUsageSolarForecast](../../PWUsageSolarForecast/README.md) for weather conversion and correction.
`AutomaticSolarSite` validates the layout inputs and builds the same local-day request window for foreground and background refreshes.

iOS owns its provider calls, cache and backoff. Web uses the same conversion and correction through
Wasm with its own refresh path. See the [parity notes](../../../../../../../docs/plans/2026-11-29-ios-web-solar-forecast-parity.md)
for coverage, matched inputs and expected differences.

**App side**

- `PWUsage/State/Home/DashboardCoordinator+Solar.swift` and `+AutomaticForecast.swift`, and
  `PWUsage/State/Solar/BackgroundSolarForecastRefresh.swift`: when forecasts refresh.
- `PWUsage/Views/Solar/`: settings and display.
- `PWUsage/Views/Home/WeekSolarCard.swift` and `PWUsage/Views/Day/`: the Home "Next 7 days" card and
  the day screen's future days read the same published batch (`solarForecastPublication`), through
  `WeekSolarOutlook` and `DayChartModel` in [Day Chart](../../PWUsageDayChart/README.md). They make no forecast request of their own.

**Tests:** `Tests/PWUsageCoreTests/SolarForecast/`. Shared support:
`Support/SolarForecastTestSupport.swift`.

`SolarForecast.utcHours` integrates only complete, non-overlapping UTC hours for native
history and the Web forecast bridge. The bridge rounds to tenths of a Wh for Web storage.

# PWUsageDayChart

`DayChartModel` is the pure presentation model for the day energy chart: it turns one site-local
day of 5-minute `EnergyFlowDay` slots (Wh and battery SoC %) into kW points, today's solar forecast,
dynamic Y domains for toggled `DayChartSeries` subsets, continuous battery SoC runs, the axis end
and the day's totals. Forecast points sit at interval midpoints (Open-Meteo values are hourly means).
`DayChartZoom` computes clamped X-axis zoom and pan ranges. `selection(at:)` snaps a drag to its slot,
reads the forecast by linear interpolation so the number matches the drawn line, and carries the
battery level there, including past the last reading. `init(futureDayStart:forecast:usualUse:timeZone:)`
builds tomorrow through day +7: no readings, the forecast over the whole day, `expectedUse` from the
planning context's half-hour home-kW pattern (scaled to the Home card's usual daily use when given),
and `expectedTotals` (solar kWh, and use kWh from that usual daily use or the pattern). `DayChartRateBands` splits the day into rate period bands.
`WeekSolarOutlook` sums forecast intervals into per-site-local-day kWh for
tomorrow through day +7 (each day shaded by Smart Shift's forecast weight, incomplete days flagged)
and compares them with usual daily use. `UsualDailyUse` is that usual daily use: the median home kWh
of the last 28 complete days from on-device history, nil under seven days. The iOS Home preview, Live
power card, Today so far card and day screen render these. The app supplies data and localized labels.

`DayEnergyNavigation` defines local calendar bounds. `DayHistoryRequest` selects live,
historical or forecast dates. `DayHistory` plans the active and adjacent historical reads,
rejects stale completions and retains up to 15 recently used days for one site session and
time zone. `PWUsagePresentation/Energy/DayEnergyBrowser.swift` schedules reads through a closure
supplied by the app. Here, `DayEnergyScreen` chooses live, cached or forecast data and `DayChartDisplay` resolves
selection, chart visibility and scales. `DayRateOverlay` clips tariff bands before fitting labels.
`WeekSolarScale` and `EnergyBalanceAxis` share chart scale rules across screens.

`PowerSparklines` normalizes recent and day-long flows, forecast overlays and battery charge.
`SparklineLivePower` supplies instantaneous watts independently of the app's network response.

`DayChartDrag` locks a drag to scrubbing, panning or day navigation. `DayChartFilter` shares
series visibility across the Home chart and both Day layouts. `DayChartRuns` leaves gaps for
missing points. Chart coordinate conversion and animation stay in `PWUsage/Views/Day`.
The presentation target owns localized readouts and accessibility summaries in `Energy/` and card layout and freshness
in `Home/`. Their tests run under `Tests/PWUsageCoreTests/Presentation/`.

[Portable tests](../../Tests/PWUsageDayChartTests/) cover these calculations. Billing supplies
flow days and Smart Shift supplies the planning context and forecast weights.
Keep DayEnergyAccumulator freestanding for the web Embedded Swift build.
[Core](../PWUsageCore/DayChart/README.md) owns the live and widget integrations.

# DayChart

`DayChartModel` is the pure presentation model for the day energy chart: it turns one site-local
day of 5-minute `EnergyFlowDay` slots (Wh) into kW points, today's solar forecast, the Y domain, the
axis end and the day's totals. Forecast points sit at interval midpoints (Open-Meteo values are hourly
means), and `selection(at:)` snaps a drag to its slot and reads the forecast by linear interpolation, so
the number matches the drawn line, including past the last reading. `init(futureDayStart:forecast:usualUse:timeZone:)`
builds tomorrow through day +7: no readings, the forecast over the whole day, `expectedUse` from the
planning context's half-hour home-kW pattern, and `expectedTotals` (solar kWh, use kWh when a pattern exists). `DayChartRateBands` splits the day into rate period bands.
`PowerSparklines` builds recent and day-so-far normalized sparklines from `EnergyFlowDay` or
`SiteDayRecord` flow slots for the Live power and Today so far tiles. `TodayEnergySnapshot+Sparklines.swift`
gives the widget snapshot the same day-so-far sparklines. `WeekSolarOutlook` sums forecast intervals into
per-site-local-day kWh for tomorrow through day +7 (each day shaded by Smart Shift's forecast weight, incomplete days flagged) and
compares them with usual daily use. `UsualDailyUse` is that usual daily use: the median home kWh of
the last 28 complete days from on-device history, nil under seven days. The iOS Home preview, Live
power card, Today so far card and day screen render these. Nothing here fetches data or formats text.

**Tests:** `Tests/PWUsageCoreTests/DayChart/`.

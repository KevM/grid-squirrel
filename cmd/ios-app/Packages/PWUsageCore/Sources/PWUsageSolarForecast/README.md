# PWUsageSolarForecast

Forecast intervals, UTC-hour integration, forecast correction and the Open-Meteo radiation
model share the same sources on Apple platforms, Linux and the web Wasm bridge. Geometry
and the site time zone come from [Layout](../PWUsageSolarLayout/README.md).

[Core](../PWUsageCore/SolarForecast/README.md) owns network requests, history, caching
and provider scheduling. [Portable tests](../../Tests/PWUsageSolarForecastTests/) exercise
the calculations without network or disk access.

# PWUsageSmartShift

Portable job definitions, charging rules, planner, tariff timeline and energy projections.
The estimator consumes [Forecast](../PWUsageSolarForecast/README.md) intervals and falls
back to history or a flat projection. Keep JobRules and ChargeWindowRules freestanding
for the web Embedded Swift build. The Wasm bridge also compiles these sources.

[Core](../PWUsageCore/LoadTiming/README.md) owns transport, sync, job storage, live
projection inputs and diagnostics. [Portable tests](../../Tests/PWUsageSmartShiftTests/)
cover the estimator, job edits, chronology, safety and generated scenarios.

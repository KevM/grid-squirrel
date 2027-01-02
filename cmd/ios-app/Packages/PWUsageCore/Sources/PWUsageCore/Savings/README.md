# Savings

[PWUsageSavings](../../PWUsageSavings/README.md) owns the calculations for the savings report against a fixed comparison plan, scenario
flows, rate growth, and the payback projection for system costs. All six scenario
costs use the intervals covered by both rate plans. The Wasm bridge runs the same
calculator and can supply a measured solar aging rate for Payback.

`SavingsCalculator.compute` prices every billing cycle and builds the report from the cycle results
(`report(cycleResults:…)`). The server prices runs of cycles instead (`SavingsCalculator+Runs.swift`:
`cycles`, `priceRun`), carrying the fixed-rate battery scenario's state between them
(`SavingsBatteryCarry`), and caches each `SavingsCycleResult` (`SavingsCycleResult.swift`; day statuses
encode as calendar-day runs). Pricing in runs gives exactly the `compute` report.

Core converts Solar Health confidence to a measured aging input.
`SystemCostsDraft` applies installation and credit defaults, validates incentives and builds the write request.
The app binds the form to `SystemCostsModel` in `PWUsage/State/Solar`.

`FullHistoryPreferences` stores the dismissed offer and last finish shown for each site.
Sign-out clears both without resetting other preferences.

**App side**

- `PWUsage/State/Home/DashboardCoordinator+SolarAnalysis.swift`: refreshes the authenticated
  server snapshot used by Bill and Solar System. `SavingsModel.swift` computes from local demo fixtures.
- `Sources/PWUsagePresentation/Savings/` owns Full History sessions, polling, opt-in, notices and coverage,
  along with savings and payback wording
  for the Bill and Solar System views, tested under `Tests/PWUsageCoreTests/Presentation/Savings/`.

**Tests:** `Tests/PWUsageCoreTests/Savings/`.

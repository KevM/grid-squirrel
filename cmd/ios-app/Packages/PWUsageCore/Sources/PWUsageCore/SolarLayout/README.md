# SolarLayout

The layout record, server mapping, cache and history onboarding checkpoints live here.
[PWUsageSolarLayout](../../PWUsageSolarLayout/README.md) owns the detector, shared models and
layout rules. PWUsageCore re-exports it for the app and widget. The web build compiles the
detector and checkpoints into its Wasm bridge.

`ServerSolarSystem.swift` holds the wire types for the server's solar setup body
(`ServerSolarSystem`), decoded with `MobileContractDecoder.make()`.

`ServerSolarLayoutMapping.swift` maps the server row to `SolarLayoutRecord` and the manual layout
both ways (`ManualSolarLayout(server:siteID:calendar:)`, `ServerManualLayout(_:calendar:)`). Server
rows without an id get a deterministic UUID (SHA-256 of site, position and content); outgoing ids
are lowercased. `ManualSolarLayout.serverLimitIssue` shares `ManualSolarLimits` with the embedded Web validator `validateManualSolarLayout`.

`SolarLayoutRules.swift` supplies validation and forecast rules to the same embedded Web module.
A usable manual layout takes precedence. Missing angles use the first largest detected plane or
180° azimuth and 20° tilt. Only a complete set of inverter ratings caps the manual forecast.
Historical Solar Health still filters by install date and requires known geometry.

**App side**

- The server owns each site's solar setup. `ServerSolarLayoutRecords` in this folder orders
  reads and writes through an injected `SolarSetupAPI`. `ServerSolarSystemCache` keeps the last
  server body and validator for each account and site, with file protection on iOS.
- The app provides the signed-in account and HTTP transport. `PWUsagePresentation/SolarSystem`
  tracks onboarding progress and reveal state. `PWUsagePresentation/Savings` owns Full History
  polling and opt-in. See the iOS README's "Solar setup cache".
- `PWUsage/State/Home/DashboardCoordinator+SolarLayout.swift` and `PWUsage/Views/Solar/`.

The app uses `PWUsagePresentation/SolarSystem` for scene geometry, reveal timing, banner motion,
manual panel summaries and health score formatting. Its tests run in
`Tests/PWUsageCoreTests/Presentation/SolarSystem`. SwiftUI drawing and demo integration stay in the app suite.

Integration tests live in `Tests/PWUsageCoreTests/SolarLayout/` and share
`Support/ManualSolarLayoutFixtures.swift`. The detector tests and year fixtures live in
`Tests/PWUsageSolarLayoutTests/`.

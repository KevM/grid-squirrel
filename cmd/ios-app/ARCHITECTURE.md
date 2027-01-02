# iOS Architecture

## Folder contract
- `App/` — App entry point, commands, application API, root view, and `PWUsageAppModel`.
- `Navigation/` — Tab definitions and `AppTabView`.
- [`Features/EvCalendar/`](PWUsage/Features/EvCalendar/README.md) — EV Calendar state, screens,
  storage, notifications and integration. Simulator tests mirror it in `PWUsageTests/EvCalendar/`.
- [Trmnl](Packages/PWUsageCore/Sources/PWUsagePresentation/Trmnl/) — Portable settings and editor
  state, including preview caching and save ordering. The app supplies `MobileTrmnlAPI` implementations
  and [platform views](PWUsage/Views/Trmnl/).
- [Smart Shift](Packages/PWUsageCore/Sources/PWUsagePresentation/SmartShift/) — `SmartShiftPass` prices the jobs once and defers unused estimates until diagnostics open. `SmartShiftPageTransition` decides when a saved timeline can be considered. `TimelineOutlook` projects the edited trip list, timeline rows and stable return destinations. The timeline model checks scope and age. The [screen](PWUsage/Views/LoadTiming/) owns refresh tasks and renders the result.
- `Views/<Feature>/` — Feature screens, sheets, and feature-specific views.
- `Views/Shared/` — Cross-feature primitives (`CardContainer`, `SectionTheme`, `View+PortableModifiers`, `Clipboard`, `AvailabilityBanner`, `EmptyCard`, `LoadingCard`, `EmptyStateScreen`).
- [Dashboard lifecycle](Packages/PWUsageCore/Sources/PWUsagePresentation/Home/) owns foreground
  scheduling, freshness and access recovery. The coordinator persists snapshots and connects
  battery, widget, reminder and planning services.
- `State/<Feature>/` — Feature coordinators/stores/actors.
- `Models/<Feature>/` — App-side feature types: presentation, copy and observable editor models. Value types
  and contracts go in `PWUsageCore` (see [Where code goes](#where-code-goes)).
- `Networking/` — API clients and network policy.
- `Authentication/` — Tesla browser sessions, the system passkey sheet, its presentation anchor and
  the server-specific passkey preference. The app supplies these adapters to the account flows.
- [Accounts presentation](Packages/PWUsageCore/Sources/PWUsagePresentation/Accounts/) — email and code
  entry, passkey offers, account actions, screen copy and sign-in eligibility. SiteSession sequences
  launch, update retries and foreground access checks. HomeMembershipSession verifies the selected
  dashboard and schedules retries. The app installs homes and handles revocation. Native tests use fake
  account clients and passkey authorizers. Cookie handling and HTTP requests stay in the app.
- `Views/Auth/` — Accounts-on sign-in screens: `SignInView`/`AccountSignInView` (email, code, passkey),
  `ConfirmEmailView`, `ConnectTeslaView`, `PasskeyOfferView`, with `SignInPresentation` for copy and state.
- `Shared/` — Cross-target code shared by app and widget.
- `PWUsageWidgets/` — Widget extension.
- `Packages/PWUsageCore/` — Local Swift Package with the pure-Foundation domains, tested natively on macOS.
  See [its README](Packages/PWUsageCore/README.md) and the domain table below.
- `PWUsageTests/<Feature>/` — Feature tests; `PWUsageTests/Support/` holds shared doubles/clocks.

## File naming
- Swift source files are `UpperCamelCase` and match the primary type (`DashboardCoordinator.swift`).
- Extension-only files use `Type+Feature.swift` (`DashboardCoordinator+Refresh.swift`, `Array+PartitionPoint.swift`).
- Test files use `SuiteNameTests.swift`; test extensions use `SuiteNameTests+Feature.swift`.
- Cohesive grouping, fixture, and support files may use a descriptive `UpperCamelCase` name when no single type owns the file.
- Shell scripts, YAML, Markdown, assets, and JSON fixtures keep their existing kebab-case names.

## Where code goes

Read the `README.md` in a folder before adding to it; the domain READMEs below say what each one owns.

**`PWUsageCore` by default.** Value types, wire contracts and their validation, and pure calculations go
in `Packages/PWUsageCore/Sources/PWUsageCore/<Domain>/`, with tests in
`Packages/PWUsageCore/Tests/PWUsageCoreTests/<Domain>/`. Its tests run on a Mac in seconds.

**Portable presentation** lives under `Packages/PWUsageCore/Sources/PWUsagePresentation/`.
The app compiles those files directly. A separate SwiftPM target runs the same code on macOS
without linking the app or adding presentation dependencies to the core library. Use this for
copy, formatting, geometry and deterministic state transitions. The widget also compiles
`AppEnvironment/`, `SharedText/` and `BatteryHold/Activity/`. Keep ActivityKit conformance and file access in
`Shared/BatteryHold/` so the same payload and display rules can run on macOS.
Put tests under `Tests/PWUsageCoreTests/Presentation/` and import `PWUsagePresentation` with
`@testable`. Keep UI and session integration assertions in the simulator suite.

The widget also uses `EnergyTiles/` for the daily totals shared with Home.

Presentation state may use Observation with injected inputs. For example, the EV Calendar link
checker accepts a feed reader so the app owns network access and native tests control responses.

**Site energy history** is an internal app module in `Packages/PWUsageCore/Sources/PWUsageHistory`.
It owns the shared archive, sync ordering and year-file imports. XcodeGen compiles the sources
directly into the app. SwiftPM compiles them as a separate testable target depending only on
`PWUsageCore`, so the store can stay internal. Account invalidation and transport stay in the app.

**The app keeps** what needs the app:

- views, framework-specific presentation and accessibility modifiers;
- `@MainActor` and observable state, coordinators and stores;
- persistence that needs the app (app-group containers, file protection) and API transport;
- anything that imports UIKit, SwiftUI, ActivityKit, WidgetKit or another platform framework;
- bundled resources, which core code reads from `Bundle.main`.

**Split mixed code.** Put the rule in core with plain inputs and keep a thin app wrapper that supplies
state or copy: `SmartShiftPresentation.evaluate` passes its forecast note to `SmartShiftEvaluator`, and
`FullHistoryPresentation` turns the package's `HistoryAccess` into the Full History words. The package's
[conventions](Packages/PWUsageCore/README.md#conventions) cover public API, `Sendable` and initializers.

| Core domain | Owns |
| --- | --- |
| [`Accounts`](Packages/PWUsageCore/Sources/PWUsageCore/Accounts/README.md) | Sign-in gate from `/api/auth/status`, one-time email code, WebAuthn JSON for passkeys |
| [`BatteryHold`](Packages/PWUsageCore/Sources/PWUsageCore/BatteryHold/README.md) | Battery Saver wire models, commands, reserve plan |
| [`BillPricing`](Packages/PWUsageCore/Sources/PWUsageCore/BillPricing/README.md) | Bill outlook, rate plan editing, tariff storage and network contracts |
| [`PWUsageBilling`](Packages/PWUsageCore/Sources/PWUsageBilling/README.md) | Billing cycles, energy flow days, tariff models, pricing and rate resolution |
| [`DayChart`](Packages/PWUsageCore/Sources/PWUsageCore/DayChart/README.md) | Live and widget sparkline integration |
| [`PWUsageDayChart`](Packages/PWUsageCore/Sources/PWUsageDayChart/README.md) | Day navigation, scoped history cache, screen state, chart display, sparklines, forecast, totals and gestures |
| [`EvCalendar`](Packages/PWUsageCore/Sources/PWUsageCore/EvCalendar/README.md) | EV calendar contracts, efficiency unit conversion, local charge-nudge planner |
| [`LoadTiming`](Packages/PWUsageCore/Sources/PWUsageCore/LoadTiming/README.md) | Smart Shift storage, sync, active projection and diagnostics |
| [`PWUsageSmartShift`](Packages/PWUsageCore/Sources/PWUsageSmartShift/README.md) | Job rules, charging, tariff timelines, projection choice and estimator |
| [`Savings`](Packages/PWUsageCore/Sources/PWUsageCore/Savings/README.md) | System cost editing, history preferences and the Solar Health adapter |
| [`PWUsageSavings`](Packages/PWUsageCore/Sources/PWUsageSavings/README.md) | Savings reports, scenario flows, rate growth and payback |
| [`SharedModels`](Packages/PWUsageCore/Sources/PWUsageCore/SharedModels/README.md) | Live dashboard and other cross-domain contracts, widget snapshot |
| [`SiteCountry`](Packages/PWUsageCore/Sources/PWUsageCore/SiteCountry/README.md) | Site country from the saved home location |
| [`SolarForecast`](Packages/PWUsageCore/Sources/PWUsageCore/SolarForecast/README.md) | Solar forecast providers, service, cache and history |
| [`PWUsageSolarForecast`](Packages/PWUsageCore/Sources/PWUsageSolarForecast/README.md) | Portable forecast intervals, weather conversion and correction |
| [`SolarHealth`](Packages/PWUsageCore/Sources/PWUsageCore/SolarHealth/README.md) | Health cache, manual layout editing and comparison |
| [`SolarLayout`](Packages/PWUsageCore/Sources/PWUsageCore/SolarLayout/README.md) | Layout record, onboarding checkpoints, server wire types and row mapping |
| [`PWUsageSolarLayout`](Packages/PWUsageCore/Sources/PWUsageSolarLayout/README.md) | Portable detector, layout models and rules shared by Swift and the web Wasm bridge |
| [`PWUsageCalendar`](Packages/PWUsageCore/Sources/PWUsageCalendar/) | Site time zones, calendar arithmetic and local dates shared with billing |
| [`PWUsageSolarHealth`](Packages/PWUsageCore/Sources/PWUsageSolarHealth/README.md) | Portable manual layout model, health pass, scoring and classification |

## Ownership
- A file belongs to the feature whose screen or lifecycle consumes it.
- Cross-target code lives in `Shared`.
- Keep EV Calendar implementation in its feature folder. Home owns site selection, access checks
  and location saves. It supplies the current session to `EvCalendarModel`. Smart Shift and Bill
  compose their own screens from the feature's observable state.
- Other features keep their coordinators, stores and actors in `State`.
- A declaration belongs in one place; access-level changes are only to promote `private`/`fileprivate` to `internal` for cross-file extensions.

## Dynamic entry points (retained)
- `@main` app entry points, `WidgetBundle`, `Widget`, `ControlWidget`, `AppIntent`, `ActivityAttributes`/Live Activities
- `UIViewControllerRepresentable` delegates
- `#Preview`
- Codable synthesized members
- Protocol witnesses and test doubles

## Dependency checks

The [SwiftLint rules](../../.swiftlint.yml) reject UI framework and ActivityKit imports in package sources
and direct URL session or request use in presentation. In `PWUsage/Views` and feature files
ending in View, Sheet, Card, Row, Screen, List, Section, Banner or Marker (including plurals
and extension files), they also flag direct network access, JSON codecs,
file reads through `Data(contentsOf:)` and formatter construction. Dashboard preview fixtures
serialize sample timestamps separately from production display formatting.

These checks catch common dependencies by name. Review new calculations and state transitions
for placement using [Where code goes](#where-code-goes). Run `./test-architecture-lint.sh`
from this directory after changing the rules. The existing Mac lint job runs these fixtures.

## Budgets (SwiftLint)
- Line length: 120
- File length: 400 warning / 500 error
- Type body length: 350 warning / 450 error
- Function body length: 50 warning / 100 error
- Cyclomatic complexity: 10 warning / 20 error
- Nesting: type 1 / function 2
- Large tuple: 2 warning / 3 error
- Function parameter count: 5 warning / 8 error

## Commands
- Generate project: `cd cmd/ios-app && xcodegen generate`
- Build: `cd cmd/ios-app && xcodebuild -project PWUsage.xcodeproj -scheme PWUsage -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build`
- Core package tests (macOS): `cd cmd/ios-app && ./run-core-tests.sh` (`--debug`, `--full`, `--filter <pattern>`)
- Simulator tests: `cd cmd/ios-app && ./run-tests.sh` (or `./run-tests.sh <Suite>`)
- Format + lint: `./cmd/ios-app/lint.sh` (add `--fix` to apply SwiftFormat first)
- Format only: `swiftformat cmd/ios-app --config .swiftformat` or `./cmd/ios-app/format.sh`
- Lint only: `swiftlint lint cmd/ios-app --strict --no-cache`
- Dead code scan: `cd cmd/ios-app && ./periphery.sh`

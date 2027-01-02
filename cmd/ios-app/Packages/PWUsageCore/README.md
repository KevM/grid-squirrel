# PWUsageCore

The pure-Foundation half of the iOS app: value types, wire contracts and their validation, and the
calculations behind them. It builds for iOS and macOS, so its tests run natively on a Mac with no
simulator (`./cmd/ios-app/run-core-tests.sh`). The app and the widget both link it.

Where a new type goes is decided in [`ARCHITECTURE.md`](../../ARCHITECTURE.md#where-code-goes). Each
domain folder under `Sources/PWUsageCore/` has a README that says what it owns and where its app half
lives. A new domain folder gets one too, listed in the target's `exclude` in `Package.swift` so
SwiftPM does not warn about it.

## Portable tests on Linux and Apple

Core re-exports portable models to the app and widget. Apple builds retain networking,
CryptoKit caches and integration tests.

On ready PRs [portable-test-scope.sh](../../portable-test-scope.sh) selects the affected suites.
Source changes also run downstream tests. Test and fixture changes run their owning suite.

| Source target | Additional suites |
| --- | --- |
| [Battery Saver](Sources/PWUsageCore/BatteryHold/README.md) | None |
| [Calendar](Sources/PWUsageCalendar/README.md) | All |
| [Layout](Sources/PWUsageSolarLayout/README.md) | Health, Forecast, Smart Shift, Day Chart |
| [Forecast](Sources/PWUsageSolarForecast/README.md) | Smart Shift, Day Chart |
| [Billing](Sources/PWUsageBilling/README.md) | Savings, Day Chart |
| [Smart Shift](Sources/PWUsageSmartShift/README.md) | Day Chart |
| [Health](Sources/PWUsageSolarHealth/README.md), [Savings](Sources/PWUsageSavings/README.md), [Day Chart](Sources/PWUsageDayChart/README.md) | None |

Package and workflow changes run all suites.
Unrelated changes skip the Linux build. A nonempty PR confined to these portable sources,
tests and fixtures skips both Mac jobs, including their lint and integration steps. Mixed PRs,
shared Apple test support, package settings and unknown paths retain both Mac jobs. Update the selector and [its tests](../../test-portable-test-scope.sh)
when changing dependencies. Main and manual runs exercise all suites on Linux and macOS.

Run `PWUSAGE_SOLAR_SLOW_PARITY=1 swift test -c release` here on Linux. Set
`PWUSAGE_PORTABLE_SCOPE` to a comma-separated subset of `layout,health,forecast,billing,savings,shift,day,battery` for a narrower run.

## Energy history on macOS

[PWUsageHistory](Sources/PWUsageHistory/) is an internal SwiftPM target for the app's energy
archive, sync code and saved EV charging plans. It depends only on PWUsageCore. The app compiles these same sources
directly. [History tests](Tests/PWUsageCoreTests/History/) can exercise internal queue tokens,
migration and year files without exposing those details to the core library’s clients.
On iOS, EV plans use complete file protection. Energy history uses protection until first unlock. On both platforms they are atomic.

## App presentation on macOS

`Sources/PWUsagePresentation` is a separate target depending on `PWUsageCore`. It has no library
product. XcodeGen includes the same Swift files in the app and the `SharedText`
and `BatteryHold/Activity` folders in the widget.
This keeps display policy and wording out of the core library. Keep the target free of UI frameworks,
app services and storage. No conditional imports or simulator copies are needed.

Tests in `Tests/PWUsageCoreTests/Presentation/` share the core fixtures and run with
`./run-core-tests.sh`. Split mixed suites at the framework boundary. For example, test rate offer
eligibility here and exercise the sheet route in `PWUsageTests`.
[Solar setup tests](Tests/PWUsageCoreTests/Presentation/SolarSystem/) exercise the server cache,
progress and reveal. [Full History tests](Tests/PWUsageCoreTests/Presentation/Savings/) exercise
polling, opt-in and notices. Both use shared API fixtures. The app suite checks the background
task identifiers in the built app and integration with the active account.

[Account tests](Tests/PWUsageCoreTests/Presentation/Accounts/) exercise sign-in and settings with
injected clients. The app tests cover preference storage, HTTP requests and SwiftUI layout.

[EV Calendar presentation](Sources/PWUsagePresentation/EvCalendar/) includes the observable link
checker. Its feed reader is injected, so [native tests](Tests/PWUsageCoreTests/Presentation/EvCalendar/)
exercise the same state transitions as the app while the URL session stays in the app.

## Conventions

- **Public API is what the app uses.** Mark a type and the members the app reads, calls or builds
  `public`; leave helpers `internal` or `private`. Tests use `@testable import PWUsageCore`.
- **Say `Sendable` explicitly.** A struct is only implicitly `Sendable` inside its own module, so a
  public value type that crosses actors in the app needs the conformance written out.
- **Write the initializer.** Swift's memberwise initializer is never public. When the app, a preview
  or a fixture builds a type, add a `public init` that keeps the same labels and defaults.
- **Copy stays in the app.** When a rule needs user-facing text (a note, a label), take it as a
  parameter or closure, as `SmartShiftEvaluator` does with its forecast note.
- **Platform code stays in the app.** No UIKit, SwiftUI, ActivityKit, WidgetKit, CloudKit, app-group
  containers or `@MainActor` state here. Guard any iOS-only Foundation API with `#if os(iOS)`.
- **Resources stay in the app bundle.** The package declares none, so the widget never carries them.
  Code reads them from `Bundle.main`; tests read the repo copy by path (see
  `Tests/PWUsageCoreTests/Support/CountryBoundariesFixture.swift`).

## Tests

- Tests mirror the source folders: `Tests/PWUsageCoreTests/<Domain>/`.
- JSON fixtures live in `Tests/PWUsageCoreTests/Fixtures/` and load through `Bundle.module`.
- Both test targets use [the same bounded waits](Tests/PWUsageCoreTests/Support/TestWaits.swift).
  Their timeout and invariant tests run in the package.
- Swift fixtures shared with the simulator suite live in `Tests/PWUsageCoreTests/Support/` and are
  also listed under `PWUsageTests` in `cmd/ios-app/project.yml`, so both suites use one copy.
- `./cmd/ios-app/periphery.sh` finds unused code but cannot see these tests, which run through SwiftPM.
  Mark a declaration only they read with `// periphery:ignore - read by <SuiteName>` above it (and
  above its doc comment).
- A test that needs app state, copy or a platform framework stays in `cmd/ios-app/PWUsageTests`. When
  you move logic here, move its pure tests with it and split any suite that mixes both.

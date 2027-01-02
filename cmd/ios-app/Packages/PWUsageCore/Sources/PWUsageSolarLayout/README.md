# PWUsageSolarLayout

Portable solar layout detection, fitting, shading, readiness, layout rules and models.
[Calendar](../PWUsageCalendar/) supplies site time zones. The app and widget access these through PWUsageCore. The web build compiles these
same sources into WebAssembly. Keep storage, networking and Apple-only dependencies in the
[Core integration](../PWUsageCore/SolarLayout/README.md).

[Tests](../../Tests/PWUsageSolarLayoutTests/) share the bundled JSON fixtures with the web tests.
On Linux run `PWUSAGE_SOLAR_SLOW_PARITY=1 swift test -c release` from the package root.

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
core=cmd/ios-app/Packages/PWUsageCore
check() {
    local expected=$1 actual
    shift
    actual=$(printf '%s\n' "$@" | ./solar-test-scope.sh)
    if [[ "$actual" != "$expected" ]]; then
        echo "Expected $expected, got $actual for $*" >&2
        exit 1
    fi
}
check none cmd/ios-app/PWUsage/App.swift "$core/Sources/PWUsageCore/SolarHealth/SolarHealthCache.swift"
check all .github/workflows/ios.yml
check all cmd/ios-app/solar-test-scope.sh
check all "$core/Package.swift"
check all "$core/Sources/PWUsageCalendar/SiteCalendar.swift"
check all "$core/Sources/PWUsageSolarLayout/LayoutFit.swift"
check layout "$core/Tests/PWUsageSolarLayoutTests/Fixtures/day.json"
check health "$core/Sources/PWUsageSolarHealth/SolarHealthPass.swift"
check health "$core/Tests/SolarHealthTestSupport/SyntheticSolarSite.swift"
check health "$core/Tests/PWUsageSolarHealthTests/Fixtures/solar-health-wasm.json"
check layout,health "$core/Tests/PWUsageSolarLayoutTests/Test.swift" "$core/Sources/PWUsageSolarHealth/Fit.swift"
check forecast "$core/Sources/PWUsageSolarForecast/SolarForecast.swift"
check forecast "$core/Tests/PWUsageSolarForecastTests/SolarForecastTests.swift"
check none "$core/Sources/PWUsageCore/SolarForecast/SolarForecastService.swift"
check health,forecast "$core/Sources/PWUsageSolarForecast/OpenMeteoArrayModel.swift" "$core/Sources/PWUsageSolarHealth/Fit.swift"
check layout,forecast "$core/Tests/PWUsageSolarLayoutTests/Test.swift" "$core/Sources/PWUsageSolarForecast/Fit.swift"
check all "$core/Tests/PWUsageSolarLayoutTests/Test.swift" "$core/Tests/PWUsageSolarHealthTests/Test.swift" "$core/Tests/PWUsageSolarForecastTests/Test.swift"

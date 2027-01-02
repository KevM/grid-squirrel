#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
core=cmd/ios-app/Packages/PWUsageCore
check() {
    local expected="scope=$1"$'\n'"portable_only=$2" actual
    shift 2
    actual=$(printf '%s\0' "$@" | ./portable-test-scope.sh)
    if [[ "$actual" != "$expected" ]]; then
        echo "Expected $expected, got $actual for $*" >&2
        exit 1
    fi
}
check none false cmd/ios-app/PWUsage/App.swift "$core/Sources/PWUsageCore/SolarHealth/SolarHealthCache.swift"
check all false .github/workflows/ios.yml
check all false cmd/ios-app/portable-test-scope.sh
check all false "$core/Package.swift"
check all true "$core/Sources/PWUsageCalendar/SiteCalendar.swift"
check layout,health,forecast,shift,day true "$core/Sources/PWUsageSolarLayout/LayoutFit.swift"
check layout true "$core/Tests/PWUsageSolarLayoutTests/Fixtures/day.json"
check health true "$core/Sources/PWUsageSolarHealth/SolarHealthPass.swift"
check health false "$core/Tests/SolarHealthTestSupport/SyntheticSolarSite.swift"
check health true "$core/Tests/PWUsageSolarHealthTests/Fixtures/solar-health-wasm.json"
check layout,health true "$core/Tests/PWUsageSolarLayoutTests/Test.swift" "$core/Sources/PWUsageSolarHealth/Fit.swift"
check forecast,shift,day true "$core/Sources/PWUsageSolarForecast/SolarForecast.swift"
check forecast true "$core/Tests/PWUsageSolarForecastTests/SolarForecastTests.swift"
check none false "$core/Sources/PWUsageCore/SolarForecast/SolarForecastService.swift"
check health,forecast,shift,day true "$core/Sources/PWUsageSolarForecast/OpenMeteoArrayModel.swift" "$core/Sources/PWUsageSolarHealth/Fit.swift"
check layout,forecast,shift,day true "$core/Tests/PWUsageSolarLayoutTests/Test.swift" "$core/Sources/PWUsageSolarForecast/Fit.swift"
check layout,health,forecast true "$core/Tests/PWUsageSolarLayoutTests/Test.swift" "$core/Tests/PWUsageSolarHealthTests/Test.swift" "$core/Tests/PWUsageSolarForecastTests/Test.swift"
check none false
check all false "$core/Sources/PWUsageCalendar/SiteCalendar.swift" cmd/ios-app/project.yml
check health false cmd/ios-app/PWUsage/App.swift "$core/Sources/PWUsageSolarHealth/Fit.swift"
check forecast,shift,day false "$core/Sources/PWUsageSolarForecast/Calc.swift" cmd/next-app/page.ts
check layout false "$core/Tests/PWUsageSolarLayoutTests/Fixture.swift" .swiftlint.yml
check forecast,shift,day false "$core/Sources/PWUsageSolarForecast/Calc.swift" "$core/Sources/NewDomain/A.swift"
check forecast,shift,day true "$core/Sources/PWUsageSolarForecast/"$'a b\nc.swift'
check none false "$core/Sources/PWUsageSolarForecastExtra/Calc.swift"
check billing,savings,day true "$core/Sources/PWUsageBilling/BillingCycle.swift"
check billing true "$core/Tests/PWUsageBillingTests/BillPricingTests.swift"
check forecast,billing,savings,day true "$core/Sources/PWUsageBilling/BillingCycle.swift" "$core/Tests/PWUsageSolarForecastTests/X.swift"
check billing,savings,day false "$core/Sources/PWUsageBilling/BillPricing.swift" "$core/Sources/PWUsageCore/BillPricing/BillPricing+Timeline.swift"
check savings true "$core/Sources/PWUsageSavings/SavingsCalculator.swift"
check savings true "$core/Tests/PWUsageSavingsTests/Fixtures/savings-wasm.json"
check savings false "$core/Tests/SavingsTestSupport/SavingsTestFixtures.swift"
check shift,day true "$core/Sources/PWUsageSmartShift/SmartShiftEvaluation.swift"
check shift true "$core/Tests/PWUsageSmartShiftTests/SmartShiftPropertyTests.swift"
check shift,day false "$core/Sources/PWUsageSmartShift/JobRules.swift" "$core/Sources/PWUsageCore/LoadTiming/LoadProfileStore.swift"
check day true "$core/Sources/PWUsageDayChart/DayChartModel.swift"
check day true "$core/Tests/PWUsageDayChartTests/DayHistoryTests.swift"
check day false "$core/Tests/PWUsageDayChartTests/DayHistoryTests.swift" "$core/Sources/PWUsageCore/DayChart/PowerSparklines.swift"

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
core=cmd/ios-app/Packages/PWUsageCore
check() {
    local expected="scope=$1"$'\n'"portable_only=$2" actual
    expected+=$'\n'"core_mode=$3"
    shift 3
    actual=$(printf '%s\0' "$@" | ./portable-test-scope.sh)
    if [[ "$actual" != "$expected" ]]; then
        echo "Expected $expected, got $actual for $*" >&2
        exit 1
    fi
}
check none false full cmd/ios-app/PWUsage/App.swift "$core/Sources/PWUsageCore/SolarHealth/SolarHealthCache.swift"
check all false full .github/workflows/ios.yml
check all false full cmd/ios-app/portable-test-scope.sh
check all false full "$core/Package.swift"
check battery true debug "$core/Sources/PWUsageCore/BatteryHold/BatteryHold.swift"
check battery true debug "$core/Tests/PWUsageBatterySaverTests/TransitionTests.swift"
check battery false debug "$core/Sources/PWUsageCore/BatteryHold/BatteryHold.swift" "$core/Sources/PWUsageCore/SharedModels/BatteryHoldValidation.swift"
check all true full "$core/Sources/PWUsageCalendar/SiteCalendar.swift"
check layout,health,forecast,shift,day true full "$core/Sources/PWUsageSolarLayout/LayoutFit.swift"
check layout true full "$core/Tests/PWUsageSolarLayoutTests/Fixtures/day.json"
check health true full "$core/Sources/PWUsageSolarHealth/SolarHealthPass.swift"
check health false full "$core/Tests/SolarHealthTestSupport/SyntheticSolarSite.swift"
check health true full "$core/Tests/PWUsageSolarHealthTests/Fixtures/solar-health-wasm.json"
check layout,health true full "$core/Tests/PWUsageSolarLayoutTests/Test.swift" "$core/Sources/PWUsageSolarHealth/Fit.swift"
check forecast,shift,day true debug "$core/Sources/PWUsageSolarForecast/SolarForecast.swift"
check forecast true debug "$core/Tests/PWUsageSolarForecastTests/SolarForecastTests.swift"
check none false debug "$core/Sources/PWUsageCore/SolarForecast/SolarForecastService.swift"
check health,forecast,shift,day true full "$core/Sources/PWUsageSolarForecast/OpenMeteoArrayModel.swift" "$core/Sources/PWUsageSolarHealth/Fit.swift"
check layout,forecast,shift,day true full "$core/Tests/PWUsageSolarLayoutTests/Test.swift" "$core/Sources/PWUsageSolarForecast/Fit.swift"
check layout,health,forecast true full "$core/Tests/PWUsageSolarLayoutTests/Test.swift" "$core/Tests/PWUsageSolarHealthTests/Test.swift" "$core/Tests/PWUsageSolarForecastTests/Test.swift"
check none false full
check all false full "$core/Sources/PWUsageCalendar/SiteCalendar.swift" cmd/ios-app/project.yml
check health false full cmd/ios-app/PWUsage/App.swift "$core/Sources/PWUsageSolarHealth/Fit.swift"
check forecast,shift,day false debug "$core/Sources/PWUsageSolarForecast/Calc.swift" cmd/next-app/page.ts
check layout false full "$core/Tests/PWUsageSolarLayoutTests/Fixture.swift" .swiftlint.yml
check forecast,shift,day false debug "$core/Sources/PWUsageSolarForecast/Calc.swift" "$core/Sources/NewDomain/A.swift"
check forecast,shift,day true debug "$core/Sources/PWUsageSolarForecast/"$'a b\nc.swift'
check none false debug "$core/Sources/PWUsageSolarForecastExtra/Calc.swift"
check billing,savings,day true debug "$core/Sources/PWUsageBilling/BillingCycle.swift"
check billing true debug "$core/Tests/PWUsageBillingTests/BillPricingTests.swift"
check forecast,billing,savings,day true debug "$core/Sources/PWUsageBilling/BillingCycle.swift" "$core/Tests/PWUsageSolarForecastTests/X.swift"
check billing,savings,day false debug "$core/Sources/PWUsageBilling/BillPricing.swift" "$core/Sources/PWUsageCore/BillPricing/BillPricing+Timeline.swift"
check savings true debug "$core/Sources/PWUsageSavings/SavingsCalculator.swift"
check savings true debug "$core/Tests/PWUsageSavingsTests/Fixtures/savings-wasm.json"
check savings false debug "$core/Tests/SavingsTestSupport/SavingsTestFixtures.swift"
check shift,day true debug "$core/Sources/PWUsageSmartShift/SmartShiftEvaluation.swift"
check shift true debug "$core/Tests/PWUsageSmartShiftTests/SmartShiftPropertyTests.swift"
check shift,day false debug "$core/Sources/PWUsageSmartShift/JobRules.swift" "$core/Sources/PWUsageCore/LoadTiming/LoadProfileStore.swift"
check day true debug "$core/Sources/PWUsageDayChart/DayChartModel.swift"
check day true debug "$core/Tests/PWUsageDayChartTests/DayHistoryTests.swift"
check day false debug "$core/Tests/PWUsageDayChartTests/DayHistoryTests.swift" "$core/Sources/PWUsageCore/DayChart/PowerSparklines.swift"
check none false full "$core/Tests/PWUsageCoreTests/SolarHealth/SolarHealthPassCacheTests.swift"
check none false full "$core/Sources/PWUsageCore/SharedModels/SolarForecastSiteScope.swift"
check none false full "$core/Sources/PWUsageCore/SolarLayout/Model.swift"
check none false full cmd/ios-app/run-core-tests.sh
check none false debug cmd/ios-app/PWUsage/App.swift
check savings false full "$core/Sources/PWUsageSavings/File.swift" "$core/Sources/PWUsageCore/SolarHealth/SolarHealthCache.swift"

#!/usr/bin/env bash
# Read the entire PR from git diff --no-renames --name-only -z, including both sides of moves.
set -euo pipefail
all=false
core_mode=debug
has_paths=false
billing=false
savings=false
layout=false
health=false
forecast=false
shift=false
day=false
battery=false
portable_only=true
core=cmd/ios-app/Packages/PWUsageCore
while IFS= read -r -d '' path; do
    [[ -n "$path" ]] || continue
    has_paths=true
    case "$path" in
        .github/workflows/ios.yml|cmd/ios-app/*portable-test-scope.sh|"$core"/Package.*)
            all=true
            portable_only=false ;;
        "$core"/Sources/PWUsageCore/BatteryHold/*|"$core"/Tests/PWUsageBatterySaverTests/*)
            battery=true ;;
        "$core"/Sources/PWUsageCalendar/*)
            all=true ;;
        "$core"/Sources/PWUsageSavings/*|"$core"/Tests/PWUsageSavingsTests/*)
            savings=true ;;
        "$core"/Tests/SavingsTestSupport/*)
            savings=true
            portable_only=false ;;
        "$core"/Sources/PWUsageBilling/*)
            billing=true
            savings=true
            day=true ;;
        "$core"/Tests/PWUsageBillingTests/*)
            billing=true ;;
        "$core"/Sources/PWUsageSolarLayout/*)
            layout=true
            health=true
            forecast=true
            shift=true
            day=true ;;
        "$core"/Tests/PWUsageSolarLayoutTests/*)
            layout=true ;;
        "$core"/Sources/PWUsageSolarHealth/*|"$core"/Tests/PWUsageSolarHealthTests/*)
            health=true ;;
        "$core"/Tests/SolarHealthTestSupport/*)
            # Shared with Apple cache and backtest suites.
            health=true
            portable_only=false ;;
        "$core"/Sources/PWUsageDayChart/*|"$core"/Tests/PWUsageDayChartTests/*)
            day=true ;;
        "$core"/Sources/PWUsageSmartShift/*)
            shift=true
            day=true ;;
        "$core"/Tests/PWUsageSmartShiftTests/*)
            shift=true ;;
        "$core"/Sources/PWUsageSolarForecast/*)
            forecast=true
            shift=true
            day=true ;;
        "$core"/Tests/PWUsageSolarForecastTests/*)
            forecast=true ;;
        "$core"/Sources/PWUsageCore/SolarHealth/*|"$core"/Sources/PWUsageCore/SolarLayout/*|\
        "$core"/Sources/PWUsageCore/SharedModels/SolarForecastSiteScope.swift|\
        "$core"/Tests/PWUsageCoreTests/SolarHealth/*|"$core"/Tests/PWUsageCoreTests/SolarLayout/*|\
        cmd/ios-app/*run-core-tests.sh)
            core_mode=full
            portable_only=false ;;
        *) portable_only=false ;;
    esac
done

suites=()
if $layout; then suites+=(layout); fi
if $health; then suites+=(health); fi
if $forecast; then suites+=(forecast); fi
if $billing; then suites+=(billing); fi
if $savings; then suites+=(savings); fi
if $shift; then suites+=(shift); fi
if $day; then suites+=(day); fi
if $battery; then suites+=(battery); fi
if $all; then
    scope=all
elif ((${#suites[@]} == 0)); then
    scope=none
    portable_only=false
else
    IFS=,
    scope="${suites[*]}"
fi
# A mixed PR can touch the portable fit or its shared fixtures alongside Apple code.
if $all || $health || $layout || ! $has_paths; then
    core_mode=full
fi
printf 'scope=%s\nportable_only=%s\ncore_mode=%s\n' "$scope" "$portable_only" "$core_mode"

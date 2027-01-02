#!/usr/bin/env bash
# Read the entire PR from git diff --no-renames --name-only -z, including both sides of moves.
set -euo pipefail
all=false
billing=false
savings=false
layout=false
health=false
forecast=false
shift=false
day=false
portable_only=true
core=cmd/ios-app/Packages/PWUsageCore
while IFS= read -r -d '' path; do
    case "$path" in
        .github/workflows/ios.yml|cmd/ios-app/*portable-test-scope.sh|"$core"/Package.*)
            all=true
            portable_only=false ;;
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
if $all; then
    scope=all
elif ((${#suites[@]} == 0)); then
    scope=none
    portable_only=false
else
    IFS=,
    scope="${suites[*]}"
fi
printf 'scope=%s\nportable_only=%s\n' "$scope" "$portable_only"

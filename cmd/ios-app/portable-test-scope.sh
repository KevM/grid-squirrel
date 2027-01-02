#!/usr/bin/env bash
# Read the entire PR from git diff --no-renames --name-only -z, including both sides of moves.
set -euo pipefail
layout=false
health=false
forecast=false
portable_only=true
core=cmd/ios-app/Packages/PWUsageCore
while IFS= read -r -d '' path; do
    case "$path" in
        .github/workflows/ios.yml|cmd/ios-app/*portable-test-scope.sh|"$core"/Package.*)
            layout=true
            health=true
            forecast=true
            portable_only=false ;;
        "$core"/Sources/PWUsageCalendar/*|"$core"/Sources/PWUsageSolarLayout/*)
            layout=true
            health=true
            forecast=true ;;
        "$core"/Tests/PWUsageSolarLayoutTests/*)
            layout=true ;;
        "$core"/Sources/PWUsageSolarHealth/*|"$core"/Tests/PWUsageSolarHealthTests/*)
            health=true ;;
        "$core"/Tests/SolarHealthTestSupport/*)
            # Shared with Apple cache and backtest suites.
            health=true
            portable_only=false ;;
        "$core"/Sources/PWUsageSolarForecast/*|"$core"/Tests/PWUsageSolarForecastTests/*)
            forecast=true ;;
        *) portable_only=false ;;
    esac
done

suites=()
if $layout; then suites+=(layout); fi
if $health; then suites+=(health); fi
if $forecast; then suites+=(forecast); fi
case ${#suites[@]} in
    0) scope=none; portable_only=false ;;
    3) scope=all ;;
    *) IFS=,; scope="${suites[*]}" ;;
esac
printf 'scope=%s\nportable_only=%s\n' "$scope" "$portable_only"

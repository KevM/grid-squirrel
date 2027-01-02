#!/usr/bin/env bash
# Read repository-relative paths from git diff --name-only --no-renames.
# Health and Forecast independently consume Layout and its site calendar.
set -euo pipefail
layout=false
health=false
forecast=false
core=cmd/ios-app/Packages/PWUsageCore
while IFS= read -r path; do
    case "$path" in
        .github/workflows/ios.yml|cmd/ios-app/*solar-test-scope.sh|"$core"/Package.*|\
        "$core"/Sources/PWUsageCalendar/*|"$core"/Sources/PWUsageSolarLayout/*)
            layout=true
            health=true
            forecast=true ;;
        "$core"/Tests/PWUsageSolarLayoutTests/*)
            layout=true ;;
        "$core"/Sources/PWUsageSolarHealth/*|"$core"/Tests/PWUsageSolarHealthTests/*|\
        "$core"/Tests/SolarHealthTestSupport/*)
            health=true ;;
        "$core"/Sources/PWUsageSolarForecast/*|"$core"/Tests/PWUsageSolarForecastTests/*)
            forecast=true ;;
    esac
done

suites=()
if $layout; then suites+=(layout); fi
if $health; then suites+=(health); fi
if $forecast; then suites+=(forecast); fi
case ${#suites[@]} in
    0) echo none ;;
    3) echo all ;;
    *) IFS=,; echo "${suites[*]}" ;;
esac

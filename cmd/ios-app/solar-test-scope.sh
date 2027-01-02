#!/usr/bin/env bash
# Read repository-relative paths from git diff --name-only --no-renames.
# Health consumes Layout, and both use the site calendar.
set -euo pipefail
layout=false
health=false
core=cmd/ios-app/Packages/PWUsageCore
while IFS= read -r path; do
    case "$path" in
        .github/workflows/ios.yml|cmd/ios-app/*solar-test-scope.sh|"$core"/Package.*|\
        "$core"/Sources/PWUsageCalendar/*|"$core"/Sources/PWUsageSolarLayout/*)
            layout=true
            health=true ;;
        "$core"/Tests/PWUsageSolarLayoutTests/*)
            layout=true ;;
        "$core"/Sources/PWUsageSolarHealth/*|"$core"/Tests/PWUsageSolarHealthTests/*|\
        "$core"/Tests/SolarHealthTestSupport/*)
            health=true ;;
    esac
done
if $layout && $health; then echo all
elif $layout; then echo layout
elif $health; then echo health
else echo none
fi

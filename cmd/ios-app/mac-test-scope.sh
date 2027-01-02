#!/usr/bin/env bash
# Read both sides of moves from git diff --no-renames --name-only -z.
# The portable selector independently handles PRs that need neither Mac job.
set -euo pipefail
app=cmd/ios-app
tests=$app/Packages/PWUsageCore/Tests/PWUsageCoreTests
scope=
while IFS= read -r -d '' path; do
    case "$path" in
        # CountryBoundariesFixture reads the app resource directly. XcodeGen
        # includes package test helpers and fixtures in the simulator target.
        "$app"/PWUsage/Resources/country-boundaries.bin|"$tests"/Support/*|"$tests"/Fixtures/*)
            scope=both
            break ;;
        "$app"/PWUsage/*|"$app"/PWUsageTests/*|"$app"/PWUsageWidgets/*|"$app"/Shared/*)
            job=simulator ;;
        "$tests"/*)
            job=core ;;
        *)
            scope=both
            break ;;
    esac
    if [[ -n "$scope" && "$scope" != "$job" ]]; then
        scope=both
        break
    fi
    scope=$job
done
printf '%s\n' "${scope:-both}"

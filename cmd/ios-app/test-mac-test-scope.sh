#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
app=cmd/ios-app
core=$app/Packages/PWUsageCore
tests=$core/Tests/PWUsageCoreTests

check() {
    local expected=$1 actual
    shift
    actual=$(printf '%s\0' "$@" | ./mac-test-scope.sh)
    if [[ "$actual" != "$expected" ]]; then
        echo "Expected $expected, got $actual for $*" >&2
        exit 1
    fi
}

check simulator "$app/PWUsage/Views/Home.swift" "$app/PWUsageTests/HomeTests.swift"
check simulator "$app/PWUsageWidgets/Tile.swift" "$app/Shared/File.swift"
check simulator "$app/PWUsage/"$'a b\nc.swift'
check core "$tests/BillPricing/Test.swift" "$tests/SolarHealth/Test.swift"
check both "$app/PWUsage/Resources/country-boundaries.bin"
check both "$tests/Support/TestWaits.swift"
check both "$tests/Fixtures/server-solar-system.json"
check both "$tests/Home/Test.swift" "$app/PWUsageTests/HomeTests.swift"
check both "$app/PWUsage/App.swift" "$core/Sources/PWUsageCore/SharedModels/Model.swift"
check both "$tests/Home/Test.swift" "$app/project.yml"
check both "$tests/Home/Test.swift" "$core/Package.swift"
check both "$app/PWUsage/App.swift" "$core/Sources/PWUsageBilling/BillPricing.swift"
check both "$app/PWUsage/App.swift" cmd/next-app/page.ts
check both "$core/Tests/PWUsageCoreTestsExtra/Test.swift"
check both "$app/PWUsageExtra/App.swift"
check both "$core/Tests/SolarHealthTestSupport/SyntheticSolarSite.swift"
check both

# A new Xcode reference outside the shared folders must also retain simulator coverage.
while IFS= read -r path; do
    check both "$app/$path"
done < <(sed -n 's|^[[:space:]]*- path: \(Packages/PWUsageCore/Tests/.*\)$|\1|p' project.yml)

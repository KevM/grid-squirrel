#!/usr/bin/env bash
# Check the CI split without building the package or starting a simulator.
set -euo pipefail
cd "$(dirname "$0")"
sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
export PATH="$sandbox:$PATH" PWUSAGE_ISOLATE_SOLAR=1
unset PWUSAGE_SOLAR_SLOW_PARITY PWUSAGE_PORTABLE_TESTS_ON_LINUX
cat >"$sandbox/swift" <<'STUB'
#!/usr/bin/env bash
echo "${PWUSAGE_SOLAR_SLOW_PARITY:-0} $*"
exit "${STUB_EXIT:-0}"
STUB
chmod +x "$sandbox/swift"

check_split() {
    local mode=$1 config=$2 parity=$3
    local prefix="$parity test --package-path Packages/PWUsageCore -c $config"
    if [[ "${PWUSAGE_PORTABLE_TESTS_ON_LINUX:-}" == 1 ]]; then
        prefix+=' --skip PWUsage(BatterySaver|Billing|DayChart|Savings|SmartShift|SolarLayout|SolarHealth|SolarForecast)Tests\.'
    fi
    ./run-core-tests.sh "$mode" >"$sandbox/actual"
    diff -u - "$sandbox/actual" <<EXPECTED
$prefix --skip SolarLayout|SolarHealth
$prefix --skip-build --filter SolarLayout|SolarHealth
EXPECTED
}

check_split --debug debug 0
check_split --full release 1
# On PRs, exclude only the Linux test modules from both macOS passes.
PWUSAGE_PORTABLE_TESTS_ON_LINUX=1 check_split --debug debug 0
PWUSAGE_PORTABLE_TESTS_ON_LINUX=1 check_split --full release 1
[[ "$(./run-core-tests.sh --filter UtilityPickerModelTests)" == \
    "0 test --package-path Packages/PWUsageCore -c release --filter UtilityPickerModelTests" ]]
STUB_EXIT=42 ./run-core-tests.sh --debug >"$sandbox/failed" && exit 1
[[ $? == 42 && $(wc -l <"$sandbox/failed") -eq 1 ]]
echo "Core runner checks passed"

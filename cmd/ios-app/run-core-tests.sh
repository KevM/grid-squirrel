#!/usr/bin/env bash
# Usage: ./run-core-tests.sh [--debug | --release | --full] [--filter <pattern>] [extra swift test args...]
#   (no flag)  Optimized (-c release) build, runs all default PWUsageCoreTests natively on macOS.
#   --debug    Unoptimized (-c debug) build.
#   --release  Explicit optimized (-c release) build (same as default).
#   --full     Optimized (-c release) build with PWUSAGE_SOLAR_SLOW_PARITY=1 enabled.
set -euo pipefail

cd "$(dirname "$0")"

config="release"
slow_parity="${PWUSAGE_SOLAR_SLOW_PARITY:-}"
extra_args=()

while (($# > 0)); do
    case "$1" in
        --debug)
            config="debug"
            shift
            ;;
        --release)
            config="release"
            shift
            ;;
        --full)
            config="release"
            slow_parity="1"
            shift
            ;;
        *)
            extra_args+=("$1")
            shift
            ;;
    esac
done

cmd=(swift test --package-path Packages/PWUsageCore -c "$config")
# Keep integration, provider and cache tests on Apple platforms.
if [[ "${PWUSAGE_PORTABLE_TESTS_ON_LINUX:-}" == 1 ]]; then
    cmd+=(--skip 'PWUsage(BatterySaver|Billing|DayChart|Savings|SmartShift|SolarLayout|SolarHealth|SolarForecast)Tests\.')
fi
if ((${#extra_args[@]} > 0)); then
    cmd+=("${extra_args[@]}")
fi

if [[ "$slow_parity" == "1" ]]; then
    export PWUSAGE_SOLAR_SLOW_PARITY=1
fi

# CPU-heavy solar fixtures can starve async presentation tests on hosted Macs.
# Use complementary filters on one build. Keep explicit local selections intact.
if [[ "${PWUSAGE_ISOLATE_SOLAR:-}" == 1 && ${#extra_args[@]} == 0 ]]; then
    solar='SolarLayout|SolarHealth'
    "${cmd[@]}" --skip "$solar"
    "${cmd[@]}" --skip-build --filter "$solar"
else
    "${cmd[@]}"
fi

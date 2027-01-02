#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
# Runs against real git, before the fake git below goes on PATH.
"$script_dir/test-restore-git-mtimes.sh"
fixture_dir="$(mktemp -d)"
trap 'rm -rf "$fixture_dir"' EXIT
mkdir -p "$fixture_dir/bin"

# Observe termination directly. Runner setup and scheduling are outside the
# supervisor's timeout and can take longer than the deadline under CI load.
cat > "$fixture_dir/bin/fake-hang" <<'EOF'
#!/usr/bin/env bash
marker="$PWUSAGE_TEST_CALLS.$1"
trap 'touch "$marker.stopped"; exit 143' TERM
echo $$ > "$marker.pid"
sleep 30 &
wait "$!"
EOF
cat > "$fixture_dir/bin/xcodegen" <<'EOF'
#!/usr/bin/env bash
echo generated >> "$PWUSAGE_TEST_CALLS"
EOF
cat > "$fixture_dir/bin/xcrun" <<'EOF'
#!/usr/bin/env bash
if [[ "$1 $2" == 'simctl bootstatus' ]]; then
  echo "boot:$3 $4" >> "$PWUSAGE_TEST_CALLS"
  [[ "${PWUSAGE_TEST_BOOT_HANG:-0}" == 1 ]] && exec fake-hang boot
  [[ "${PWUSAGE_TEST_SLOW_BOOT:-0}" == 1 ]] && sleep 4
  [[ "${PWUSAGE_TEST_BOOT_FAIL:-0}" == 1 ]] && exit 3
  exit 0
fi
if [[ "$1 $2 $3" == 'xcresulttool get log' ]]; then
  [[ "${PWUSAGE_TEST_LOG_FAIL:-0}" != 1 ]] || exit 1
  if [[ "${PWUSAGE_TEST_BUNDLE:-0}" == 1 ]]; then
    [[ "${*: -1}" == */TestResults.xcresult && -d "${*: -1}" ]] || exit 1
  fi
  cat <<'JSON'
{"startTime":101,"subsections":[
  {"title":"Launch actions","subsections":[
    {"title":"Installing built products","startTime":102,"duration":2},
    {"title":"Launching PWUsageTests","startTime":104,"duration":40}]},
  {"title":"Run test suite All tests","startTime":109},
  {"title":"Collecting diagnostics","startTime":145,"duration":3}]}
JSON
  exit 0
fi
if [[ "$1" == xcresulttool ]]; then
  printf '{"totalTestCount":%s,"passedTests":%s,"failedTests":0,"skippedTests":0,"expectedFailures":0}\n' \
    "${PWUSAGE_TEST_EXECUTED:-5}" "${PWUSAGE_TEST_EXECUTED:-5}"
  exit 0
fi
if [[ -n "${PWUSAGE_TEST_DEVICES:-}" ]]; then
  printf '%s\n' "$PWUSAGE_TEST_DEVICES"
  exit 0
fi
# A booted device below the iOS 18 deployment target, an iPad and a non-iOS
# runtime must never win over an iPhone on the newest eligible runtime.
cat <<'JSON'
{"devices":{
  "com.apple.CoreSimulator.SimRuntime.iOS-17-5":[{"name":"iPhone 15","udid":"OLD-UDID","state":"Booted","isAvailable":true}],
  "com.apple.CoreSimulator.SimRuntime.iOS-18-0":[{"name":"iPhone 16","udid":"MID-UDID","state":"Booted","isAvailable":true}],
  "com.apple.CoreSimulator.SimRuntime.iOS-27-0":[{"name":"iPad Pro","udid":"IPAD-UDID","state":"Booted","isAvailable":true},
    {"name":"iPhone 17","udid":"TEST-UDID","state":"Shutdown","isAvailable":true}],
  "com.apple.CoreSimulator.SimRuntime.watchOS-27-0":[{"name":"iPhone-named watch","udid":"WATCH-UDID","state":"Booted","isAvailable":true}]}}
JSON
EOF
cat > "$fixture_dir/bin/xcodebuild" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$PWUSAGE_TEST_ARGS"
echo "xcodebuild:${*: -1}" >> "$PWUSAGE_TEST_CALLS"
echo "env:TEST_RUNNER_PWUSAGE_SOLAR_SLOW_PARITY=${TEST_RUNNER_PWUSAGE_SOLAR_SLOW_PARITY:-}" >> "$PWUSAGE_TEST_ARGS"
if [[ "${PWUSAGE_TEST_HANG:-0}" == 1 ]]; then
  exec fake-hang build
fi
if [[ "${PWUSAGE_TEST_BUILD_FAIL:-0}" == 1 && "${*: -1}" == build-for-testing ]]; then
  if [[ "${PWUSAGE_TEST_BOOT_HANG:-0}" == 1 ]]; then
    # Exercise cancellation only after the boot fixture has installed its trap.
    for ((i=0; i<200; i++)); do
      [[ -s "$PWUSAGE_TEST_CALLS.boot.pid" ]] && break
      sleep 0.05
    done
    [[ -s "$PWUSAGE_TEST_CALLS.boot.pid" ]] || { echo 'Boot fixture not ready' >&2; exit 1; }
  fi
  echo 'BUILD FAILED'
  exit 65
fi
if [[ "${*: -1}" == build-for-testing ]]; then
  cp "$PWUSAGE_TEST_ARGS" "$PWUSAGE_TEST_ARGS.build"
  while [[ $# -gt 0 && "$1" != -derivedDataPath ]]; do shift; done
  [[ -n "$2" ]] || { echo "Missing -derivedDataPath" >&2; exit 1; }
  products="$2/Build/Products"
  mkdir -p "$products"
  if [[ "${PWUSAGE_TEST_MANIFEST:-}" != missing ]]; then
    touch "$products/PWUsage_iphonesimulator27.0-arm64.xctestrun"
  fi
  if [[ "${PWUSAGE_TEST_MANIFEST:-}" == multiple ]]; then
    touch "$products/PWUsage_iphonesimulator27.0-x86_64.xctestrun"
  fi
elif [[ "${*: -1}" == test-without-building && "${PWUSAGE_TEST_BUNDLE:-0}" == 1 ]]; then
  while [[ $# -gt 0 && "$1" != -resultBundlePath ]]; do shift; done
  [[ -n "$2" ]] || exit 1
  mkdir -p "$2" || exit 1
  exit "${PWUSAGE_TEST_STATUS:-0}"
fi
EOF
# Reports PWUSAGE_TEST_CHANGED (newline-separated, repo-relative) as the branch diff;
# PWUSAGE_TEST_NO_BASE=1 makes merge-base fail.
cat > "$fixture_dir/bin/git" <<'EOF'
#!/usr/bin/env bash
case "$1" in
  merge-base) [[ "${PWUSAGE_TEST_NO_BASE:-0}" == 1 ]] && exit 1; echo BASE ;;
  diff)
    [[ "${PWUSAGE_TEST_DIFF_FAIL:-0}" == 1 ]] && exit 1
    [[ -n "${PWUSAGE_TEST_CHANGED:-}" ]] && printf '%s\n' "$PWUSAGE_TEST_CHANGED"
    ;;
esac
exit 0
EOF
chmod +x "$fixture_dir/bin/"*

export PATH="$fixture_dir/bin:$PATH"
# The launcher can stay alive for the entire suite. Count only the part before tests.
export GITHUB_STEP_SUMMARY="$fixture_dir/summary"
python3 "$script_dir/simulator-timings.py" fake.xcresult 100 > "$fixture_dir/timings"
grep -qF 'Time to first suite 9.000s · Pre-action setup 1.000s · Install 2.000s · Host launch before tests 5.000s · Diagnostics 3.000s' "$GITHUB_STEP_SUMMARY"
PWUSAGE_TEST_LOG_FAIL=1 python3 "$script_dir/simulator-timings.py" fake.xcresult 100 2>"$fixture_dir/log-error"
grep -qF 'timings unavailable' "$fixture_dir/log-error"

export PWUSAGE_TEST_CALLS="$fixture_dir/calls"
export PWUSAGE_TEST_ARGS="$fixture_dir/args"
unset PWUSAGE_BOOT_AFTER_BUILD PWUSAGE_PREFER_MINIMUM_IOS PWUSAGE_SIMULATOR_ID PWUSAGE_DERIVED_DATA PWUSAGE_TEST_TIMEOUT_SECONDS PWUSAGE_SIMULATOR_BOOT_TIMEOUT_SECONDS

"$script_dir/run-tests.sh"
grep -qE '^generated$' "$PWUSAGE_TEST_CALLS"
# The tests build first (while the simulator boots), then run from those products.
grep -qE '^test-without-building$' "$PWUSAGE_TEST_ARGS"
grep -qxF -- '-xctestrun' "$PWUSAGE_TEST_ARGS"
if grep -qE '^-(scheme|project|derivedDataPath)$' "$PWUSAGE_TEST_ARGS"; then
  echo 'Test execution reopened the project' >&2
  exit 1
fi
[[ "$(grep -E '^xcodebuild:' "$PWUSAGE_TEST_CALLS" | tail -2 | tr '\n' ' ')" == 'xcodebuild:build-for-testing xcodebuild:test-without-building ' ]] || {
  cat "$PWUSAGE_TEST_CALLS"; echo 'Expected build-for-testing, then test-without-building' >&2; exit 1; }
grep -qE '^id=TEST-UDID$' "$PWUSAGE_TEST_ARGS"
grep -qE '^-parallel-testing-enabled$' "$PWUSAGE_TEST_ARGS"
grep -qE '^-collect-test-diagnostics$' "$PWUSAGE_TEST_ARGS"
grep -qE '^on-failure$' "$PWUSAGE_TEST_ARGS"
grep -qE '^COMPILER_INDEX_STORE_ENABLE=NO$' "$PWUSAGE_TEST_ARGS.build"
grep -qE '^ENABLE_PREVIEWS=NO$' "$PWUSAGE_TEST_ARGS.build"
# The simulator boots alongside the build, with its own limit for a slow boot.
grep -qxF 'boot:TEST-UDID -b' "$PWUSAGE_TEST_CALLS"

# expect_failure <expected-status> <output-pattern> -- <run-tests.sh args...>
expect_failure() {
  local expected="$1" pattern="$2"
  shift 3
  local status
  set +e
  "$script_dir/run-tests.sh" "$@" > "$fixture_dir/output" 2>&1
  status=$?
  set -e
  [[ "$status" == "$expected" ]] || { cat "$fixture_dir/output"; echo "Expected exit $expected, got $status" >&2; exit 1; }
  grep -q "$pattern" "$fixture_dir/output" || { cat "$fixture_dir/output"; echo "Expected output matching: $pattern" >&2; exit 1; }
}

# Exercise timing collection through the runner, including failures in either command.
(
  export PWUSAGE_TEST_BUNDLE=1 GITHUB_STEP_SUMMARY="$fixture_dir/runner-summary"
  "$script_dir/run-tests.sh"
  grep -qF 'Simulator · Time to first suite' "$GITHUB_STEP_SUMMARY"
  PWUSAGE_TEST_LOG_FAIL=1 "$script_dir/run-tests.sh" > "$fixture_dir/log-failure" 2>&1
  grep -qF 'Simulator action timings unavailable' "$fixture_dir/log-failure"
  PWUSAGE_TEST_STATUS=65 expect_failure 65 'Simulator · Time to first suite' --
  PWUSAGE_TEST_STATUS=65 PWUSAGE_TEST_LOG_FAIL=1 expect_failure 65 'Simulator action timings unavailable' --

  # Simulate an uncaught helper failure without touching the real reporter.
  REAL_PYTHON="$(command -v python3)"
  export REAL_PYTHON
  cat > "$fixture_dir/bin/python3" <<'EOF'
#!/usr/bin/env bash
[[ "$1" != ./simulator-timings.py ]] || exit 42
exec "$REAL_PYTHON" "$@"
EOF
  chmod +x "$fixture_dir/bin/python3"
  "$script_dir/run-tests.sh" > "$fixture_dir/helper-failure" 2>&1
  grep -qF 'Simulator timings unavailable' "$fixture_dir/helper-failure"
  PWUSAGE_TEST_STATUS=65 expect_failure 65 'Simulator timings unavailable' --
  rm "$fixture_dir/bin/python3"
)

# With restored products, package resolution and compilation finish before boot.
: > "$PWUSAGE_TEST_CALLS"
# A successful boot can outlast the entire build/test budget.
PWUSAGE_TEST_SLOW_BOOT=1 PWUSAGE_TEST_TIMEOUT_SECONDS=3 PWUSAGE_SIMULATOR_BOOT_TIMEOUT_SECONDS=15 \
  PWUSAGE_BOOT_AFTER_BUILD=1 "$script_dir/run-tests.sh"
[[ "$(grep -E '^(boot|xcodebuild):' "$PWUSAGE_TEST_CALLS" | tr '\n' ' ')" == 'xcodebuild:build-for-testing boot:TEST-UDID -b xcodebuild:test-without-building ' ]] || {
  cat "$PWUSAGE_TEST_CALLS"; echo 'Expected build, boot, then tests' >&2; exit 1; }
: > "$PWUSAGE_TEST_CALLS"
PWUSAGE_BOOT_AFTER_BUILD=1 PWUSAGE_TEST_BUILD_FAIL=1 expect_failure 65 'BUILD FAILED' --
if grep -q '^boot:' "$PWUSAGE_TEST_CALLS"; then
  echo 'Failed cached build started the simulator' >&2
  exit 1
fi

# Simulator selection: newest iOS runtime at or above the deployment target wins,
# preferring an iPhone 18, then a booted device within it.
PWUSAGE_TEST_DEVICES='{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-27-0":[{"name":"iPhone 17","udid":"COLD","state":"Shutdown","isAvailable":true},{"name":"iPhone 17 Pro","udid":"WARM","state":"Booted","isAvailable":true}]}}' \
  "$script_dir/run-tests.sh"
grep -qE '^id=WARM$' "$PWUSAGE_TEST_ARGS"
PWUSAGE_TEST_DEVICES='{"devices":{
  "com.apple.CoreSimulator.SimRuntime.iOS-27-2":[{"name":"iPhone 18","udid":"OLDER-IOS","state":"Booted","isAvailable":true}],
  "com.apple.CoreSimulator.SimRuntime.iOS-27-3":[
    {"name":"iPhone 17","udid":"BOOTED-17","state":"Booted","isAvailable":true},
    {"name":"iPhone 18 Pro","udid":"IPHONE-18","state":"Shutdown","isAvailable":true}]}}' \
  "$script_dir/run-tests.sh"
grep -qE '^id=IPHONE-18$' "$PWUSAGE_TEST_ARGS"
PWUSAGE_TEST_DEVICES='{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-17-5":[{"name":"iPhone 15","udid":"OLD","state":"Booted","isAvailable":true}]}}' \
  expect_failure 2 'iOS 18.0 or newer' --
PWUSAGE_PREFER_MINIMUM_IOS=1 PWUSAGE_TEST_DEVICES='{"devices":{
  "com.apple.CoreSimulator.SimRuntime.iOS-18-5":[{"name":"iPhone 16","udid":"EARLIER","isAvailable":true}],
  "com.apple.CoreSimulator.SimRuntime.iOS-18-6":[
    {"name":"iPhone SE (3rd generation)","udid":"MID-UDID","isAvailable":true},
    {"name":"iPhone 16","udid":"OTHER","isAvailable":true}],
  "com.apple.CoreSimulator.SimRuntime.iOS-26-2":[{"name":"iPhone 17","udid":"LATEST","isAvailable":true}]}}' \
  "$script_dir/run-tests.sh"
grep -qE '^id=MID-UDID$' "$PWUSAGE_TEST_ARGS"
PWUSAGE_PREFER_MINIMUM_IOS=1 PWUSAGE_TEST_DEVICES='{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-2":[{"name":"iPhone 17","udid":"FALLBACK","isAvailable":true}]}}' \
  "$script_dir/run-tests.sh"
grep -qE '^id=FALLBACK$' "$PWUSAGE_TEST_ARGS"
PWUSAGE_SIMULATOR_ID=PINNED "$script_dir/run-tests.sh"
grep -qE '^id=PINNED$' "$PWUSAGE_TEST_ARGS"
grep -qxF 'boot:PINNED -b' "$PWUSAGE_TEST_CALLS"

# A simulator that fails to boot stops the run before any test runs.
: > "$PWUSAGE_TEST_CALLS"
PWUSAGE_TEST_BOOT_FAIL=1 expect_failure 3 'did not boot' --
if grep -qE '^xcodebuild:test-without-building$' "$PWUSAGE_TEST_CALLS"; then
  echo 'Tests ran after the simulator failed to boot' >&2
  exit 1
fi
# A failed build stops the run with the build's status, without running tests.
: > "$PWUSAGE_TEST_CALLS"
PWUSAGE_TEST_BUILD_FAIL=1 expect_failure 65 'BUILD FAILED' --
if grep -qE '^xcodebuild:test-without-building$' "$PWUSAGE_TEST_CALLS"; then
  echo 'Tests ran after the build failed' >&2
  exit 1
fi
# A failed build stops a boot that is still running before the run exits.
assert_stopped() {
  local marker="$PWUSAGE_TEST_CALLS.$1"
  [[ -f "$marker.stopped" ]] || { echo "$1 not stopped by SIGTERM" >&2; exit 1; }
  if kill -0 "$(cat "$marker.pid")" 2> /dev/null; then
    echo "$1 still running" >&2
    exit 1
  fi
  rm -f "$marker.pid" "$marker.stopped"
}
PWUSAGE_TEST_BUILD_FAIL=1 PWUSAGE_TEST_BOOT_HANG=1 expect_failure 65 'BUILD FAILED' --
assert_stopped boot
PWUSAGE_SIMULATOR_BOOT_TIMEOUT_SECONDS=0 expect_failure 2 'PWUSAGE_SIMULATOR_BOOT_TIMEOUT_SECONDS must be' --

# A bare test-target name runs the whole bundle, not an invented suite.
"$script_dir/run-tests.sh" PWUsageTests
grep -qE '^-only-testing:PWUsageTests$' "$PWUSAGE_TEST_ARGS"
if grep -qE 'PWUsageTests/PWUsageTests' "$PWUSAGE_TEST_ARGS"; then
  echo 'Bare PWUsageTests was rewritten into a suite filter' >&2
  exit 1
fi

# A run that executes zero tests (e.g. a misspelled suite) fails even though
# xcodebuild exits 0.
PWUSAGE_TEST_EXECUTED=0 expect_failure 1 'executed 0 tests' -- AppConfigurationTset
PWUSAGE_TEST_EXECUTED=0 expect_failure 1 'executed 0 tests' --

# Missing tools fail fast with an actionable hint instead of a bare 127.
mkdir -p "$fixture_dir/no-xcodegen"
cp "$fixture_dir/bin/xcrun" "$fixture_dir/bin/xcodebuild" "$fixture_dir/no-xcodegen/"
PATH="$fixture_dir/no-xcodegen:/usr/bin:/bin" expect_failure 127 'brew install xcodegen' --

# Test suite filter normalization
"$script_dir/run-tests.sh" AppConfigurationTests
grep -qE '^-only-testing:PWUsageTests/AppConfigurationTests$' "$PWUSAGE_TEST_ARGS"

# Test method filter normalization (appends ())
"$script_dir/run-tests.sh" AppConfigurationTests/defaultsToProductionAPIOrigin
grep -qE '^-only-testing:PWUsageTests/AppConfigurationTests/defaultsToProductionAPIOrigin\(\)$' "$PWUSAGE_TEST_ARGS"

# Test full method filter preservation
"$script_dir/run-tests.sh" "PWUsageTests/AppConfigurationTests/defaultsToProductionAPIOrigin()"
grep -qE '^-only-testing:PWUsageTests/AppConfigurationTests/defaultsToProductionAPIOrigin\(\)$' "$PWUSAGE_TEST_ARGS"

# Test explicit flag passthrough
"$script_dir/run-tests.sh" -skip-testing:PWUsageTests/MobileContractsTests
grep -qE '^-skip-testing:PWUsageTests/MobileContractsTests$' "$PWUSAGE_TEST_ARGS"

# --quick skips every suite in quick-test-skips.txt; the full run (no flag) skips none of them.
"$script_dir/run-tests.sh" --quick
while IFS= read -r skipped || [[ -n "$skipped" ]]; do
  if [[ -n "$skipped" ]]; then
    grep -qxF -- "-skip-testing:$skipped" "$PWUSAGE_TEST_ARGS"
  fi
done < "$script_dir/quick-test-skips.txt"
PWUSAGE_TEST_CHANGED='cmd/ios-app/PWUsage/Models/Solar/LayoutDetection/LayoutFit.swift' "$script_dir/run-tests.sh"
if grep -qE '^-skip-testing:' "$PWUSAGE_TEST_ARGS"; then
  echo 'The default run skipped tests' >&2
  exit 1
fi

# The default run stays a Debug build without changing optimization level.
if grep -qE '^SWIFT_OPTIMIZATION_LEVEL=' "$PWUSAGE_TEST_ARGS.build"; then
  echo 'The default run changed the optimization level' >&2
  exit 1
fi

# --full builds optimized and skips nothing.
"$script_dir/run-tests.sh" --full
grep -qE '^SWIFT_OPTIMIZATION_LEVEL=-O$' "$PWUSAGE_TEST_ARGS.build"
if grep -qE '^-skip-testing:' "$PWUSAGE_TEST_ARGS"; then
  echo 'The full run skipped tests' >&2
  exit 1
fi

# --auto is an alias for the default Debug run.
"$script_dir/run-tests.sh" --auto
if grep -qE '^SWIFT_OPTIMIZATION_LEVEL=' "$PWUSAGE_TEST_ARGS.build"; then
  echo '--auto changed the optimization level' >&2
  exit 1
fi
if grep -qE '^-skip-testing:' "$PWUSAGE_TEST_ARGS"; then
  echo '--auto skipped tests' >&2
  exit 1
fi
"$script_dir/run-tests.sh" --quick AppConfigurationTests
grep -qE '^-only-testing:PWUsageTests/AppConfigurationTests$' "$PWUSAGE_TEST_ARGS"
if grep -qE '^-skip-testing:' "$PWUSAGE_TEST_ARGS"; then
  echo '--quick passed -skip-testing: when quick-test-skips.txt is empty' >&2
  exit 1
fi

# CI keeps a stable derived-data directory between runs; without it the build products are throwaway.
derived_data="$fixture_dir/derived data"
products="$derived_data/Build/Products"
mkdir -p "$products"
touch "$products/PWUsage_iphonesimulator18.0-arm64.xctestrun" "$products/Other.xctestrun"
PWUSAGE_DERIVED_DATA="$derived_data" PWUSAGE_TEST_MANIFEST=missing expect_failure 1 'Expected one' --
PWUSAGE_DERIVED_DATA="$derived_data" PWUSAGE_TEST_MANIFEST=multiple expect_failure 1 'Expected one' --
[[ -f "$products/Other.xctestrun" ]]
PWUSAGE_DERIVED_DATA="$derived_data" "$script_dir/run-tests.sh"
grep -qxF -- "$products/PWUsage_iphonesimulator27.0-arm64.xctestrun" "$PWUSAGE_TEST_ARGS"
grep -qxF -- "$derived_data" "$PWUSAGE_TEST_ARGS.build" || {
  echo 'PWUSAGE_DERIVED_DATA did not set -derivedDataPath' >&2
  exit 1
}
[[ -d "$derived_data" ]] || { echo 'PWUSAGE_DERIVED_DATA was not created' >&2; exit 1; }
"$script_dir/run-tests.sh"
grep -qE '/pwusage-ios-tests\.[^/]+/DerivedData$' "$PWUSAGE_TEST_ARGS.build" || {
  echo 'The default derived-data path is no longer a throwaway directory' >&2
  exit 1
}

# --build-only (CI on main) builds the default Debug tests without running them, so pull requests
# can start from main's build products; it reads no test result bundle and takes no filters.
: > "$PWUSAGE_TEST_CALLS"
PWUSAGE_TEST_EXECUTED=0 PWUSAGE_TEST_CHANGED='cmd/ios-app/run-tests.sh' "$script_dir/run-tests.sh" --build-only
grep -qE '^build-for-testing$' "$PWUSAGE_TEST_ARGS"
if grep -qE '^boot:' "$PWUSAGE_TEST_CALLS"; then
  echo '--build-only booted a simulator it does not use' >&2
  exit 1
fi
if grep -qE '^(test|SWIFT_OPTIMIZATION_LEVEL=.*|-skip-testing:.*)$' "$PWUSAGE_TEST_ARGS.build"; then
  echo '--build-only ran tests, built optimized or filtered suites' >&2
  exit 1
fi
grep -qE '^COMPILER_INDEX_STORE_ENABLE=NO$' "$PWUSAGE_TEST_ARGS.build"
expect_failure 2 'takes no test filters' -- --build-only AppConfigurationTests

PWUSAGE_TEST_HANG=1 PWUSAGE_TEST_TIMEOUT_SECONDS=1 expect_failure 124 'iOS build exceeded 1s' -- --build-only
assert_stopped build

# A simulator boot that hangs is stopped at its own limit, separately from the test run's.
PWUSAGE_TEST_BOOT_HANG=1 PWUSAGE_SIMULATOR_BOOT_TIMEOUT_SECONDS=1 expect_failure 124 'Simulator boot exceeded 1s' --
assert_stopped boot

echo 'run-tests.sh checks passed'

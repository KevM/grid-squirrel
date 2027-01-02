#!/usr/bin/env bash
# Tiny freestanding Core exports for synchronous edits and tight loops. No WASI or network.
set -euo pipefail
cd "$(dirname "$0")/.."
sources=../ios-app/Packages/PWUsageCore/Sources
core=$sources/PWUsageCore
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
compile() {
    local source="$core/$1.swift" output="src/lib/$2.generated.json"
    swiftc -target wasm32-unknown-none-wasm -enable-experimental-feature Embedded \
        -package-name PWUsageCore -wmo -Osize -parse-as-library -c "$source" -o "$temp/rules.o"
    shift 2
    wasm-ld --no-entry --strip-all "${@/#/--export=}" "$temp/rules.o" -o "$temp/rules.wasm"
    node - "$source" "$temp/rules.wasm" "$output" <<'JS'
const fs = require('node:fs');
const [source, wasm, output] = process.argv.slice(2);
const bytes = fs.readFileSync(wasm);
new WebAssembly.Instance(new WebAssembly.Module(bytes));
const sha256 = require('node:crypto').createHash('sha256').update(fs.readFileSync(source)).digest('hex');
fs.writeFileSync(output, JSON.stringify({source, sha256, wasm: bytes.toString('base64')}, null, 2) + '\n');
JS
}
compile LoadTiming/MarginalPricing marginal-cost neutralKwh basis rate
core="$sources/PWUsageSmartShift" compile JobRules job-rules snap target power display canonical tagLimit tagLength tagCharacter
core="$sources/PWUsageSmartShift" compile ChargeWindowRules charge-window-rules __heap_base price preferred project
core="$sources/PWUsageSolarLayout" compile SolarLayoutRules solar-limits systems faces labelLength month year inverter panels watts azimuth tilt source prefers defaultAzimuth defaultTilt capacity addingInverter
core="$sources/PWUsageBilling" compile BillingAnchor billing-anchor-rules anchorDay monthOffset
compile BillPricing/RateScheduleRules rate-schedule-rules slot duration split nextPeriod requestMinute adding fullDay rate
core="$sources/PWUsageDayChart" compile DayEnergyAccumulator day-totals __heap_base accumulate
compile BatteryHold/BatteryHoldReservePlan reserve-rules reserveTarget requiresChoice

#!/usr/bin/env bash
# Exercise the actual repo rules against isolated sources, including allowed adapters.
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp .swiftlint.yml "$work/"
cd "$work"
app=cmd/ios-app/PWUsage
sources=cmd/ios-app/Packages/PWUsageCore/Sources
mkdir -p "$app"/{Views/Home,Networking,Features/EvCalendar/Settings} "$sources"/{PWUsageDayChart,PWUsagePresentation,PWUsageCore}
cat > "$sources/PWUsageDayChart/Chart.swift" <<'SWIFT'
import ActivityKit
import SwiftUI
import struct UIKit.UIEdgeInsets
// import SwiftUI
let sample = "import Charts"
SWIFT
cat > "$sources/PWUsagePresentation/Model.swift" <<'SWIFT'
let transport = URLSession.shared
let request: URLRequest
SWIFT
cat > "$app/Views/Home/Overview.swift" <<'SWIFT'
import SwiftUI
let bytes = try Data(contentsOf: file)
let decoder = JSONDecoder()
let formatter = DateFormatter()
// URLSession.shared
let description = "NumberFormatter()"
SWIFT
echo 'let request = URLRequest(url: url)' > "$app/Features/EvCalendar/Settings/AddSheet.swift"
echo 'let session = URLSession.shared' > "$app/Networking/Client.swift"
feature="$app/Features/EvCalendar/Settings"
for suffix in Screen List Section Banner Marker Rows Screen+Actions; do
    echo 'let formatter = DateFormatter()' > "$feature/Trip$suffix.swift"
done
for name in TripViewModel TripCardStore URLSessionCalendarFeedFetcher; do
    echo 'let request = URLRequest(url: url)' > "$feature/$name.swift"
done
echo 'let session = URLSession.shared' > "$sources/PWUsageCore/Client.swift"
echo 'let stamp = ISO8601DateFormatter()' > "$app/Views/Home/DashboardPreviewFixtures.swift"
echo 'let stamp = ISO8601DateFormatter()' > "$app/Views/Home/OtherDashboardPreviewFixtures.swift"
if swiftlint lint --strict --quiet --no-cache --config .swiftlint.yml --reporter json > report.json; then
    echo 'Expected architecture violations' >&2
    exit 1
fi
python3 - <<'PY'
import json
from pathlib import Path

expected = [
    ("AddSheet.swift", 1, "view_data_access"),
    ("Chart.swift", 1, "package_ui_import"),
    ("Chart.swift", 2, "package_ui_import"),
    ("Chart.swift", 3, "package_ui_import"),
    ("OtherDashboardPreviewFixtures.swift", 1, "view_formatter"),
    ("Model.swift", 1, "presentation_transport"),
    ("Model.swift", 2, "presentation_transport"),
    ("Overview.swift", 2, "view_data_access"),
    ("Overview.swift", 3, "view_data_access"),
    ("Overview.swift", 4, "view_formatter"),
]
expected.extend((f"Trip{suffix}.swift", 1, "view_formatter")
                for suffix in ("Screen", "List", "Section", "Banner", "Marker", "Rows", "Screen+Actions"))
expected.sort()
actual = sorted((Path(item["file"]).name, item["line"], item["rule_id"])
                for item in json.loads(Path("report.json").read_text()))
if actual != expected:
    raise SystemExit(f"Expected {expected}, got {actual}")
print("Architecture lint fixtures passed")
PY

import PWUsageCore
import SwiftUI

struct TimelineBattery: View {
    let percent: Double

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: DashboardPresentation.batterySymbol(powerWatts: 0, stateOfCharge: percent))
                .symbolRenderingMode(.monochrome)
                .accessibilityHidden(true)
            Text("\(Int(percent.rounded()))%").monospacedDigit()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Battery \(Int(percent.rounded())) percent")
    }
}

struct TimelineLevel: View {
    let point: EvTimeline.Point
    let minimum: Double
    var isPreview = false

    struct Change {
        let points: Int

        init(before: Double, after: Double) {
            points = Int((after - before).rounded())
        }

        var symbol: String {
            if points == 0 { return "equal" }
            return points > 0 ? "arrow.up" : "arrow.down"
        }

        var spoken: String {
            guard points != 0 else { return "No change" }
            let direction = points > 0 ? "Up" : "Down"
            return "\(direction) \(abs(points)) percent"
        }
    }

    var body: some View {
        if let after = point.afterPct, let before = point.beforePct {
            let change = Change(before: before, after: after)
            let warning = after < minimum ? "Below minimum" : after <= minimum + 5 ? "Near minimum" : ""
            let battery = TimelineBattery(percent: after)
            let badge = HStack(spacing: 3) {
                Image(systemName: change.symbol).imageScale(.small)
                Text("\(abs(change.points))%")
            }
            .monospacedDigit()
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(.primary.opacity(0.09), in: Capsule())
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(change.spoken)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    battery
                    badge
                    if !warning.isEmpty { Text(warning) }
                }
                if isPreview {
                    // A drag preview overlays a fixed-height row. Keep the warning on that line.
                    HStack(spacing: 4) {
                        battery
                        badge
                        if !warning.isEmpty { Text(warning) }
                    }
                } else {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 8) {
                            battery
                            badge
                        }
                        if !warning.isEmpty { Text(warning) }
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        battery
                        badge
                        if !warning.isEmpty { Text(warning) }
                    }
                }
            }
            .font(.caption.weight(.semibold))
            .accessibilityElement(children: .combine)
        } else {
            Text("Battery unknown").font(.caption).foregroundStyle(.secondary)
        }
    }
}

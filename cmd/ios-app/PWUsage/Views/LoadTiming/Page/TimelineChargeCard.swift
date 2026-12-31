import PWUsageCore
import SwiftUI

struct TimelineChargeCard<Controls: View>: View {
    let charge: EvPlannedChargeSession
    let point: EvTimeline.Point
    let level: TimelineLevel
    let currency: String
    let expanded: Bool
    let toggle: () -> Void
    let handle: ChargeHandle?
    @ViewBuilder let controls: () -> Controls
    @Environment(\.colorScheme) private var scheme
    @Environment(\.timeZone) private var zone

    private var daylight: Bool {
        guard let start = EvTimeline.instant(charge.startAt) else { return false }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return (8 ..< 18).contains(calendar.component(.hour, from: start))
    }

    private var cardFill: Color {
        guard daylight else { return Color.mint.opacity(0.12) }
        // Solar amber 100 stays warm over the blue-gray grouped page.
        return scheme == .light ? Color(red: 254 / 255, green: 243 / 255, blue: 198 / 255) : Color.orange.opacity(0.12)
    }

    private var symbolColor: Color {
        // The style guide’s darker amber 700 keeps the sun legible on the pale fill.
        daylight && scheme == .light ? Color(red: 187 / 255, green: 77 / 255, blue: 0) : .primary
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button(action: toggle) {
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Label {
                            Text("Charge at home")
                        } icon: {
                            Image(systemName: daylight ? "sun.max.fill" : "bolt.fill")
                                .foregroundStyle(symbolColor)
                        }
                        .font(.subheadline.bold())
                        Spacer()
                        Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.caption)
                    }
                    .padding(.trailing, handle == nil ? 0 : 36)
                    Text(charge.interval(zone: zone)).font(.subheadline)
                        .padding(.trailing, handle == nil ? 0 : 36)
                    HStack {
                        level
                        Spacer()
                        Text(charge.estimatedCost, format: .currency(code: currency)).font(.caption)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .overlay(alignment: .topTrailing) {
                if let handle {
                    handle.frame(width: 44, height: 44)
                        .padding(.top, -10).padding(.trailing, -8)
                }
            }
            .gaugeMark(point.key, point.afterPct)
            if expanded {
                VStack(alignment: .leading, spacing: 10) {
                    details
                    controls()
                }
                .transition(.opacity)
                .gaugeMark(point.key, point.afterPct, tail: true)
            }
        }
        .padding(12)
        .clipped()
        .background(cardFill, in: RoundedRectangle(cornerRadius: 14))
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let start = EvTimeline.instant(charge.startAt), let end = EvTimeline.instant(charge.endAt) {
                let duration = Duration.seconds(end.timeIntervalSince(start))
                let energy = charge.wallKwh.formatted(.number.precision(.fractionLength(1)))
                Text("\(duration.formatted(.units(allowed: [.hours, .minutes]))) · \(energy) kWh")
            }
            if let before = point.beforePct, let after = point.afterPct {
                Text("From \(Int(before.rounded()))% to \(Int(after.rounded()))%")
            }
            Text(charge.periodName)
            if charge.usesExportCushion {
                let cushion = charge.exportCushionKwh.formatted(.number.precision(.fractionLength(1)))
                Text("Uses \(cushion) kWh of your export cushion.")
            }
            if charge.gridKwh > 0 {
                let grid = charge.gridKwh.formatted(.number.precision(.fractionLength(1)))
                Text("Uses \(grid) kWh from the grid.")
            }
            if charge.estimatedSavings >= SmartShiftAnswer.minimumSavings {
                let savings = charge.estimatedSavings.formatted(.currency(code: currency))
                Text("Save about \(savings) compared with charging just before departure.")
            }
            if let date = EvCalendarDateFormatting.coveredThrough(charge.coveredThroughDate, locale: .current) {
                Text(charge.needsChargingStop == true ? "You’ll also need a charging stop."
                    : "Covers driving through \(date).")
            }
        }
        .font(.subheadline).foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }
}

extension EvPlannedChargeSession {
    func interval(zone: TimeZone) -> String {
        guard let start = EvTimeline.instant(startAt), let end = EvTimeline.instant(endAt) else { return periodName }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let style = Date.FormatStyle(date: .omitted, time: .shortened, timeZone: zone)
        let finish = calendar.isDate(start, inSameDayAs: end) ? style : style.weekday(.abbreviated)
        return "\(start.formatted(style)) – \(end.formatted(finish))"
    }
}

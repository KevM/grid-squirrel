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
        // A tint of the night sky in light mode and a deep indigo surface in dark mode.
        if !daylight {
            if scheme == .light { return Color(red: 227 / 255, green: 232 / 255, blue: 1) }
            return Color(red: 34 / 255, green: 37 / 255, blue: 75 / 255)
        }
        // Solar amber 100 stays warm over the blue-gray grouped page.
        if scheme == .light { return Color(red: 254 / 255, green: 243 / 255, blue: 198 / 255) }
        return Color(red: 73 / 255, green: 52 / 255, blue: 16 / 255)
    }

    private var symbolColor: Color {
        if !daylight {
            if scheme == .light { return Color(red: 69 / 255, green: 66 / 255, blue: 174 / 255) }
            return Color(red: 67 / 255, green: 223 / 255, blue: 1)
        }
        // Solar amber 700 on the pale fill and the style guide's amber 400 on dark.
        if scheme == .light { return Color(red: 187 / 255, green: 77 / 255, blue: 0) }
        return Color(red: 251 / 255, green: 191 / 255, blue: 36 / 255)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header.gaugeMark(point.key, point.afterPct)
            if expanded {
                VStack(alignment: .leading, spacing: 10) {
                    details
                    controls()
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 12)
                .transition(.opacity)
                .gaugeMark(point.key, point.afterPct, tail: true)
            }
        }
        .clipped()
        .background(cardFill, in: RoundedRectangle(cornerRadius: 14))
    }

    private var header: some View {
        HStack(spacing: 0) {
            Button(action: toggle) {
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Label {
                            let energy = charge.wallKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
                            Text("Charge · \(energy) kWh")
                        } icon: {
                            Image(systemName: daylight ? "sun.max.fill" : "bolt.fill")
                                .foregroundStyle(symbolColor)
                        }
                        .font(.subheadline.bold())
                        Spacer()
                        Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.caption)
                    }
                    Text(charge.interval(zone: zone)).font(.subheadline)
                    let cost = Text(charge.estimatedCost, format: .currency(code: currency)).font(.caption)
                    ViewThatFits(in: .horizontal) {
                        HStack {
                            level
                            Spacer()
                            cost
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            level
                            cost
                        }
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .padding(12)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if let handle {
                handle
                    .frame(width: 44)
                    .frame(maxHeight: .infinity)
                    .overlay(alignment: .leading) {
                        Divider().padding(.vertical, 10).allowsHitTesting(false)
                    }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let start = EvTimeline.instant(charge.startAt), let end = EvTimeline.instant(charge.endAt) {
                let duration = Duration.seconds(end.timeIntervalSince(start))
                Text("\(duration.formatted(.units(allowed: [.hours, .minutes]))) · \(charge.periodName)")
            }
            if let source = charge.energySource {
                Text(source)
            }
            if charge.estimatedSavings >= SmartShiftAnswer.minimumSavings {
                let savings = charge.estimatedSavings.formatted(.currency(code: currency))
                Text("Save about \(savings) vs. charging just before departure.")
            }
            if charge.needsChargingStop == true {
                Label("Charging stop needed", systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.primary)
            } else if let date = EvCalendarDateFormatting.coveredThrough(charge.coveredThroughDate, locale: .current) {
                Text("Covers driving through \(date).")
            }
        }
        .font(.subheadline).foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }
}

extension EvPlannedChargeSession {
    var energySource: String? {
        guard usesExportCushion else { return nil }
        guard gridKwh > 0 else { return "Uses your export cushion" }
        let grid = gridKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
        let cushion = exportCushionKwh.formatted(.number.precision(.fractionLength(0 ... 1)))
        return "\(grid) kWh grid · \(cushion) kWh export cushion"
    }

    func interval(zone: TimeZone) -> String {
        guard let start = EvTimeline.instant(startAt), let end = EvTimeline.instant(endAt) else { return periodName }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let style = Date.FormatStyle(date: .omitted, time: .shortened, timeZone: zone)
        let finish = calendar.isDate(start, inSameDayAs: end) ? style : style.weekday(.abbreviated)
        return "\(start.formatted(style)) – \(end.formatted(finish))"
    }
}

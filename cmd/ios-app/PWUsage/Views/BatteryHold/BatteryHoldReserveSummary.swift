import PWUsageCore
import SwiftUI

struct BatteryHoldReserveSummary: View {
    let charge: BatteryHoldCharge?
    let target: Int?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let reserve: BatteryReserveSummary
    let elevatedUsageKW: Double?
    let chargeHistory: PowerSparkline?
    let now: Date

    private func chargeHeader(_ charge: BatteryHoldCharge) -> some View {
        let reading = BatteryChargeReading(charge: charge.percent, powerWatts: 0)
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                reading.layoutPriority(1)
                if let chargeHistory {
                    Spacer(minLength: 8)
                    BatteryChargeSparkline(values: chargeHistory.values, reserve: target)
                }
            }
            reading
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let charge {
                chargeHeader(charge)
                if now.timeIntervalSince(charge.takenAt) >= 300 {
                    Text("Charge as of \(charge.takenAt, style: .time)")
                        .font(.caption).foregroundStyle(.secondary)
                }
            } else {
                reading("Battery charge", value: "Unavailable")
            }
            if let elevatedUsageKW {
                let rise = elevatedUsageKW.formatted(.number.precision(.fractionLength(1)))
                Label("High usage detected · +\(rise) kW", systemImage: "bolt.fill")
                    .font(.subheadline.weight(.medium))
                    .accessibilityHint("Compared with recent low home usage")
            }
            VStack(alignment: .leading, spacing: 12) {
                ForEach(reserve.rows, id: \.self) { row in
                    reserveRow(row)
                }
            }
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.3), value: reserve.rows)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func reserveRow(_ row: BatteryReserveSummary.Row) -> some View {
        switch row {
        case .backup:
            switch reserve {
            case .original(let value): reading("Original backup reserve", value: "\(value)%")
            case .setup(let status): reading("Backup reserve", value: status.text)
            }
        case .temporary:
            if let target {
                HStack(spacing: 8) {
                    Path { path in
                        path.move(to: CGPoint(x: 0, y: 2))
                        path.addLine(to: CGPoint(x: 18, y: 2))
                    }
                    .stroke(style: StrokeStyle(lineWidth: 2.5, dash: [3, 2.5]))
                    .frame(width: 18, height: 4)
                    .accessibilityHidden(true)
                    reading("Temporary reserve", value: "\(target)%")
                }
                .foregroundStyle(Color.emphasis)
            }
        }
    }

    private func reading(_ title: String, value: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack {
                Text(title).fixedSize()
                Spacer()
                Text(value).bold().fixedSize()
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(value).bold()
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(value)
    }
}

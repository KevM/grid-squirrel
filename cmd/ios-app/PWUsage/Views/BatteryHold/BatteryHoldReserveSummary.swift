import PWUsageCore
import SwiftUI

struct BatteryHoldSetupPreview {
    let charge: BatteryHoldCharge
    let target: Int
    let reserveChoice: Int?
    var showsChoice: Bool { reserveChoice != nil }

    init?(charge: BatteryHoldCharge, requiresChoice: Bool, selection: Int) {
        guard let plan = BatteryHoldReservePlan.make(stateOfCharge: charge.percent) else { return nil }
        self.charge = charge
        reserveChoice = requiresChoice || plan.requiresChoice ? selection : nil
        target = reserveChoice ?? plan.target
    }
}

/// Sheet-local display only. Commands always verify the actual reserve on the server.
struct SetupReserveCache {
    enum Status: Equatable {
        case checking, unavailable, current(Int), stale(Int)

        var text: String {
            switch self {
            case .checking: "Checking…"
            case .unavailable: "Unavailable"
            case .current(let value): BatteryHoldPresentation.reserveText(value)
            case .stale(let value): "\(value)% (stale)"
            }
        }
    }

    private var reading: BatteryReserveReading?
    private var generation: Int?
    private var failed = false

    mutating func record(_ result: BatteryReserveReading?, generation: Int) {
        if self.generation != generation || result != nil { reading = result }
        self.generation = generation
        failed = result == nil
    }

    func status(site: String, generation: Int, at date: Date, statusCurrent: Bool) -> Status {
        guard self.generation == generation else { return .checking }
        guard let reading, reading.siteID == site, (0 ... 100).contains(reading.reserve),
              reading.checkedAt <= date else { return .unavailable }
        guard !failed, statusCurrent, let value = reading.currentReserve(for: site, at: date)
        else { return .stale(reading.reserve) }
        return .current(value)
    }
}

struct BatteryHoldReserveSummary: View {
    let charge: BatteryHoldCharge?
    let target: Int?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    enum Row { case backup, temporary }

    enum Reserve {
        case setup(SetupReserveCache.Status)
        case original(Int)

        var rows: [Row] {
            switch self {
            case .setup: [.backup, .temporary]
            case .original: [.temporary, .backup]
            }
        }
    }

    let reserve: Reserve
    let elevatedUsageKW: Double?
    let chargeHistory: PowerSparkline?
    let now: Date

    private func chargeHeader(_ charge: BatteryHoldCharge) -> some View {
        let reading = BatteryChargeReading(charge: charge.percent, powerWatts: 0, reserve: target)
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                reading.layoutPriority(1)
                if let chargeHistory {
                    Spacer(minLength: 8)
                    BatteryChargeSparkline(values: chargeHistory.values)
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

    @ViewBuilder private func reserveRow(_ row: Row) -> some View {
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
                        path.move(to: CGPoint(x: 2, y: 0))
                        path.addLine(to: CGPoint(x: 2, y: 18))
                    }
                    .stroke(style: StrokeStyle(lineWidth: 2.5, dash: [3, 2.5]))
                    .frame(width: 4, height: 18)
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

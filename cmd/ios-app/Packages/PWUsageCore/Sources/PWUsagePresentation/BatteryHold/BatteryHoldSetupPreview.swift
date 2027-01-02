import Foundation
import PWUsageCore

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

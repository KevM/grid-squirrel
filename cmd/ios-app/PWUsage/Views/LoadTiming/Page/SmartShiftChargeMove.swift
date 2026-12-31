import PWUsageCore
import SwiftUI

enum ChargeRow: Identifiable {
    case event(EvTimeline.Point)
    case skipped(EvTimeline.Point)
    case move(EvChargeOption)

    var id: String {
        switch self {
        case .event(let point), .skipped(let point): point.key
        case .move(let option): option.id
        }
    }

    var start: String {
        switch self {
        case .event(let point), .skipped(let point): point.startAt
        case .move(let option): option.charge?.startAt ?? ""
        }
    }
}

/// Keep each drop target at its original position while the user compares outcomes.
struct SmartShiftChargeMove: View {
    let option: EvChargeOption
    let simulation: EvSimulationModel
    let zone: TimeZone
    let currency: String
    let apply: () -> Void

    var body: some View {
        if let charge = option.charge {
            Button(action: apply) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(charge.interval(zone: zone)).bold()
                    let cost = charge.estimatedCost.formatted(.currency(code: currency))
                    let energy = charge.wallKwh.formatted(.number.precision(.fractionLength(1)))
                    let label = option.partial == true ? "Partial charge" : "Move here"
                    Text("\(label) · \(energy) kWh · \(cost)")
                }
                .font(.caption).padding(8)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .background(.tint.opacity(simulation.candidate?.id == option.id ? 0.22 : 0.05),
                            in: RoundedRectangle(cornerRadius: 10))
            }
            .dropDestination(for: String.self) { items, _ in
                guard items == [simulation.dragID] else { return false }
                apply()
                return true
            } isTargeted: { active in
                if active {
                    simulation.candidate = option
                } else if simulation.candidate?.id == option.id {
                    simulation.candidate = nil
                }
            }
        }
    }
}

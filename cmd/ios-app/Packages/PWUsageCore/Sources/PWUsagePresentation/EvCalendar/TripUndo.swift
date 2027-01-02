import Foundation

enum PendingTripMutation {
    case setExcluded(Bool)
    case setCombined(Bool)
    case ignorePlace(label: String)
}

struct TripUndo {
    let key: String
    let action: PendingTripMutation
    var impact: TripCombinationImpact?
    let deadline: ContinuousClock.Instant

    init?(key: String, reversing mutation: PendingTripMutation, at now: ContinuousClock.Instant) {
        deadline = now.advanced(by: .seconds(8))
        self.key = key
        switch mutation {
        case .setExcluded(let value): action = .setExcluded(!value)
        case .setCombined(let value): action = .setCombined(!value)
        case .ignorePlace: return nil
        }
    }
}

extension EvTripEditor {
    var undoMessage: String? {
        guard let undo, undo.deadline > undoNow(), !isWriting, isCurrent(),
              let trip = trips.first(where: { $0.stableKey == undo.key && $0.skipReason == nil }) else { return nil }
        switch undo.action {
        case .setExcluded(let target) where trip.excluded != target:
            return target ? "Trip included" : "Trip excluded"
        case .setCombined(let target) where trip.chainedFromPrevious != target:
            if target { return "Trips separated" }
            guard let impact = undo.impact else { return "Trips combined" }
            return "Trips combined · \(impact.saved)% battery saved"
        default: return nil
        }
    }

    var undoDetail: String? { undoMessage == nil ? nil : undo?.impact?.detail }
}

/// Compare the same stops across validated forecasts. A charge between now and the
/// outing changes its starting level, so ending levels alone can't measure savings.
struct TripCombinationImpact {
    let saved: Int
    let detail: String?
}

import Foundation

enum PendingTripMutation {
    case setExcluded(Bool)
    case setCombined(Bool)
    case ignorePlace(label: String)
}

struct TripUndo {
    let key: String
    let action: PendingTripMutation
    let deadline = ContinuousClock.now.advanced(by: .seconds(8))

    init?(key: String, reversing mutation: PendingTripMutation) {
        self.key = key
        switch mutation {
        case .setExcluded(let value): action = .setExcluded(!value)
        case .setCombined(let value): action = .setCombined(!value)
        case .ignorePlace: return nil
        }
    }
}

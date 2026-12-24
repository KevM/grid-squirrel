import Foundation

public enum BatteryHoldCommand: Encodable, Equatable, Sendable {
    case park(BatteryHoldChoice)
    case restore(expectedHoldID: Int)
    case dismiss

    private enum CodingKeys: String, CodingKey { case action, mode, durationHours, reserveChoice, expectedHoldId }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .park(let choice):
            try container.encode("park", forKey: .action)
            try container.encode(choice.mode, forKey: .mode)
            if choice.mode == .timer { try container.encode(choice.durationHours, forKey: .durationHours) }
            try container.encodeIfPresent(choice.reserveChoice, forKey: .reserveChoice)
        case .restore(let holdID):
            try container.encode("restore", forKey: .action)
            try container.encode(holdID, forKey: .expectedHoldId)
        case .dismiss: try container.encode("dismiss", forKey: .action)
        }
    }
}

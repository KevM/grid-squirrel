import Foundation

public struct BatteryHoldCommandResult: Decodable, Equatable, Sendable {
    public enum Status: String, Decodable, Sendable {
        case succeeded = "ok"
        case alreadyActive = "already_active"
        case reserveChanged = "reserve_changed"
    }
    public let status: Status
    public let hold: BatteryHold?
    public let current: Int?

    public init(status: Status, hold: BatteryHold?, current: Int?) {
        self.status = status
        self.hold = hold
        self.current = current
    }

    package func isValid(siteID: String, command: BatteryHoldCommand) -> Bool {
        guard hold?.isValid(siteID: siteID, status: .active) ?? true else { return false }
        switch (command, status) {
        case (.park, .succeeded), (.park, .alreadyActive): return hold != nil
        case (.restore, .reserveChanged): return current.map { (0 ... 100).contains($0) } ?? false
        case (.restore, .succeeded), (.dismiss, .succeeded): return true
        default: return false
        }
    }
}

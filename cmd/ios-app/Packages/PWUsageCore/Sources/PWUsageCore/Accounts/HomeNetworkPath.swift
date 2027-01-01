/// Path observations are hints. A first offline sample cannot undo a successful site check.
public struct HomeNetworkPath: Sendable {
    public init() {}

    public enum Change: Equatable, Sendable {
        case initialOffline, lost, restored, none
    }

    public private(set) var available: Bool?
    private var lostDuring: Int?

    public mutating func record(available next: Bool, generation: Int) -> Change {
        let previous = available
        guard previous != next else { return .none }
        available = next
        if next {
            lostDuring = nil
            return previous == false ? .restored : .none
        }
        guard previous == true else { return .initialOffline }
        lostDuring = generation
        return .lost
    }

    public func invalidatesVerification(generation: Int) -> Bool {
        available == false && lostDuring == generation
    }
}

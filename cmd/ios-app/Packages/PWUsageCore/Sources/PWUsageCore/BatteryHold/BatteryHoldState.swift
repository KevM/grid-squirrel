import Foundation

public struct BatteryHoldState: Equatable, Sendable {
    public init() {}

    // Survives path loss, but site changes and sign-out discard the entire state.
    public enum Recovery: Equatable, Sendable {
        case sending(generation: Int)
        case refresh
        case started(Int)
        case stopped(Int)

        public static func confirmation(
            for command: BatteryHoldCommand, result: BatteryHoldCommandResult, previousHoldID: Int?
        ) -> Self {
            switch command {
            case .park: result.hold.map { .started($0.id) } ?? .refresh
            case .restore where result.status == .succeeded: previousHoldID.map(Self.stopped) ?? .refresh
            default: .refresh
            }
        }
    }

    public var recovery: Recovery?
    public var response: BatteryHoldResponse?
    public var isRefreshing = false
    public var pendingCommand: BatteryHoldCommand?
    public var isCurrent = false
    /// Times the app went inactive, and how many of those a later read has covered. The status stays on
    /// screen meanwhile, so nothing moves under a swipe to switch apps.
    public private(set) var departures = 0
    private var coveredDepartures = 0
    public var fetchedAt: Date?
    public var failure: BatteryHoldFailure?
    public var requiresReserveChoice = false

    /// True until a read that started after the app last went inactive succeeds. Blocks commands.
    public var needsRecheck: Bool { departures != coveredDepartures }

    public mutating func leave() { departures += 1 }

    /// `departures` is the count when the read started, so a read from before leaving confirms nothing.
    public mutating func confirm(_ response: BatteryHoldResponse, asOf departures: Int, at now: Date) {
        self.response = response
        isCurrent = true
        fetchedAt = now
        coveredDepartures = departures
    }

    public mutating func suspend() {
        isCurrent = false
        isRefreshing = false
        if isSubmitting, recovery == nil { recovery = .refresh }
        pendingCommand = nil
    }

    public var isSubmitting: Bool { pendingCommand != nil }
    public var awaitingInterruptedCommand: Bool {
        guard case .sending = recovery else { return false }
        return !isSubmitting
    }

    public var canReadSetupReserve: Bool {
        response != nil && response?.hold == nil && !isSubmitting && recovery == nil
    }
    public var isBusy: Bool { isRefreshing || isSubmitting }
    public func statusIsCurrent(at now: Date) -> Bool {
        guard isCurrent, let fetchedAt else { return false }
        return (0 ... 120).contains(now.timeIntervalSince(fetchedAt))
    }
}

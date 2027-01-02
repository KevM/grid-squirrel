import Foundation
import PWUsageCore

struct BatteryHoldState: Equatable {
    // Survives path loss, but site changes and sign-out discard the entire state.
    enum Recovery: Equatable {
        case sending(generation: Int)
        case refresh
        case started(Int)
        case stopped(Int)

        static func confirmation(
            for command: BatteryHoldCommand, result: BatteryHoldCommandResult, previousHoldID: Int?
        ) -> Self {
            switch command {
            case .park: result.hold.map { .started($0.id) } ?? .refresh
            case .restore where result.status == .succeeded: previousHoldID.map(Self.stopped) ?? .refresh
            default: .refresh
            }
        }
    }

    var recovery: Recovery?
    var response: BatteryHoldResponse?
    var isRefreshing = false
    var pendingCommand: BatteryHoldCommand?
    var isCurrent = false
    /// Times the app went inactive, and how many of those a later read has covered. The status stays on
    /// screen meanwhile, so nothing moves under a swipe to switch apps.
    private(set) var departures = 0
    private var coveredDepartures = 0
    var fetchedAt: Date?
    var failure: BatteryHoldFailure?
    var requiresReserveChoice = false

    /// True until a read that started after the app last went inactive succeeds. Blocks commands.
    var needsRecheck: Bool { departures != coveredDepartures }

    mutating func leave() { departures += 1 }

    /// `departures` is the count when the read started, so a read from before leaving confirms nothing.
    mutating func confirm(_ response: BatteryHoldResponse, asOf departures: Int, at now: Date) {
        self.response = response
        isCurrent = true
        fetchedAt = now
        coveredDepartures = departures
    }

    mutating func suspend() {
        isCurrent = false
        isRefreshing = false
        if isSubmitting, recovery == nil { recovery = .refresh }
        pendingCommand = nil
    }

    var isSubmitting: Bool { pendingCommand != nil }
    var awaitingInterruptedCommand: Bool {
        guard case .sending = recovery else { return false }
        return !isSubmitting
    }

    var canReadSetupReserve: Bool {
        response != nil && response?.hold == nil && !isSubmitting && recovery == nil
    }
    var isBusy: Bool { isRefreshing || isSubmitting }
    func statusIsCurrent(at now: Date) -> Bool {
        guard isCurrent, let fetchedAt else { return false }
        return (0 ... 120).contains(now.timeIntervalSince(fetchedAt))
    }
}

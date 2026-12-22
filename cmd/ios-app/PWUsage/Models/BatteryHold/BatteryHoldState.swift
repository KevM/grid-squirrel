import Foundation
import PWUsageCore

struct BatteryHoldState: Equatable {
    var response: BatteryHoldResponse?
    var isRefreshing = false
    var pendingCommand: BatteryHoldCommand?
    var isCurrent = false
    var fetchedAt: Date?
    var failure: BatteryHoldFailure?
    var requiresReserveChoice = false

    var isSubmitting: Bool { pendingCommand != nil }
    var canReadSetupReserve: Bool { response != nil && response?.hold == nil && !isSubmitting }
    var isBusy: Bool { isRefreshing || isSubmitting }
    func statusIsCurrent(at now: Date) -> Bool {
        guard isCurrent, let fetchedAt else { return false }
        return (0 ... 120).contains(now.timeIntervalSince(fetchedAt))
    }
}

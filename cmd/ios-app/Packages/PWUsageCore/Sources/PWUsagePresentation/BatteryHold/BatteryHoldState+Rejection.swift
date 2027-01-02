import Foundation
import PWUsageCore

extension BatteryHoldState {
    enum SessionAction: Equatable {
        case signIn
        case reconnect(commandPermission: Bool)
    }

    mutating func reject(_ error: any Error) -> SessionAction? {
        switch error as? PWUsageAPIError {
        case .signInRequired: return .signIn
        case .requestRejected(_, "needs_reauth"):
            failure = .needsReauthentication
            return .reconnect(commandPermission: true)
        case .requestRejected(_, "TESLA_CONNECTION_REQUIRED"):
            failure = .needsReauthentication
            return .reconnect(commandPermission: false)
        case .requestRejected(503, "battery_saver_starts_paused"):
            failure = .startsPaused
        case .requestRejected(_, "reserve_sync_pending"):
            failure = .reserveSyncPending
        case .requestRejected(_, "needs_choice"):
            requiresReserveChoice = true
            failure = .needsChoice
        case .requestRejected(_, "no_soc"):
            failure = .noStateOfCharge
        case .requestRejected(_, "no_active_hold"):
            isCurrent = false
            failure = .noActiveHold
        default:
            // A failed command may have reached Tesla. Never blindly retry it.
            isCurrent = false
            failure = .unavailable
        }
        return nil
    }
}

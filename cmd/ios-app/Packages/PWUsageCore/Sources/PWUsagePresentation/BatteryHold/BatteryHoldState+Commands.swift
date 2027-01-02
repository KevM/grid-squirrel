import Foundation
import PWUsageCore

extension BatteryHoldState {
    enum SessionAction: Equatable {
        case signIn
        case reconnect(commandPermission: Bool)
    }

    // Re-evaluate after access verification, even when this command is already pending.
    func permits(_ command: BatteryHoldCommand, at now: Date) -> Bool {
        guard statusIsCurrent(at: now) else { return false }
        switch command {
        case .park(let choice): return choice.isValid
        case .restore(let id): return response?.hold?.id == id
        case .dismiss: return true
        }
    }

    /// A successful command invalidates the snapshot until the next database read.
    mutating func accept(
        _ result: BatteryHoldCommandResult, command: BatteryHoldCommand, previousHoldID: Int?
    ) -> BatteryHoldConfirmation? {
        recovery = nil
        requiresReserveChoice = false
        isCurrent = false
        switch command {
        case .park:
            response = .init(hold: result.hold, notice: response?.notice)
            return result.hold.map { .started($0) }
        case .restore:
            response = .init(hold: nil, notice: response?.notice)
            if result.status == .succeeded, let previousHoldID { return .stopped(holdID: previousHoldID) }
        case .dismiss: break
        }
        return nil
    }

    /// Consume an interrupted command once. A read cannot establish Tesla command permission.
    mutating func reconcile(_ snapshot: BatteryHoldResponse) -> BatteryHoldConfirmation? {
        defer {
            recovery = nil
            if failure != .needsReauthentication && failure != .needsChoice { failure = nil }
        }
        switch recovery {
        case .started(let id):
            if let hold = snapshot.hold, hold.id == id, hold.status == .active {
                requiresReserveChoice = false
                return .started(hold)
            }
        case .stopped(let id) where snapshot.hold?.id != id: return .stopped(holdID: id)
        default: break
        }
        return nil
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

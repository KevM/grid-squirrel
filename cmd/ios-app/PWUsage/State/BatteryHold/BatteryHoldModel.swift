import Foundation
import Observation
import PWUsageCore

@MainActor
protocol BatteryHoldSession: AnyObject {
    var selectedSiteID: String { get }
    var siteGeneration: Int { get }
    var canRequestAccountData: Bool { get }
    var requiresTeslaReconnect: Bool { get }
    var sceneIsActive: Bool { get }
    var now: () -> Date { get }
    var verifyCommandAccess: (@MainActor (String) async throws -> Void)? { get }

    func reportBatteryHold(_ confirmation: BatteryHoldConfirmation, siteID: String)
    func batteryHoldSignInRequired()
    func batteryHoldRequiresReconnect(commandPermission: Bool)
}

@MainActor
@Observable
final class BatteryHoldModel {
    var state = BatteryHoldState()
    private let holdAPI: (any MobileBatteryHoldDataAPI)?
    private let reader: (any BatteryReserveReadingAPI)?
    @ObservationIgnored private weak var session: (any BatteryHoldSession)?

    init(api: any MobileDashboardDataAPI, session: any BatteryHoldSession) {
        holdAPI = api as? any MobileBatteryHoldDataAPI
        reader = api as? any BatteryReserveReadingAPI
        self.session = session
    }

    func reset() {
        state = BatteryHoldState()
    }

    func connectionRestored() {
        if state.failure == .needsReauthentication { state.failure = nil }
    }

    func connectionRequired() {
        state.failure = .needsReauthentication
    }

    enum Surface {
        case sheet
        case smartShift
    }

    func poll(siteID: String, surface: Surface, onIdleSetup: () async -> Void = {}) async {
        var force = surface == .sheet || state.response?.hold == nil
        while !Task.isCancelled, session?.selectedSiteID == siteID {
            await refresh(force: force)
            guard !Task.isCancelled, session?.selectedSiteID == siteID else { return }
            if let response = state.response, response.hold == nil, force, surface == .sheet {
                await onIdleSetup()
            }
            if surface == .smartShift, state.response?.hold == nil { return }
            force = false
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
        }
    }

    /// Reads database-backed hold status without making a Tesla request.
    func refresh(force: Bool = true) async {
        guard let session, session.canRequestAccountData, !Task.isCancelled, !state.isBusy,
              let holdAPI else { return }
        if case .sending = state.recovery { return }
        if !force, state.isCurrent, !state.needsRecheck, let fetchedAt = state.fetchedAt,
           (0 ..< 60).contains(session.now().timeIntervalSince(fetchedAt)) { return }
        let generation = session.siteGeneration
        let siteID = session.selectedSiteID
        let departures = state.departures
        state.isRefreshing = true
        defer {
            if generation == session.siteGeneration {
                state.isRefreshing = false
                recheckBatteryHold(ifLeftSince: departures)
            }
        }
        do {
            let response = try await holdAPI.fetchBatteryHold(siteID: siteID).validating(siteID: siteID)
            guard generation == session.siteGeneration, session.canRequestAccountData, !Task.isCancelled else { return }
            state.confirm(response, asOf: departures, at: session.now())
            confirmInterruptedCommand(using: response, siteID: siteID)
            session.reportBatteryHold(.refreshed(response), siteID: siteID)
            // A DB read cannot tell whether the Tesla token has command permission.
            if state.failure != .needsReauthentication && state.failure != .needsChoice {
                state.failure = nil
            }
        } catch {
            guard generation == session.siteGeneration, !Task.isCancelled else { return }
            state.isCurrent = false
            handleError(error)
        }
    }

    /// Checks on return are skipped while a read or command is pending, so run one when that work ends.
    /// A read clears the failure message, so a rejected command waits for the next check instead.
    private func recheckBatteryHold(ifLeftSince departures: Int, keepsFailure: Bool = false) {
        if keepsFailure, state.failure != nil { return }
        guard let session, session.sceneIsActive, state.needsRecheck, state.departures != departures else { return }
        let generation = session.siteGeneration
        Task {
            guard generation == session.siteGeneration, session.sceneIsActive else { return }
            await refresh(force: false)
        }
    }

    // MARK: - Commands and recovery

    private func matchesConfirmedHold(_ command: BatteryHoldCommand) -> Bool {
        guard case .restore(let id) = command else { return true }
        return state.response?.hold?.id == id
    }

    private func permits(_ command: BatteryHoldCommand) -> Bool {
        guard let session else { return false }
        if case .park(let choice) = command, !choice.isValid { return false }
        return session.canRequestAccountData && !session.requiresTeslaReconnect && !Task.isCancelled
            && matchesConfirmedHold(command) && state.statusIsCurrent(at: session.now())
    }

    func send(_ command: BatteryHoldCommand, onRefreshing: () -> Void = {}) async {
        if state.isRefreshing {
            onRefreshing()
            return
        }
        guard let session, permits(command), !state.isBusy,
              let holdAPI else { return }
        if state.needsRecheck {
            // Another window going inactive can leave this one with nothing polling, so check now.
            onRefreshing()
            return await refresh()
        }
        let generation = session.siteGeneration
        let siteID = session.selectedSiteID
        let previousHoldID = state.response?.hold?.id
        let startingDepartures = state.departures
        state.pendingCommand = command
        state.failure = nil
        defer {
            if generation == session.siteGeneration {
                state.pendingCommand = nil
                recheckBatteryHold(ifLeftSince: startingDepartures, keepsFailure: true)
            }
        }
        do {
            try await session.verifyCommandAccess?(siteID)
            guard generation == session.siteGeneration, permits(command) else { return }
            guard !state.needsRecheck else { return onRefreshing() }
            state.recovery = .sending(generation: generation)
            let result = try await holdAPI.sendBatteryHoldCommand(siteID: siteID, command: command)
                .validating(siteID: siteID, command: command)
            guard state.recovery == .sending(generation: generation) else { return }
            guard generation == session.siteGeneration, session.canRequestAccountData else {
                state.recovery = .confirmation(for: command, result: result, previousHoldID: previousHoldID)
                reconcileInterruptedCommand()
                return
            }
            state.recovery = nil
            state.requiresReserveChoice = false
            // Once a command succeeds, the old snapshot is no longer authoritative.
            // Reconcile from the DB while keeping duplicate commands disabled.
            state.isCurrent = false
            applyCommandResult(result, command: command, siteID: siteID, previousHoldID: previousHoldID)
            let departures = state.departures
            let response = try await holdAPI.fetchBatteryHold(siteID: siteID).validating(siteID: siteID)
            guard generation == session.siteGeneration, session.canRequestAccountData else { return }
            state.confirm(response, asOf: departures, at: session.now())
            session.reportBatteryHold(.refreshed(response), siteID: siteID)
        } catch {
            handleCommandFailure(error, generation: generation)
        }
    }

    private func handleCommandFailure(_ error: Error, generation: Int) {
        guard let session else { return }
        if generation == session.siteGeneration {
            state.recovery = nil
            handleError(error)
        } else if state.recovery == .sending(generation: generation) {
            state.recovery = .refresh
            reconcileInterruptedCommand()
        }
    }

    // Either verification or the command response can arrive first. Only re-read status.
    func reconcileInterruptedCommand() {
        guard let session, session.canRequestAccountData, state.recovery != nil else { return }
        if case .sending = state.recovery { return }
        let generation = session.siteGeneration
        Task {
            guard generation == session.siteGeneration, state.recovery != nil else { return }
            await refresh()
        }
    }

    private func confirmInterruptedCommand(using response: BatteryHoldResponse, siteID: String) {
        guard let recovery = state.recovery else { return }
        state.recovery = nil
        switch recovery {
        case .started(let id):
            if let hold = response.hold, hold.id == id, hold.status == .active {
                state.requiresReserveChoice = false
                session?.reportBatteryHold(.started(hold), siteID: siteID)
            }
        case .stopped(let id) where response.hold?.id != id:
            session?.reportBatteryHold(.stopped(holdID: id), siteID: siteID)
        default:
            break
        }
    }

    private func applyCommandResult(
        _ result: BatteryHoldCommandResult,
        command: BatteryHoldCommand,
        siteID: String,
        previousHoldID: Int?
    ) {
        if case .park = command {
            state.response = .init(hold: result.hold, notice: state.response?.notice)
            if let hold = result.hold { session?.reportBatteryHold(.started(hold), siteID: siteID) }
        } else if case .restore = command {
            state.response = .init(hold: nil, notice: state.response?.notice)
            if result.status == .succeeded, let previousHoldID {
                session?.reportBatteryHold(.stopped(holdID: previousHoldID), siteID: siteID)
            }
        }
    }

    func handleError(_ error: any Error) {
        if error as? PWUsageAPIError == .signInRequired {
            session?.batteryHoldSignInRequired()
            return
        }
        switch error as? PWUsageAPIError {
        case .requestRejected(_, "needs_reauth"):
            session?.batteryHoldRequiresReconnect(commandPermission: true)
            state.failure = .needsReauthentication
        case .requestRejected(_, "TESLA_CONNECTION_REQUIRED"):
            session?.batteryHoldRequiresReconnect(commandPermission: false)
            state.failure = .needsReauthentication
        case .requestRejected(503, "battery_saver_starts_paused"):
            state.failure = .startsPaused
        case .requestRejected(_, "reserve_sync_pending"):
            state.failure = .reserveSyncPending
        case .requestRejected(_, "needs_choice"):
            state.requiresReserveChoice = true
            state.failure = .needsChoice
        case .requestRejected(_, "no_soc"):
            state.failure = .noStateOfCharge
        case .requestRejected(_, "no_active_hold"):
            state.isCurrent = false
            state.failure = .noActiveHold
        default:
            // A failed command may have reached Tesla. Never blindly retry it.
            state.isCurrent = false
            state.failure = .unavailable
        }
    }

    // MARK: - Setup

    /// The setup sheet owns the result. Status refreshes never initiate this Tesla read.
    func readSetupReserve(siteID: String) async -> BatteryReserveReading? {
        guard let session, session.canRequestAccountData, session.selectedSiteID == siteID, !Task.isCancelled,
              state.canReadSetupReserve,
              let reader else { return nil }
        let generation = session.siteGeneration
        do {
            let reading = try await reader.fetchBatteryReserve(siteID: siteID)
            guard !Task.isCancelled, generation == session.siteGeneration, session.canRequestAccountData,
                  session.selectedSiteID == siteID, state.canReadSetupReserve,
                  reading.currentReserve(for: siteID, at: session.now()) != nil else { return nil }
            return reading
        } catch {
            // A failed optional preview must never affect command availability or expose provider errors.
            return nil
        }
    }
}

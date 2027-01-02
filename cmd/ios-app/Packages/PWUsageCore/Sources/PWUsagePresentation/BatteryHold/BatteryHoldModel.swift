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

    init(holdAPI: (any MobileBatteryHoldDataAPI)?, reader: (any BatteryReserveReadingAPI)?,
         session: any BatteryHoldSession) {
        self.holdAPI = holdAPI
        self.reader = reader
        self.session = session
    }

    func screen(for site: String) -> BatterySaverScreen {
        BatterySaverScreen(state: state, site: site, selected: session?.selectedSiteID,
                           generation: session?.siteGeneration ?? 0, authorized: session?.canRequestAccountData == true,
                           reconnect: session?.requiresTeslaReconnect == true)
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
            report(state.reconcile(response), siteID: siteID)
            session.reportBatteryHold(.refreshed(response), siteID: siteID)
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

    private func permits(_ command: BatteryHoldCommand, in session: any BatteryHoldSession) -> Bool {
        session.canRequestAccountData && !session.requiresTeslaReconnect && !Task.isCancelled
            && state.permits(command, at: session.now())
    }

    func send(_ command: BatteryHoldCommand, onRefreshing: () -> Void = {}) async {
        if state.isRefreshing {
            onRefreshing()
            return
        }
        guard let session, permits(command, in: session), !state.isBusy,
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
            guard generation == session.siteGeneration, permits(command, in: session) else { return }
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
            report(state.accept(result, command: command, previousHoldID: previousHoldID), siteID: siteID)
            let departures = state.departures
            let response = try await holdAPI.fetchBatteryHold(siteID: siteID).validating(siteID: siteID)
            guard generation == session.siteGeneration, session.canRequestAccountData else { return }
            state.confirm(response, asOf: departures, at: session.now())
            session.reportBatteryHold(.refreshed(response), siteID: siteID)
        } catch {
            handleCommandFailure(error, generation: generation)
        }
    }

    private func report(_ confirmation: BatteryHoldConfirmation?, siteID: String) {
        if let confirmation { session?.reportBatteryHold(confirmation, siteID: siteID) }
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

    func handleError(_ error: any Error) {
        switch state.reject(error) {
        case .signIn: session?.batteryHoldSignInRequired()
        case .reconnect(let permission): session?.batteryHoldRequiresReconnect(commandPermission: permission)
        case nil: break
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

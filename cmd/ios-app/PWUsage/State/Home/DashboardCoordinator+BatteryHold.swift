import Combine
import Foundation
import PWUsageCore

extension DashboardCoordinator {
    var isBatteryHoldSheetPresented: Bool {
        get { presentedSheet == .batteryHold }
        set {
            if newValue {
                presentedSheet = .batteryHold
            } else if presentedSheet == .batteryHold {
                presentedSheet = nil
            }
        }
    }

    /// Reads database-backed hold status without making a Tesla request.
    func refreshBatteryHold(force: Bool = true) async {
        guard canRequestAccountData, !Task.isCancelled, !batteryHold.isBusy,
              let holdAPI = api as? any MobileBatteryHoldDataAPI else { return }
        if case .sending = batteryHold.recovery { return }
        if !force, batteryHold.isCurrent, !batteryHold.needsRecheck, let fetchedAt = batteryHold.fetchedAt,
           (0 ..< 60).contains(now().timeIntervalSince(fetchedAt)) { return }
        let generation = siteGeneration
        let siteID = selectedSiteID
        let departures = batteryHold.departures
        batteryHold.isRefreshing = true
        defer {
            if generation == siteGeneration {
                batteryHold.isRefreshing = false
                recheckBatteryHold(ifLeftSince: departures)
            }
        }
        do {
            let response = try await holdAPI.fetchBatteryHold(siteID: siteID).validating(siteID: siteID)
            guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
            batteryHold.confirm(response, asOf: departures, at: now())
            confirmInterruptedCommand(using: response, siteID: siteID)
            reportBatteryHold(.refreshed(response), siteID: siteID)
            // A DB read cannot tell whether the Tesla token has command permission.
            if batteryHold.failure != .needsReauthentication && batteryHold.failure != .needsChoice {
                batteryHold.failure = nil
            }
        } catch {
            guard generation == siteGeneration, !Task.isCancelled else { return }
            batteryHold.isCurrent = false
            handleBatteryHoldError(error)
        }
    }

    /// Checks on return are skipped while a read or command is pending, so run one when that work ends.
    /// A read clears the failure message, so a rejected command waits for the next check instead.
    private func recheckBatteryHold(ifLeftSince departures: Int, keepsFailure: Bool = false) {
        if keepsFailure, batteryHold.failure != nil { return }
        guard sceneIsActive, batteryHold.needsRecheck, batteryHold.departures != departures else { return }
        let generation = siteGeneration
        Task {
            guard generation == siteGeneration, sceneIsActive else { return }
            await refreshBatteryHold(force: false)
        }
    }

    private func matchesConfirmedHold(_ command: BatteryHoldCommand) -> Bool {
        guard case .restore(let id) = command else { return true }
        return batteryHold.response?.hold?.id == id
    }

    private func permits(_ command: BatteryHoldCommand) -> Bool {
        if case .park(let choice) = command, !choice.isValid { return false }
        return canRequestAccountData && !requiresTeslaReconnect && !Task.isCancelled
            && matchesConfirmedHold(command) && batteryHold.statusIsCurrent(at: now())
    }

    func sendBatteryHoldCommand(_ command: BatteryHoldCommand, onRefreshing: () -> Void = {}) async {
        if batteryHold.isRefreshing {
            onRefreshing()
            return
        }
        guard permits(command), !batteryHold.isBusy,
              let holdAPI = api as? any MobileBatteryHoldDataAPI else { return }
        if batteryHold.needsRecheck {
            // Another window going inactive can leave this one with nothing polling, so check now.
            onRefreshing()
            return await refreshBatteryHold()
        }
        let generation = siteGeneration
        let siteID = selectedSiteID
        let previousHoldID = batteryHold.response?.hold?.id
        let startingDepartures = batteryHold.departures
        batteryHold.pendingCommand = command
        batteryHold.failure = nil
        defer {
            if generation == siteGeneration {
                batteryHold.pendingCommand = nil
                recheckBatteryHold(ifLeftSince: startingDepartures, keepsFailure: true)
            }
        }
        do {
            try await verifyCommandAccess?(siteID)
            guard generation == siteGeneration, permits(command) else { return }
            guard !batteryHold.needsRecheck else { return onRefreshing() }
            batteryHold.recovery = .sending(generation: generation)
            let result = try await holdAPI.sendBatteryHoldCommand(siteID: siteID, command: command)
                .validating(siteID: siteID, command: command)
            guard batteryHold.recovery == .sending(generation: generation) else { return }
            guard generation == siteGeneration, canRequestAccountData else {
                batteryHold.recovery = .confirmation(for: command, result: result, previousHoldID: previousHoldID)
                reconcileInterruptedCommand()
                return
            }
            batteryHold.recovery = nil
            batteryHold.requiresReserveChoice = false
            // Once a command succeeds, the old snapshot is no longer authoritative.
            // Reconcile from the DB while keeping duplicate commands disabled.
            batteryHold.isCurrent = false
            applyCommandResult(result, command: command, siteID: siteID, previousHoldID: previousHoldID)
            let departures = batteryHold.departures
            let response = try await holdAPI.fetchBatteryHold(siteID: siteID).validating(siteID: siteID)
            guard generation == siteGeneration, canRequestAccountData else { return }
            batteryHold.confirm(response, asOf: departures, at: now())
            reportBatteryHold(.refreshed(response), siteID: siteID)
        } catch {
            handleCommandFailure(error, generation: generation)
        }
    }

    private func handleCommandFailure(_ error: Error, generation: Int) {
        if generation == siteGeneration {
            batteryHold.recovery = nil
            handleBatteryHoldError(error)
        } else if batteryHold.recovery == .sending(generation: generation) {
            batteryHold.recovery = .refresh
            reconcileInterruptedCommand()
        }
    }

    // Either verification or the command response can arrive first. Only re-read status.
    func reconcileInterruptedCommand() {
        guard canRequestAccountData, batteryHold.recovery != nil else { return }
        if case .sending = batteryHold.recovery { return }
        Task {
            guard batteryHold.recovery != nil else { return }
            await refreshBatteryHold()
        }
    }

    private func confirmInterruptedCommand(using response: BatteryHoldResponse, siteID: String) {
        guard let recovery = batteryHold.recovery else { return }
        batteryHold.recovery = nil
        switch recovery {
        case .started(let id):
            if let hold = response.hold, hold.id == id, hold.status == .active {
                batteryHold.requiresReserveChoice = false
                reportBatteryHold(.started(hold), siteID: siteID)
            }
        case .stopped(let id) where response.hold?.id != id:
            reportBatteryHold(.stopped(holdID: id), siteID: siteID)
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
            batteryHold.response = .init(hold: result.hold, notice: batteryHold.response?.notice)
            if let hold = result.hold { reportBatteryHold(.started(hold), siteID: siteID) }
        } else if case .restore = command {
            batteryHold.response = .init(hold: nil, notice: batteryHold.response?.notice)
            if result.status == .succeeded, let previousHoldID {
                reportBatteryHold(.stopped(holdID: previousHoldID), siteID: siteID)
            }
        }
    }

    func reportBatteryHold(_ confirmation: BatteryHoldConfirmation, siteID: String) {
        let timeZone = today.response?.timeZone.identifier ?? bill.response?.site.timezone
            ?? activeTariffTimeline?.timezone ?? siteStore?.metadata(siteID: selectedSiteID)?.timezone
        batteryHoldActivityObserver?.batteryHoldConfirmed(confirmation, siteID: siteID, timeZone: timeZone)
    }

    func batteryHoldStateOfCharge(at date: Date) -> Double? {
        batteryHoldCharge(at: date)?.percent
    }

    func batteryHoldCharge(at date: Date) -> BatteryHoldCharge? {
        if let response = power.response, response.siteID == selectedSiteID, !power.isUnavailable {
            return BatteryHoldCharge(
                response.stateOfCharge, takenAt: response.sources.stateOfChargeAt, now: date
            )
        }
        guard !today.isUnavailable, let summary = todaySummary else { return nil }
        return BatteryHoldCharge(summary.latestBatterySoc, takenAt: summary.latestBatterySocAt, now: date)
    }

    func handleBatteryHoldError(_ error: any Error) {
        if error as? PWUsageAPIError == .signInRequired {
            authenticationInvalidated()
            isForeground = false
            stopTimer()
            return
        }
        switch error as? PWUsageAPIError {
        case .requestRejected(_, "needs_reauth"):
            requiresTeslaCommandReauthorization = true
            requiresTeslaReconnect = true
            batteryHold.failure = .needsReauthentication
        case .requestRejected(_, "TESLA_CONNECTION_REQUIRED"):
            requiresTeslaReconnect = true
            batteryHold.failure = .needsReauthentication
        case .requestRejected(503, "battery_saver_starts_paused"):
            batteryHold.failure = .startsPaused
        case .requestRejected(_, "reserve_sync_pending"):
            batteryHold.failure = .reserveSyncPending
        case .requestRejected(_, "needs_choice"):
            batteryHold.requiresReserveChoice = true
            batteryHold.failure = .needsChoice
        case .requestRejected(_, "no_soc"):
            batteryHold.failure = .noStateOfCharge
        case .requestRejected(_, "no_active_hold"):
            batteryHold.isCurrent = false
            batteryHold.failure = .noActiveHold
        default:
            // A failed command may have reached Tesla. Never blindly retry it.
            batteryHold.isCurrent = false
            batteryHold.failure = .unavailable
        }
    }
}

struct BatteryHoldCharge {
    let percent: Double
    let takenAt: Date

    init?(_ reported: Double?, takenAt: Date?, now: Date) {
        guard let takenAt, let percent = MobileLivePowerResponse.validatedStateOfCharge(
            reported, takenAt: takenAt, now: now
        ) else { return nil }
        self.percent = percent
        self.takenAt = takenAt
    }
}

extension DashboardCoordinator {
    /// The setup sheet owns the result. Status refreshes never initiate this Tesla read.
    func readSetupReserve(siteID: String) async -> BatteryReserveReading? {
        guard canRequestAccountData, selectedSiteID == siteID, !Task.isCancelled,
              batteryHold.canReadSetupReserve,
              let reader = api as? any BatteryReserveReadingAPI else { return nil }
        let generation = siteGeneration
        do {
            let reading = try await reader.fetchBatteryReserve(siteID: siteID)
            guard !Task.isCancelled, generation == siteGeneration, canRequestAccountData,
                  selectedSiteID == siteID, batteryHold.canReadSetupReserve,
                  reading.currentReserve(for: siteID, at: now()) != nil else { return nil }
            return reading
        } catch {
            // A failed optional preview must never affect command availability or expose provider errors.
            return nil
        }
    }
}

import Combine
import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Called by the foreground timer and lifecycle events. Missed intervals collapse to one request.
    func refreshDue() async {
        await refreshAll(trigger: .scheduled)
    }

    /// Refreshes live power readings followed by today's history and bill estimates.
    func refreshAll(
        trigger: RefreshTrigger, revalidatingHistory: Bool = false, showingBillEarly: Bool = false
    ) async {
        let generation = siteGeneration
        guard canStillRefresh(trigger: trigger, generation: generation) else { return }
        let start = scheduler.checkpoint()
        if trigger == .userGesture {
            scheduler.beginPull()
            retryFailedWaits(at: now())
        }
        defer { finishRefresh(trigger: trigger, generation: generation) }
        if showingBillEarly, bill.response == nil {
            launchBillTaskIfNeeded(trigger: trigger, requestTime: now(), generation: generation)
        }
        await refreshPower(force: trigger.skipsCadence)
        guard canStillRefresh(trigger: trigger, generation: generation) else { return }
        if trigger == .userGesture {
            await scheduler.waitForNonImportingToday()
            guard canStillRefresh(trigger: trigger, generation: generation) else { return }
        }
        let requestTime = now()

        startTodayTaskIfNeeded(
            trigger: trigger,
            revalidatingHistory: revalidatingHistory, since: start
        )
        guard await scheduler.wait(for: .today) else { return }
        guard canStillRefresh(trigger: trigger, generation: generation) else { return }

        let waitsForBill = await reconcileBillAfterToday(
            trigger: trigger, requestTime: requestTime,
            since: start, generation: generation
        )
        await finishBillAndTariffSync(waitsForBill: waitsForBill, generation: generation)
    }

    private func finishBillAndTariffSync(waitsForBill: Bool, generation: Int) async {
        guard generation == siteGeneration else { return }
        if !waitsForBill || scheduler[.bill] == nil {
            ensureTariffTimelineIfNeeded(generation: generation)
        }
        if waitsForBill {
            _ = await scheduler.wait(for: .bill)
        }
        guard generation == siteGeneration else { return }
        _ = await scheduler.wait(for: .tariffs)
    }

    private func finishRefresh(trigger: RefreshTrigger, generation: Int) {
        guard generation == siteGeneration else { return }
        if trigger == .userGesture { scheduler.endPull() }
        if canRequestAccountData, scheduler.summariesIdle, !Task.isCancelled {
            refreshSettled = true
        }
    }

    private func startTodayTaskIfNeeded(
        trigger: RefreshTrigger, revalidatingHistory: Bool,
        since start: DashboardRefreshScheduler.Checkpoint
    ) {
        guard scheduler.needsToday(since: start, forceImport: trigger == .userGesture,
                                   historyChanged: today.response?.status == .changed) else { return }
        let through = todayEnergyDataThrough
        let historyIsStale = through.map { now().timeIntervalSince($0) > 60 * 60 } ?? true
        let importIsPending = today.response?.status == .pending
        let usesShortInterval = (revalidatingHistory && historyIsStale) || importIsPending
        let interval = usesShortInterval ? Self.liveInterval : Self.summaryInterval
        guard trigger.skipsCadence || todayAwaitsFetch
            || today.cadence.isDue(at: cadenceNow(), interval: .seconds(interval)) else { return }
        refreshSettled = false
        requestToday(mode: trigger == .userGesture ? .force : .automatic)
    }

    private func ensureTariffTimelineIfNeeded(generation: Int) {
        guard generation == siteGeneration, scheduler[.tariffs] == nil, canFetchTariffs, canRequestAccountData,
              activeTariffTimeline == nil || tariffsAwaitsFetch else { return }
        scheduler.start(.tariffs) { [self] in
            _ = try? await revalidateTariffTimeline()
        }
    }

    /// Account, site and foreground still match the refresh that is running.
    /// Cancellation is deliberately absent: a cancelled waiter still finishes
    /// work it already committed to, such as a stale-bill recalculation.
    func canStillReconcile(trigger: RefreshTrigger, generation: Int) -> Bool {
        guard canRequestAccountData, generation == siteGeneration else { return false }
        return trigger != .scheduled || isForeground
    }

    func canStillRefresh(trigger: RefreshTrigger, generation: Int) -> Bool {
        // A cancelled caller (a refreshable view going away, a timer loop
        // stopping) must not start the next leg of the refresh.
        canStillReconcile(trigger: trigger, generation: generation) && !Task.isCancelled
    }

    typealias Endpoint = DashboardRefreshScheduler.Endpoint

    func handle(_ error: Error, generation: Int, endpoint: Endpoint) {
        guard generation == siteGeneration else { return }
        if error as? PWUsageAPIError == .signInRequired {
            authenticationInvalidated()
            requiresSignIn = true
            isForeground = false
            stopTimer()
            return
        }
        if error as? PWUsageAPIError == .requestRejected(statusCode: 409, message: "TESLA_CONNECTION_REQUIRED") {
            if endpoint == .power { livePowerNeedsConnection = true }
            requiresTeslaReconnect = true
            batteryHoldModel.connectionRequired()
        }
        switch endpoint {
        case .today:
            today.isUnavailable = true
        case .bill:
            bill.isUnavailable = true
        case .power:
            power.isUnavailable = true
        case .tariffs:
            tariffs.isUnavailable = true
        }
        markWaitFailed(endpoint)
    }

    func teslaConnectionRestored() {
        guard !livePowerNeedsConnection, !requiresTeslaCommandReauthorization else { return }
        if requiresTeslaReconnect { batteryHoldModel.connectionRestored() }
        requiresTeslaReconnect = false
    }

    /// Records a completed attempt on the endpoint's monotonic cadence. Callers
    /// record after a request finishes and never for an abandoned one, so a
    /// cancelled request cannot consume a retry window.
    func recordAttempt(_ endpoint: Endpoint) {
        let cadence = cadenceNow()
        switch endpoint {
        case .today:
            today.cadence.recordAttempt(at: cadence)
        case .bill:
            bill.cadence.recordAttempt(at: cadence)
        case .power:
            power.cadence.recordAttempt(at: cadence)
        case .tariffs:
            tariffs.cadence.recordAttempt(at: cadence)
        }
    }

    func isAbandonedRequest() -> Bool {
        Task.isCancelled
    }

    func startTimer() {
        scheduler.startTimer(interval: timerInterval) { [weak self] in
            guard let self, isForeground, canRequestAccountData else { return false }
            await refreshDue()
            return true
        }
    }

    func stopTimer() {
        scheduler.stopTimer()
    }

    func cancelInFlightRequests() {
        scheduler.reset()
        flowSyncTask?.cancel()
        flowSyncTask = nil
        solarAnalysis.cancelRefresh()
    }
}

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
            billStartedDuringRefresh: scheduler.alreadyRequestedBill(since: start),
            billNeedsRecovery: hasNewBillInputs(since: start),
            generation: generation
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

    private func hasNewBillInputs(since start: DashboardRefreshScheduler.Checkpoint) -> Bool {
        guard scheduler.historyAdvanced(since: start), scheduler.billPredatesHistory,
              !today.isUnavailable, let response = today.response else { return false }
        if response.status == .changed { return true }
        guard let todayThrough = todayEnergyDataThrough else { return false }
        return todayThrough > (bill.response?.sources.energyDataThrough ?? .distantPast)
    }

    /// Reconciles the bill request against the today refresh that just ran. Returns false
    /// when the caller must stop without waiting on the bill task.
    private func reconcileBillAfterToday(
        trigger: RefreshTrigger,
        requestTime: Date,
        billStartedDuringRefresh: Bool,
        billNeedsRecovery: Bool,
        generation: Int
    ) async -> Bool {
        // A pull waiting for the scheduled summary owns the bill check that
        // follows it. Recalculating here could bill both sides of that import.
        guard trigger != .scheduled || scheduler.manualRefreshCount == 0 else { return false }
        if !billStartedDuringRefresh {
            let billTrigger = billNeedsRecovery ? .automaticRecovery : trigger
            launchBillTaskIfNeeded(trigger: billTrigger, requestTime: requestTime, generation: generation)
        } else if scheduler.billPredatesHistory {
            // Another caller attempted the bill while today was still importing
            // history, so that bill is stale. Let it finish, then recalculate
            // once, whichever waiting refresh gets here first.
            _ = await scheduler.wait(for: .bill)
            // Cancellation is deliberately not checked here: the waiter already
            // committed to recalculating the stale bill, and abandoning it would
            // leave the billed history stale for a full cadence window.
            guard canStillReconcile(trigger: trigger, generation: generation),
                  trigger != .scheduled || scheduler.manualRefreshCount == 0 else { return false }
            if scheduler.billPredatesHistory {
                launchBillTaskIfNeeded(trigger: .userGesture, requestTime: now(), generation: generation)
            }
        }
        return true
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

    /// Refreshes the bill estimate, subject to the trigger's cadence.
    func refreshBill(trigger: RefreshTrigger) async {
        guard canRequestAccountData else { return }
        if trigger == .scheduled {
            guard isForeground else { return }
        }
        let generation = siteGeneration
        if trigger == .screenAppearance, scheduler[.bill] == nil {
            await scheduler.waitForPendingToday()
            guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
        }
        let requestTime = now()

        launchBillTaskIfNeeded(trigger: trigger, requestTime: requestTime, generation: generation)

        _ = await scheduler.wait(for: .bill)
    }

    /// Refreshes the bill after its billing day or tariff inputs changed. A request
    /// already running was computed from the old inputs, so it is dropped and a fresh one runs.
    func refreshBillDiscardingRunning() async {
        let generation = siteGeneration
        if let running = scheduler[.bill] {
            running.cancel()
            await running.value
        }
        guard generation == siteGeneration, !Task.isCancelled else { return }
        await refreshBill(trigger: .userGesture)
    }

    private func launchBillTaskIfNeeded(trigger: RefreshTrigger, requestTime: Date, generation: Int) {
        guard scheduler[.bill] == nil else { return }
        let cadence = cadenceNow()
        let due: Bool
        switch trigger {
        case .userGesture, .automaticRecovery: due = true
        case .screenAppearance:
            due = billAwaitsFetch || bill.cadence.isDue(at: cadence, interval: .seconds(Self.billMinimumInterval))
        case .scheduled:
            due = billAwaitsFetch || bill.cadence.isDue(at: cadence, interval: .seconds(Self.billInterval))
                || (energyDataIsAgingForForecast(at: requestTime)
                    && bill.cadence.isDue(at: cadence, interval: .seconds(Self.billMinimumInterval)))
        }
        guard due else { return }
        let siteID = selectedSiteID
        scheduler.start(.bill) { [self] in await performBill(siteID: siteID, generation: generation) }
    }

    /// A forecast is available and measured energy is nearly too old for the comparison.
    func energyDataIsAgingForForecast(at date: Date) -> Bool {
        guard solar.consumerConnection == .ready,
              let through = bill.response?.sources.energyDataThrough else { return false }
        return date.timeIntervalSince(through) >= Self.forecastEnergyDataRefreshAge
    }

    /// Whether the bill response on hand was fetched inside the appearance floor.
    func billIsFresh(at date: Date) -> Bool {
        guard let lastSuccess = bill.lastSuccess else { return false }
        let age = date.timeIntervalSince(lastSuccess)
        return age >= 0 && age < Self.billMinimumInterval
    }

    func refreshPower(force: Bool) async {
        guard canRequestAccountData else { return }
        if scheduler[.power] != nil {
            _ = await scheduler.wait(for: .power)
            return
        }
        let due = power.cadence.isDue(at: cadenceNow(), interval: .seconds(Self.livePowerInterval))
        guard force || ((due || powerAwaitsFetch) && livePowerIsVisible) else { return }
        let generation = siteGeneration
        let siteID = selectedSiteID
        scheduler.start(.power) { [self] in
            do {
                let response = try await api.fetchLivePower(siteID: siteID).validating(siteID: siteID)
                guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
                let successTime = now()
                power.response = response
                power.lastSuccess = successTime
                power.isRestored = false
                recordAttempt(.power)
                power.isUnavailable = false
                power.freshReadingWait = nil
                let persistPower = siteStore?.power(siteID: siteID) == nil || !isForeground
                siteStore?.storePower(response, at: successTime, persistToDisk: persistPower)
                livePowerNeedsConnection = false
                teslaConnectionRestored()
            } catch {
                guard !isAbandonedRequest() else { return }
                guard generation == siteGeneration, canRequestAccountData else { return }
                recordAttempt(.power)
                handle(error, generation: generation, endpoint: .power)
            }
        }
        _ = await scheduler.wait(for: .power)
    }

    /// Live power polls only while a selected screen shows it. Returning to one
    /// fetches a reading that fell due in the meantime, without waiting for the timer.
    func livePowerVisibilityChanged(_ isVisible: Bool) {
        guard isVisible != livePowerIsVisible else { return }
        livePowerIsVisible = isVisible
        guard isVisible, isForeground else { return }
        Task { await refreshPower(force: false) }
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
            batteryHold.failure = .needsReauthentication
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
        if requiresTeslaReconnect, batteryHold.failure == .needsReauthentication {
            batteryHold.failure = nil
        }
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

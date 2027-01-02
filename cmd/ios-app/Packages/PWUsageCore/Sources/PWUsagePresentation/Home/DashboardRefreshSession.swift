import Foundation
import PWUsageCore

/// A refresh cycle owns ordering and coalescing. The host runs requests and publishes responses.
@MainActor
protocol DashboardRefreshSession: DashboardReadings {
    var scheduler: DashboardRefreshScheduler { get }
    var timerInterval: Duration? { get }
    var now: () -> Date { get }
    var siteGeneration: Int { get }
    var isForeground: Bool { get }
    var canRequestAccountData: Bool { get }
    var refreshSettled: Bool { get set }
    var todayEnergyDataThrough: Date? { get }

    func refreshPower(force: Bool) async
    func startTodayTaskIfNeeded(trigger: DashboardRefreshTrigger, revalidatingHistory: Bool,
                                since start: DashboardRefreshScheduler.Checkpoint)
    func launchBillTaskIfNeeded(trigger: DashboardRefreshTrigger, requestTime: Date, generation: Int)
    func revalidateTariffTimeline() async throws -> SiteTariffsTimelineResponse?
}

extension DashboardRefreshSession {
    var pollingTimerIsActive: Bool { scheduler.timer != nil }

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

    /// Called by the foreground timer and lifecycle events. Missed intervals collapse to one request.
    func refreshDue() async {
        await refreshAll(trigger: .scheduled)
    }

    /// Refreshes live power readings followed by today's history and bill estimates.
    func refreshAll(
        trigger: DashboardRefreshTrigger, revalidatingHistory: Bool = false, showingBillEarly: Bool = false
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

    private func finishRefresh(trigger: DashboardRefreshTrigger, generation: Int) {
        guard generation == siteGeneration else { return }
        if trigger == .userGesture { scheduler.endPull() }
        if canRequestAccountData, scheduler.summariesIdle, !Task.isCancelled {
            refreshSettled = true
        }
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
    func canStillReconcile(trigger: DashboardRefreshTrigger, generation: Int) -> Bool {
        guard canRequestAccountData, generation == siteGeneration else { return false }
        return trigger != .scheduled || isForeground
    }

    func canStillRefresh(trigger: DashboardRefreshTrigger, generation: Int) -> Bool {
        // A cancelled caller (a refreshable view going away, a timer loop
        // stopping) must not start the next leg of the refresh.
        canStillReconcile(trigger: trigger, generation: generation) && !Task.isCancelled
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
    func reconcileBillAfterToday(
        trigger: DashboardRefreshTrigger,
        requestTime: Date,
        since start: DashboardRefreshScheduler.Checkpoint,
        generation: Int
    ) async -> Bool {
        switch BillRefreshPolicy.afterToday(
            trigger: trigger, scheduler: scheduler, since: start, needsRecovery: hasNewBillInputs(since: start)
        ) {
        case .yieldToPull: return false
        case .join: return true
        case .request(let billTrigger):
            launchBillTaskIfNeeded(trigger: billTrigger, requestTime: requestTime, generation: generation)
        case .reconcile:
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
}

import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct DashboardRefreshSessionTests {
    final class Session: DashboardLifecycle {
        var today = DashboardEndpointState<SiteTodayState>()
        var power = DashboardEndpointState<MobileLivePowerResponse>()
        var bill = DashboardEndpointState<MobileBillResponse>()
        var tariffs = DashboardEndpointState<SiteTariffsTimelineResponse>()
        var canFetchTariffs = true
        var activeTariffTimeline: SiteTariffsTimelineResponse?
        let cadenceNow: () -> ContinuousClock.Instant = { .now }
        let scheduler = DashboardRefreshScheduler()
        var timerInterval: Duration? = .milliseconds(20)
        var now: () -> Date = { Date(timeIntervalSince1970: 0) }
        var siteGeneration = 0
        var isForeground = true
        var canRequestAccountData: Bool { sessionVerified && !requiresSignIn }
        var sessionVerified = true
        var requiresSignIn = false
        var sceneIsActive = false
        var leftForegroundAt: Date?
        var livePowerIsVisible = false
        var usesServerAnalysis = false
        var requiresTeslaReconnect = false
        var launchSiteCheckHasFailed = false

        func leaveBatteryScreen() { events.append("leave") }
        func persistBackgroundReadings() { events.append("save") }
        func syncDashboardReminders() async { events.append("reminders") }
        func refreshServerAnalysis() async { events.append("analysis") }
        func restoreAnalysisScope() { events.append("scope") }
        func selectWidgetHome() { events.append("widget") }
        func suspendBatteryCommands() { events.append("suspend") }
        func endSiteRequests() {
            siteGeneration += 1
            scheduler.reset()
        }
        func cancelSitePlanning() { events.append("cancel") }
        func settleOfflinePlanning() { events.append("offline") }
        func resumeDeferredForecast() { events.append("forecast") }
        func resumeSiteCommands() { events.append("resume") }
        func restartSitePlanning() { events.append("planning") }

        var refreshSettled = false
        var todayEnergyDataThrough: Date?
        var events: [String] = []
        var onPower: () -> Void = {}

        func refreshPower(force: Bool) async {
            events.append(force ? "forced" : "power")
            onPower()
        }

        func startTodayTaskIfNeeded(trigger _: DashboardRefreshTrigger, revalidatingHistory _: Bool,
                                    since _: DashboardRefreshScheduler.Checkpoint) {
            scheduler.start(.today) { self.events.append("today") }
        }

        func launchBillTaskIfNeeded(trigger _: DashboardRefreshTrigger, requestTime _: Date, generation _: Int) {
            scheduler.start(.bill) { self.events.append("bill") }
        }

        func revalidateTariffTimeline() async throws -> SiteTariffsTimelineResponse? {
            events.append("tariffs")
            return nil
        }
    }

    @Test func pullRetriesFailedReadingsInOrder() async {
        let session = Session()
        session.settleOfflineReadings(at: .distantPast)
        await session.refreshAll(trigger: .userGesture)
        #expect(session.events == ["forced", "today", "bill"])
        #expect(session.scheduler.manualRefreshCount == 0)
        #expect(session.refreshSettled)
        #expect(session.todayAwaitsFetch && session.powerAwaitsFetch && session.billAwaitsFetch)
        #expect(session.tariffsAwaitsFetch)
    }

    @Test func changedGenerationStopsTheRemainingLegs() async {
        let session = Session()
        session.onPower = { [weak session] in
            session?.siteGeneration += 1
            session?.scheduler.reset()
        }
        await session.refreshAll(trigger: .userGesture)
        #expect(session.events == ["forced"])
        #expect(!session.refreshSettled)
        #expect(session.scheduler.manualRefreshCount == 0)
    }

    @Test func backgroundStopsScheduledWorkOnly() async {
        let session = Session()
        session.isForeground = false
        await session.refreshDue()
        #expect(session.events.isEmpty)
        await session.refreshAll(trigger: .automaticRecovery)
        #expect(session.events == ["forced", "today", "bill"])
    }

    @Test func repeatedArrivalPreservesWaitUntilFailure() {
        let session = Session()
        session.holdStaleReadings(at: .distantPast)
        session.markWaitFailed(.bill)
        session.holdStaleReadings(at: session.now())
        #expect(session.today.freshReadingWait?.since == .distantPast)
        #expect(session.bill.freshReadingWait?.since == session.now())
        #expect(session.tariffs.freshReadingWait?.since == .distantPast)
        session.canFetchTariffs = false
        session.holdStaleReadings(at: session.now())
        #expect(session.tariffs.freshReadingWait == nil)
    }

    @Test("A timer loop that leaves the foreground clears its own handle")
    func timerExitClearsPollingHandle() async throws {
        let coordinator = Session()
        coordinator.isForeground = true
        coordinator.startTimer()
        #expect(coordinator.pollingTimerIsActive)

        coordinator.isForeground = false
        try await eventually { !coordinator.pollingTimerIsActive }

        // The exit must leave startTimer usable; a stale handle made it a no-op.
        coordinator.isForeground = true
        coordinator.startTimer()
        #expect(coordinator.pollingTimerIsActive)
        coordinator.stopTimer()
    }

    @Test("A cancelled polling loop clears its handle")
    func cancelledTimerClearsItsHandle() async throws {
        let coordinator = Session()
        coordinator.isForeground = true
        coordinator.startTimer()
        coordinator.scheduler.timer?.cancel()

        try await eventually { !coordinator.pollingTimerIsActive }
    }

    @Test func accountLossDuringPowerStopsHistoryAndBilling() async {
        let session = Session()
        session.onPower = { [weak session] in session?.sessionVerified = false }
        await session.refreshAll(trigger: .userGesture)
        #expect(session.events == ["forced"])
        #expect(session.scheduler.manualRefreshCount == 0)
        #expect(!session.refreshSettled)
    }

    @Test func restoredAccessResetsAllCadencesWithoutDroppingWaits() {
        let session = Session()
        session.holdStaleReadings(at: session.now())
        func attempts() -> [ContinuousClock.Instant] {
            [session.today.cadence, session.power.cadence, session.bill.cadence,
             session.tariffs.cadence].compactMap(\.lastAttempt)
        }
        for endpoint in [DashboardRefreshScheduler.Endpoint.today, .power, .bill, .tariffs] {
            session.recordAttempt(endpoint)
        }
        #expect(attempts().count == 4)
        session.resetCadences()
        #expect(attempts().isEmpty)
        #expect(session.todayAwaitsFetch && session.powerAwaitsFetch)
        #expect(session.billAwaitsFetch && session.tariffsAwaitsFetch)
    }

    @Test func scheduledRefreshYieldsBillingToPullButStillChecksTariffs() async {
        let session = Session()
        session.scheduler.beginPull()
        defer { session.scheduler.endPull() }
        await session.refreshDue()
        #expect(session.events == ["power", "today", "tariffs"])
    }
}

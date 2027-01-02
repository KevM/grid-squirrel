import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Server solar analysis")
struct SolarAnalysisStateTests {
    @Test func restoresLastSnapshotOfflineOnlyForTheSameAccountAndSite() async throws {
        let api = AnalysisDashboardAPI()
        let store = makeStore()
        let original = coordinator(api, store: store)
        await original.solarAnalysis.refresh()
        let timestamp = try #require(original.solarAnalysis.snapshot?.computedAt)

        api.offline = true
        let restored = coordinator(api, store: store)
        await restored.solarAnalysis.refresh()
        #expect(restored.solarAnalysis.snapshot?.computedAt == timestamp)
        #expect(coordinator(api, account: "another-account", store: store).solarAnalysis.snapshot == nil)
        restored.selectSite("second")
        #expect(restored.solarAnalysis.snapshot == nil)
        restored.selectSite("first")
        #expect(restored.solarAnalysis.snapshot?.computedAt == timestamp)
    }

    @Test func lateResponseCannotReplaceAnotherSitesStateOrSurviveSignOut() async throws {
        let api = AnalysisDashboardAPI()
        api.holdRequests = true
        let subject = coordinator(api, store: makeStore())
        let first = Task { await subject.solarAnalysis.refresh() }
        try await eventually { api.pending != nil }
        subject.selectSite("second")
        api.completeRequest()
        await first.value
        #expect(subject.solarAnalysis.snapshot == nil)

        let second = Task { await subject.solarAnalysis.refresh() }
        try await eventually { api.pending != nil }
        subject.authenticationInvalidated()
        api.completeRequest()
        await second.value
        #expect(subject.solarAnalysis.snapshot == nil)
    }

    @Test func cancelledRequestCannotSaveAfterReturningToTheSameHome() async throws {
        let api = AnalysisDashboardAPI()
        let store = makeStore()
        let subject = coordinator(api, store: store)
        api.holdRequests = true
        let old = Task { await subject.solarAnalysis.refresh() }
        try await eventually { api.pending != nil }
        subject.selectSite("second")
        subject.selectSite("first")
        api.completeRequest()
        await old.value
        #expect(subject.solarAnalysis.state == .pending)
        #expect(coordinator(api, store: store).solarAnalysis.snapshot == nil)
    }

    @Test func failedSiteCheckStopsARefreshWithoutLosingTheOfflineReading() async throws {
        let api = AnalysisDashboardAPI()
        let store = makeStore()
        let subject = coordinator(api, store: store)
        await subject.solarAnalysis.refresh()
        let previous = try #require(subject.solarAnalysis.snapshot)
        api.holdRequests = true
        api.denied = true
        let stale = Task { await subject.solarAnalysis.refresh() }
        try await eventually { api.pending != nil }
        subject.launchSiteCheckFailed()
        api.completeRequest()
        await stale.value
        await subject.solarAnalysis.refresh()
        #expect(api.analysisRequests.count == 2)
        #expect(subject.solarAnalysis.snapshot == previous)
        #expect(coordinator(api, store: store).solarAnalysis.snapshot == previous)
    }

    @Test func signOutClearsTheScreenAndReverificationAllowsAnotherFetch() async {
        let api = AnalysisDashboardAPI()
        let subject = coordinator(api, store: makeStore())
        await subject.solarAnalysis.refresh()
        subject.authenticationInvalidated()
        await subject.solarAnalysis.refresh()
        #expect(subject.solarAnalysis.snapshot == nil)
        #expect(api.analysisRequests.count == 1)
        subject.authenticationRestored()
        await subject.solarAnalysis.refresh()
        #expect(api.analysisRequests.count == 2)
        #expect(subject.solarAnalysis.snapshot != nil)
    }

    @Test func pendingAnalysisAndAnalysisRefreshDoNotRequestHistory() async {
        let api = AnalysisDashboardAPI()
        api.returnsPending = true
        let subject = coordinator(api, store: makeStore())
        await subject.solarAnalysis.refresh()
        #expect(subject.solarAnalysis.state == .pending)
        #expect(api.analysisRequests == ["first"])
        #expect(api.historyRequests == 0)
    }

    @Test func presentsBillSavingsOnlyForTheBillCycleInTheSnapshot() async throws {
        let api = AnalysisDashboardAPI()
        let subject = coordinator(api, store: makeStore())
        await subject.solarAnalysis.refresh()
        let cycleStart = try #require(subject.solarAnalysis.snapshot?.savings?.cycleStart)
        let cycleEnd = try #require(subject.solarAnalysis.snapshot?.savings?.cycleEnd)
        let cycle = SavingsCycle(start: cycleStart, end: cycleEnd)
        #expect(subject.presentedSavings(forCycle: cycle).cycle?.daysWithData == 4)
        let changedEnd = SavingsCycle(start: cycleStart, end: cycleEnd.addingTimeInterval(86_400))
        #expect(subject.presentedSavings(forCycle: changedEnd) == .notReady(.serverPending))
        #expect(subject.presentedSavings().cycle?.daysWithData == 4)
    }

    @Test func dayScreenCatchesUpToTheBillWithoutLoadingOlderDays() async {
        let api = AnalysisDashboardAPI()
        let dayStart = Date(timeIntervalSince1970: 1_796_342_400)
        let now = dayStart.addingTimeInterval(3_600)
        let subject = DashboardCoordinator(siteID: "first", api: api, accountScopeID: "today", now: { now })
        let stale = day(start: dayStart, slots: 2, watts: 1)
        let fresh = day(start: dayStart, slots: 12, watts: 7)
        subject.today.response = SiteTodayState(
            timeZone: .gmt, localDate: stale.day, status: .current, day: stale, etag: "old", checkedAt: now
        )
        subject.bill.response = MobileBillResponse(
            version: 1, site: .init(id: "first", name: "Home", timezone: "UTC"),
            currentBill: .init(
                estimatedCost: 1, currency: "USD", cycleStart: dayStart, cycleEnd: .distantFuture, periods: []
            ),
            loadTiming: nil, tariffReattribution: nil,
            sources: .init(calculatedAt: now, energyDataThrough: now.addingTimeInterval(-300))
        )
        api.todayResponse = .init(timeZone: .gmt, status: .changed, day: fresh, etag: "new")

        await subject.dayScreenAppeared()

        #expect(subject.todayFlowDay?.solarWh.last(where: { $0 != nil }) == 7)
        #expect(api.todayRequests.map(\.mode) == [.checkOnly])
        #expect(api.historyRequests == 0)
    }

    private func day(start: Date, slots: Int, watts: Double) -> SiteDayRecord {
        let series = [Double?](repeating: watts, count: slots) + [Double?](repeating: nil, count: 288 - slots)
        return SiteDayRecord(
            day: "2026-12-04", dayStart: start, status: .open, fetchedAt: start,
            solarWh: series, loadWh: series, gridWh: series, batteryWh: series, batterySoc: series
        )
    }

    @Test func verifyingTheSessionLoadsAnalysisWithoutWaitingForTheNextPoll() async throws {
        let api = AnalysisDashboardAPI()
        let subject = coordinator(api, store: makeStore())
        subject.restoreLaunchCache(nil, sessionVerified: false)
        subject.scenePhaseChanged(isActive: true)
        await subject.solarAnalysis.refresh()
        #expect(api.analysisRequests.isEmpty)

        subject.authenticationRestored()
        try await eventually { subject.solarAnalysis.snapshot != nil }
        #expect(api.analysisRequests == ["first"])
    }

    private func makeStore() -> SolarAnalysisStore {
        SolarAnalysisStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    }

    private func coordinator(
        _ api: AnalysisDashboardAPI, account: String = "account", store: SolarAnalysisStore
    ) -> DashboardCoordinator {
        DashboardCoordinator(
            siteID: "first", api: api, accountScopeID: account, timerInterval: nil, solarAnalysisStore: store
        )
    }
}

@MainActor
private final class AnalysisDashboardAPI: SolarAnalysisStub, MobileDashboardDataAPI, SiteDaysAPI {
    var historyRequests = 0
    var todayRequests: [SiteTodayRefreshRequest] = []
    var todayResponse: SiteTodayRefreshResponse?

    func fetchSiteDays(siteID: String, from: String, changedSince: Date?) async throws -> SiteDaysResponse {
        historyRequests += 1
        throw URLError(.resourceUnavailable)
    }

    func fetchLivePower(siteID: String) async throws -> MobileLivePowerResponse {
        throw URLError(.resourceUnavailable)
    }

    func refreshToday(siteID: String, request: SiteTodayRefreshRequest) async throws -> SiteTodayRefreshResponse {
        todayRequests.append(request)
        if let todayResponse { return todayResponse }
        throw URLError(.resourceUnavailable)
    }

    func fetchBill(siteID: String) async throws -> MobileBillResponse {
        throw URLError(.resourceUnavailable)
    }
}

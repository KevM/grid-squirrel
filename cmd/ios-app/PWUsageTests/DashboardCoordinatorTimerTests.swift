import Foundation
@testable import PWUsage
import Testing

extension DashboardCoordinatorTests {
    @Test("Invalidation stops polling and queued work even without a scene transition")
    func invalidateBeforeRaise() async {
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(
            siteID: "home", api: api, now: Date.init, timerInterval: .seconds(60)
        )
        coordinator.scenePhaseChanged(isActive: true)
        #expect(coordinator.pollingTimerIsActive)
        let queued = coordinator.scheduler.schedule(.planning) { Issue.record("Retired planning request") }
        coordinator.authenticationInvalidated()
        await queued.value
        #expect(queued.isCancelled)
        #expect(!coordinator.isForeground)
        #expect(!coordinator.pollingTimerIsActive)
        #expect(!coordinator.canRequestAccountData)
        #expect(api.todaySiteIDs.isEmpty)
    }

    @Test("A site switch cancels old follow-ups without replacing the active timer")
    func switchRetainsPolling() async throws {
        let coordinator = DashboardCoordinator(
            siteID: "first", api: DashboardAPISpy(), now: Date.init, timerInterval: .seconds(60)
        )
        coordinator.scenePhaseChanged(isActive: true)
        defer { coordinator.scenePhaseChanged(isActive: false) }
        let original = try #require(coordinator.scheduler.timer)
        let queued = coordinator.scheduler.schedule(.solarAnalysis) { Issue.record("Old solar analysis") }
        coordinator.selectSite("second")
        await queued.value
        #expect(queued.isCancelled)
        #expect(coordinator.scheduler.timer == original)
        #expect(coordinator.selectedSiteID == "second")
    }

    @Test("Cancelling a refresh caller stops before the bill leg without throwing")
    func cancellingRefreshCallerStopsBeforeTheBill() async {
        let api = DashboardAPISpy()
        api.holdToday = true
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: api, now: { Date(timeIntervalSince1970: 0) }, timerInterval: nil
        )

        let caller = Task { await coordinator.refreshAll(trigger: .userGesture) }
        await api.waitUntilTodayRequestStarts()
        caller.cancel()
        api.resumeRequests()
        await caller.value

        #expect(coordinator.today.response != nil)
        #expect(api.billSiteIDs.isEmpty, "A cancelled refresh must not launch the next leg.")
    }

    @Test("A timer loop that leaves the foreground clears its own handle")
    func timerExitClearsPollingHandle() async throws {
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: DashboardAPISpy(),
            now: { Date(timeIntervalSince1970: 0) }, timerInterval: .milliseconds(20)
        )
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
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: DashboardAPISpy(),
            now: { Date(timeIntervalSince1970: 0) }, timerInterval: .milliseconds(20)
        )
        coordinator.isForeground = true
        coordinator.startTimer()
        coordinator.scheduler.timer?.cancel()

        try await eventually { !coordinator.pollingTimerIsActive }
    }
}

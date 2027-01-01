import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension DashboardCoordinatorTests {
    @Test("Saved history cannot dismiss the connection card, but a working live feed can")
    func liveConnectionRecovery() async {
        let clock = DashboardTestClock()
        let api = FastDashboardAPISpy(now: { clock.now })
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        await coordinator.refreshAll(trigger: .userGesture)
        api.powerError = PWUsageAPIError.requestRejected(statusCode: 409, message: "TESLA_CONNECTION_REQUIRED")
        await coordinator.refreshAll(trigger: .userGesture)
        #expect(coordinator.power.response != nil)
        #expect(coordinator.today.response != nil)
        #expect(coordinator.livePowerNeedsConnection)
        #expect(coordinator.requiresTeslaReconnect)

        api.powerError = nil
        await coordinator.refreshPower(force: true)
        #expect(!coordinator.livePowerNeedsConnection)
        #expect(!coordinator.requiresTeslaReconnect)
    }

    @Test("A new Home does not inherit another Home’s connection card")
    func liveConnectionIsSiteScoped() {
        let coordinator = DashboardCoordinator(siteID: "one", api: DashboardAPISpy(), timerInterval: nil)
        coordinator.handle(PWUsageAPIError.requestRejected(statusCode: 409, message: "TESLA_CONNECTION_REQUIRED"),
                           generation: coordinator.siteGeneration, endpoint: .power)
        #expect(coordinator.livePowerNeedsConnection)
        coordinator.selectSite("two")
        #expect(!coordinator.livePowerNeedsConnection)
    }

    @Test("Tesla reconnect keeps stored readings and app access while disabling live controls")
    func teslaReconnectPreservesStoredData() async {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()
        let stored = coordinator.today.response
        api.todayError = PWUsageAPIError.requestRejected(statusCode: 409, message: "TESLA_CONNECTION_REQUIRED")
        clock.advance(minutes: 30)
        await coordinator.refreshDue()
        #expect(coordinator.today.response == stored)
        #expect(!coordinator.requiresSignIn)
        #expect(coordinator.canRequestAccountData)
        #expect(coordinator.batteryHold.failure == .needsReauthentication)
        #expect(coordinator.requiresTeslaReconnect)
        api.todayError = nil
        clock.advance(minutes: 30)
        await coordinator.refreshDue()
        #expect(!coordinator.today.isUnavailable)
        #expect(!coordinator.requiresTeslaReconnect)
        #expect(coordinator.batteryHold.failure == nil)
    }
    @Test("Restoring authorization immediately retries a disconnected Tesla account")
    func reconnectImmediatelyRefreshes() async throws {
        let clock = DashboardTestClock()
        let api = DashboardAPISpy()
        api.todayError = PWUsageAPIError.requestRejected(statusCode: 409, message: "TESLA_CONNECTION_REQUIRED")
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshDue()
        #expect(coordinator.requiresTeslaReconnect)
        let attempts = api.todaySiteIDs.count
        api.todayError = nil
        coordinator.authenticationRestored()
        try await eventually { api.todaySiteIDs.count > attempts && !coordinator.requiresTeslaReconnect }
    }
    @Test("Confirming a reconnect is the app asking: one request, without forcing a history import")
    func reconnectConfirmationJoinsRestoredPoll() async throws {
        let clock = DashboardTestClock()
        let api = FastDashboardAPISpy(now: { clock.now })
        api.summary.todayError = PWUsageAPIError.requestRejected(statusCode: 409, message: "TESLA_CONNECTION_REQUIRED")
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshAll(trigger: .userGesture)
        #expect(coordinator.requiresTeslaReconnect)
        api.summary.todayError = nil
        api.holdPower = true
        let todayRequests = api.summary.todaySiteIDs.count
        let powerRequests = api.powerSiteIDs.count

        // Both the restored poll and the reconnect's confirmation park on the same power request.
        coordinator.authenticationRestored()
        let confirm = Task { await coordinator.refreshAll(trigger: .automaticRecovery) }
        try await eventually { api.powerSiteIDs.count > powerRequests }
        for _ in 0 ..< 5 { await Task.yield() }
        api.resumePower()
        await confirm.value

        #expect(!coordinator.requiresTeslaReconnect)
        try await staysTrue { api.summary.todaySiteIDs.count == todayRequests + 1 }
        #expect(api.summary.todayRequests.dropFirst(todayRequests).allSatisfy { $0.mode == .automatic })
    }

    @Test("A reconnect confirmation still waiting on power reuses a Today reading that landed meanwhile")
    func reconnectConfirmationReusesTodayThatFinishedDuringPowerWait() async throws {
        let clock = DashboardTestClock()
        let api = FastDashboardAPISpy(now: { clock.now })
        api.summary.todayError = PWUsageAPIError.requestRejected(statusCode: 409, message: "TESLA_CONNECTION_REQUIRED")
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, clock: clock, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.refreshAll(trigger: .userGesture)
        #expect(coordinator.requiresTeslaReconnect)
        api.summary.todayError = nil
        api.holdPower = true
        let todayRequests = api.summary.todaySiteIDs.count

        // The confirmation parks on power while another refresh's Today request lands first.
        let confirm = Task { await coordinator.refreshAll(trigger: .automaticRecovery) }
        try await eventually { api.pendingPower != nil }
        await coordinator.requestToday(mode: .automatic).value
        #expect(api.summary.todaySiteIDs.count == todayRequests + 1)
        api.resumePower()
        await confirm.value

        #expect(!coordinator.requiresTeslaReconnect)
        try await staysTrue { api.summary.todaySiteIDs.count == todayRequests + 1 }
    }

    @Test("Successful readings do not hide a missing Tesla command permission")
    func commandPermissionRequiresReconnect() async {
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.batteryHoldModel.handleError(
            PWUsageAPIError.requestRejected(statusCode: 409, message: "needs_reauth")
        )
        await coordinator.refreshAll(trigger: .userGesture)
        #expect(coordinator.requiresTeslaReconnect)
        #expect(!coordinator.livePowerNeedsConnection)
    }
    @Test("Site verification does not clear missing Tesla command permission")
    func siteVerificationPreservesCommandReauthorization() async {
        let api = DashboardAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.batteryHoldModel.handleError(
            PWUsageAPIError.requestRejected(statusCode: 409, message: "needs_reauth")
        )
        coordinator.authenticationRestored()
        await coordinator.refreshAll(trigger: .userGesture)
        #expect(coordinator.requiresTeslaReconnect)
        #expect(coordinator.requiresTeslaCommandReauthorization)
    }
}

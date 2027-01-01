import Foundation
@testable import PWUsage
import Testing

@MainActor
@Suite("Live power visibility")
struct LivePowerRefreshTests {
    @Test("Leaving the foreground before a queued catch-up cannot start a request")
    func backgroundBeforeCatchUp() async throws {
        let api = FastDashboardAPISpy(now: Date.init)
        let dashboard = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        dashboard.isForeground = true
        dashboard.livePowerVisibilityChanged(false)
        dashboard.livePowerVisibilityChanged(true)
        dashboard.scenePhaseChanged(isActive: false)
        try await staysTrue { api.powerSiteIDs.isEmpty }
    }

    @Test("A queued visibility change cannot refresh a different session")
    func staleCatchUp() async throws {
        let api = FastDashboardAPISpy(now: Date.init)
        let dashboard = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        dashboard.isForeground = true
        dashboard.livePowerVisibilityChanged(false)
        dashboard.livePowerVisibilityChanged(true)
        dashboard.siteGeneration += 1
        try await staysTrue { api.powerSiteIDs.isEmpty }
        await dashboard.refreshPower(force: false)
        #expect(api.powerSiteIDs == ["site-1"])
    }
}

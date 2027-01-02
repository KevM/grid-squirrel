import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

/// Full History behavior is in `FullHistoryModelTests`.
@MainActor
@Suite("Site history lifecycle")
struct SiteHistoryLifecycleTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-1")

    private func makeLifecycle(_ api: FakeFullHistoryAPI) -> SiteHistoryLifecycle {
        SiteHistoryLifecycle(fullHistory: FullHistoryModel(api: api))
    }

    @Test func activatingFollowsTheSiteAndStoppingForgetsIt() async throws {
        let lifecycle = makeLifecycle(FakeFullHistoryAPI())
        lifecycle.activate(scope: scope)
        #expect(lifecycle.lastScope == scope)
        lifecycle.stop()
        #expect(lifecycle.lastScope == nil)
        #expect(lifecycle.fullHistory.access == nil)
    }

    @Test func activatingForwardsToTheModelAndRunsNoWalk() async throws {
        let api = FakeFullHistoryAPI(activity: [.value(FakeFullHistoryAPI.sampleAccess)])
        let lifecycle = makeLifecycle(api)
        lifecycle.activate(scope: scope)
        try await eventually { lifecycle.fullHistory.access != nil }
        #expect(api.activityCalls == ["site-1"])
        #expect(api.optInCalls.isEmpty)
    }
}

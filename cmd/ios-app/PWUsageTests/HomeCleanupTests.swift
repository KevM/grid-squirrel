import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite
struct HomeCleanupTests {
    @Test(arguments: [true, false])
    func failedRemovalDoesNotSkipOtherStores(historyFails: Bool) async throws {
        var calls: [String] = []
        var retry = false
        let cleanup = HomeCleanup(
            clearWidgets: {
                calls.append("widgets")
                return retry || historyFails
            },
            endActivities: { calls.append("activities") },
            clearNotifications: { calls.append("notifications") },
            clearHistory: {
                calls.append("history")
                if !retry, historyFails { throw CocoaError(.fileWriteUnknown) }
            }
        )
        do {
            try await cleanup.run()
            Issue.record("A failed removal must block authorization")
        } catch is CocoaError {}
        #expect(calls == ["widgets", "activities", "notifications", "history"])
        retry = true
        calls = []
        try await cleanup.run()
        #expect(calls == ["widgets", "activities", "notifications", "history"])
    }

    @Test
    func queuedHistoryCannotRestartAfterSignOut() async throws {
        let name = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let api = FakeFullHistoryAPI(activity: [.value(FakeFullHistoryAPI.sampleAccess)])
        let lifecycle = SiteHistoryLifecycle(fullHistory: FullHistoryModel(api: api, defaults: defaults))
        let scope = SolarForecastSiteScope(accountScopeID: "first", siteID: "shared")
        defaults.set(true, forKey: "fullHistory.offerDismissed.shared")
        defaults.set(Date(), forKey: "fullHistory.doneSeen.shared")
        defaults.set(true, forKey: "preference")
        let queued = lifecycle.activate(scope: scope)
        lifecycle.stop()
        FullHistoryModel.clearNotices(in: defaults)
        await queued.value
        #expect(api.activityCalls.isEmpty)
        #expect(lifecycle.fullHistory.access == nil)
        #expect(defaults.object(forKey: "fullHistory.doneSeen.shared") == nil)
        #expect(!defaults.bool(forKey: "fullHistory.offerDismissed.shared"))
        #expect(defaults.bool(forKey: "preference"))
        await lifecycle.activate(scope: .init(accountScopeID: "second", siteID: "shared")).value
        #expect(api.activityCalls == ["shared"])
    }
}

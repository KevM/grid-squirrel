import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAppModelTests {
    @Test("Sign-out supersedes a suspended reload and clears the pending destination")
    func signOutDuringReload() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        api.holdSites = true
        let loading = Task { await model.openBatteryHold(siteID: "home") }
        try await waitUntil { api.siteFetchCount == 2 }
        await model.signOut()
        api.resumeSites()
        await loading.value
        #expect(model.screenState == .signedOut)
        #expect(model.coordinator == nil)
        #expect(model.pendingNavigation == nil)
        #expect(model.siteRequestCount == 0)
    }
}

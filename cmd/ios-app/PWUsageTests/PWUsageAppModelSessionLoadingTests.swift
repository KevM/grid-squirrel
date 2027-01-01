import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAppModelTests {
    private var updateGate: AppUpdateRequirement {
        AppUpdateRequirement(minVersion: "9.0", storeURL: nil, message: "Update required")
    }

    @Test("A superseded retry cannot restore an update gate or expire a replacement session", arguments: [true, false])
    func supersededUpdateRetry(requiresUpdate: Bool) async throws {
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let model = try makeModel(api: api)
        model.requireAppUpdate(updateGate)
        api.holdSites = true
        let retry = Task { await model.retryAfterUpdateRequired() }
        try await waitUntil { api.siteFetchCount == 1 }
        #expect(model.siteRequestCount == 1)
        api.holdSites = false
        await model.retryAfterUpdateRequired()
        #expect(model.requiredUpdate == nil)
        api.sitesError = requiresUpdate ? PWUsageAPIError.updateRequired(updateGate) : PWUsageAPIError.signInRequired
        api.resumeSites()
        await retry.value
        #expect(model.requiredUpdate == nil)
        #expect(model.screenState == .signedIn)
        #expect(model.selectedSiteID == "home")
        #expect(model.siteRequestCount == 0)
    }

    @Test("Failed update checks retain the gate until compatibility is confirmed")
    func retryUpdateAfterTransportFailure() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("home")], sitesError: URLError(.timedOut))
        let model = try makeModel(api: api)
        model.requireAppUpdate(updateGate)
        await model.retryAfterUpdateRequired()
        #expect(model.requiredUpdate == updateGate)
        #expect(model.siteRequestCount == 0)
        api.sitesError = nil
        await model.retryAfterUpdateRequired()
        #expect(model.requiredUpdate == nil)
        #expect(model.sessionVerified)
    }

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

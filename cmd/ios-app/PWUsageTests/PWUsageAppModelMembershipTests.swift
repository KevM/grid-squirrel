import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAppModelTests {
    @Test("A foreground check removes a home even on an idle tab",
          arguments: [AppTab.settings, .smartShift, .bill, .home])
    func foregroundMembership(tab: AppTab) async throws {
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        model.selectTab(tab)
        api.sites = []
        let count = api.siteFetchCount
        await model.checkForegroundMembership()
        #expect(api.siteFetchCount == count)
        model.sceneIsActive = true
        await model.checkForegroundMembership()
        #expect(model.screenState == .noSites)
        #expect(model.authService.isAuthenticated)
        #expect(api.cookieClearCount == 0)
        #expect(model.coordinator == nil)
    }

    @Test("Pull to refresh drops revoked cached data and stops before refreshing the old home")
    func manualMembership() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = SiteStore(fileURL: folder.appendingPathComponent("sites"))
        let api = ApplicationAPISpy(sites: [Self.site("a"), Self.site("b")])
        let model = try makeModel(api: api, siteStore: store)
        await model.bootstrap()
        let old = try #require(model.coordinator)
        let count = api.siteFetchCount
        #expect(await model.verifyRefreshAccess())
        #expect(api.siteFetchCount == count + 1)
        #expect(model.coordinator === old)
        api.sites = [Self.site("b")]
        await model.refreshDashboard()
        #expect(!old.canRequestAccountData)
        #expect(api.powerSiteIDs.isEmpty)
        #expect(model.selectedSiteID == "b")
        #expect(model.removedHomesMessage?.contains("Home a") == true)
        #expect(store.snapshot.sites == api.sites)
        #expect(store.accessFile.read()?.siteIDs == ["b"])
        #expect(api.cookieClearCount == 0)
    }

    @Test("A home 401 checks the account before signing out", arguments: [true, false])
    func deniedHome(expired: Bool) async throws {
        let api = ApplicationAPISpy(sites: [Self.site("a")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        let dashboard = try #require(model.coordinator)
        api.sites = []
        if expired { api.sitesError = PWUsageAPIError.signInRequired }
        api.powerError = PWUsageAPIError.signInRequired
        await dashboard.refreshPower(force: true)
        try await waitUntil { model.screenState == (expired ? .signedOut : .noSites) && !model.isSigningOut }
        #expect(model.authService.isAuthenticated == !expired)
        #expect(api.cookieClearCount == (expired ? 1 : 0))
        #expect(model.sites.isEmpty)
    }

    @Test("An unreachable home list stops a manual refresh without ending the account")
    func membershipOffline() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("a")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        api.sitesError = URLError(.timedOut)
        #expect(await !model.verifyRefreshAccess())
        #expect(!model.sessionVerified)
        #expect(model.authService.isAuthenticated)
        api.sitesError = nil
        #expect(await model.verifyRefreshAccess())
    }

    @Test("A pull that finishes after switching homes cannot refresh the new selection")
    func switchDuringCheck() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("a"), Self.site("b")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        let count = api.siteFetchCount
        api.holdSites = true
        defer { api.resumeSites() }
        let refresh = Task { await model.verifyRefreshAccess() }
        try await waitUntil { api.siteFetchCount > count }
        model.selectSite(Self.site("b"))
        api.resumeSites()
        #expect(await !refresh.value)
        #expect(model.selectedSiteID == "b")
    }

    @Test("A rejected home stays hidden if the account check cannot confirm removal")
    func uncertainDenial() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("a")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        let dashboard = try #require(model.coordinator)
        api.sitesError = URLError(.timedOut)
        api.powerError = PWUsageAPIError.signInRequired
        await dashboard.refreshPower(force: true)
        try await waitUntil { model.screenState == .unavailable && !model.solarCleanupPending }
        #expect(model.coordinator == nil)
        #expect(model.authService.isAuthenticated)
        #expect(api.cookieClearCount == 0)
    }
}

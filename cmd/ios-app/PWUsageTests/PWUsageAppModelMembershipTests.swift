import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAppModelTests {
    @Test("Membership refresh updates assignment only for the matching home and clears it offline")
    func assignmentNoticeRefresh() async throws {
        var home = Self.site("home")
        let cabin = Self.site("cabin")
        let api = ApplicationAPISpy(sites: [home, cabin])
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = SiteStore(fileURL: folder.appendingPathComponent("sites"))
        let model = try makeModel(api: api, siteStore: store)
        await model.bootstrap()
        home.homeAdminNoticeKey = "opaque"
        api.sites = [cabin, home]
        #expect(await model.verifyRefreshAccess())
        #expect(model.sites == [home, cabin])
        store.storeSites(model.sites)
        #expect(store.snapshot.sites.first?.homeAdminNoticeKey == nil)
        api.sites = [Self.site("home"), cabin]
        #expect(await model.verifyRefreshAccess())
        #expect(model.sites.first?.homeAdminNoticeKey == nil)
        api.sites = [home, cabin]
        #expect(await model.verifyRefreshAccess())
        model.enterOfflineMode()
        #expect(model.sites.first?.homeAdminNoticeKey == nil)
    }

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

    @Test("A refresh check belongs to one home and refuses once another is selected")
    func refreshCheckFollowsHome() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("a"), Self.site("b")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        let dashboard = try #require(model.coordinator)
        let check = HomeRefreshCheck(model: model, coordinator: dashboard, siteID: "a")
        #expect(check == HomeRefreshCheck(model: model, coordinator: dashboard, siteID: "a"))
        #expect(check != HomeRefreshCheck(model: model, coordinator: dashboard, siteID: "b"))
        #expect(await check())
        model.selectSite(Self.site("b"))
        let checks = api.siteFetchCount
        #expect(await !check())
        #expect(api.siteFetchCount == checks)
    }

    @Test("Battery Saver retry rechecks membership after a transient outage", arguments: [true, false])
    func retryBatterySaver(removed: Bool) async throws {
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        let dashboard = try #require(model.coordinator)
        api.sitesError = URLError(.timedOut)
        model.sceneIsActive = true
        await model.checkForegroundMembership()
        #expect(!dashboard.canRequestAccountData)
        api.sitesError = nil
        if removed { api.sites = [] }
        let checks = api.siteFetchCount
        let sheet = BatteryHoldSheet(coordinator: dashboard, site: Self.site("home"))
        await sheet.refreshData(verify: HomeRefreshCheck(model: model, coordinator: dashboard, siteID: "home"))
        #expect(api.siteFetchCount > checks)
        #expect(dashboard.batteryHold.isCurrent == !removed)
        #expect(model.screenState == (removed ? .noSites : .signedIn))
        #expect(api.holdCommands.isEmpty)
    }

    @Test("A rejected home cannot relaunch offline while account status is pending or after a network loss")
    func rejectedHomeDuringGate() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("sites")
        let defaults = makeDefaults()
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let ready = AuthStatus(gate: .ready, accountsSignIn: true)
        let accounts = AccountsAPIGateFake([ready])
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api,
                                    userDefaults: defaults, siteStore: SiteStore(fileURL: url), accountsAPI: accounts)
        await model.bootstrap()
        model.networkPathChanged(available: true)
        let dashboard = try #require(model.coordinator)
        accounts.holdStatuses = true
        api.powerError = PWUsageAPIError.signInRequired
        api.sitesError = URLError(.timedOut)
        await dashboard.refreshPower(force: true)
        try await waitUntil { accounts.heldStatusCount == 1 }
        #expect(SiteStore(fileURL: url).accessFile.read() == nil)
        model.networkPathChanged(available: false)
        accounts.resumeStatus(0, with: ready)
        try await waitUntil { model.siteRequestCount == 0 && model.screenState == .unavailable }
        let restored = try makeModel(api: api, siteStore: SiteStore(fileURL: url), userDefaults: defaults)
        #expect(restored.coordinator == nil)
        #expect(restored.sites.isEmpty)
        #expect(api.cookieClearCount == 0)
    }

    @Test("A failed manual check interrupts the idle schedule and backs off until verified")
    func manualMembershipRetry() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        model.sceneIsActive = true
        api.sitesError = PWUsageAPIError.recoverableServerError(statusCode: 503)
        #expect(!model.needsMembershipRetry)
        #expect(await !model.verifyRefreshAccess())
        #expect(model.needsMembershipRetry)
        var delays: [Duration] = []
        await model.watchMembership { delay in
            delays.append(delay)
            if delays.count == 2 { api.sitesError = nil }
            if delays.count == 3 { throw CancellationError() }
        }
        #expect(delays == [.seconds(20), .seconds(40), .seconds(300)])
        #expect(model.coordinator?.canRequestAccountData == true)
    }

    @Test("An idle server error retries soon and recovers without another path change")
    func idleMembershipRetry() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        model.sceneIsActive = true
        api.sitesError = PWUsageAPIError.recoverableServerError(statusCode: 503)
        var delays: [Duration] = []
        await model.watchMembership { delay in
            delays.append(delay)
            if delays.count == 2 { api.sitesError = nil }
            if delays.count == 3 { throw CancellationError() }
        }
        #expect(delays == [.seconds(300), .seconds(20), .seconds(300)])
        #expect(model.coordinator?.canRequestAccountData == true)
    }
}

extension PWUsageAppModelTests {
    @Test("Trips opened offline start once after the same home is verified", arguments: [true, false])
    func openTripsOffline(removed: Bool) async throws {
        let api = ApplicationAPISpy(sites: [Self.site("a"), Self.site("b")])
        let app = try makeModel(api: api)
        await app.bootstrap()
        let dashboard = try #require(app.coordinator)
        api.sitesError = URLError(.timedOut)
        #expect(await !app.verifyRefreshAccess())
        let trips = TripsAPIStub()
        let sheet = EvTripsPresentation(calendar: dashboard.evCalendar, siteID: "a", jobID: "car", api: trips)
        let offline = sheet.model
        await offline.reload()
        guard case .failed = offline.phase else { Issue.record("Expected a retry action"); return }
        sheet.resumeIfVerified()
        #expect(sheet.model === offline)
        api.sitesError = nil
        if removed { api.sites = [Self.site("b")] }
        let verified = await app.verifyRefreshAccess()
        #expect(verified == !removed)
        sheet.resumeIfVerified()
        await offline.reload()
        #expect(trips.fetchCount == 0)
        let current = sheet.model
        #expect((current === offline) == removed)
        await current.reload()
        #expect(trips.fetchCount == (removed ? 0 : 1))
        if !removed { #expect(current.phase == .ready) }
        sheet.resumeIfVerified()
        #expect(sheet.model === current)
    }

    @Test("Open trips recover only for the same verified home", arguments: [true, false])
    func retryOpenTrips(removed: Bool) async throws {
        let api = ApplicationAPISpy(sites: [Self.site("a"), Self.site("b")])
        let app = try makeModel(api: api)
        await app.bootstrap()
        let dashboard = try #require(app.coordinator)
        let trips = TripsAPIStub()
        let sheet = EvTripsPresentation(calendar: dashboard.evCalendar, siteID: "a", jobID: "car", api: trips)
        let original = sheet.model
        trips.fetchFailure = URLError(.timedOut)
        await original.reload()
        guard case .failed = original.phase else { Issue.record("Expected failed load"); return }
        trips.fetchFailure = nil
        trips.holdFetch = true
        let delayed = Task { await original.reload() }
        defer { trips.releaseFetches() }
        try await waitUntil { trips.heldFetchCount == 1 }
        api.sitesError = URLError(.timedOut)
        #expect(await !app.verifyRefreshAccess())
        sheet.resumeIfVerified()
        #expect(sheet.model === original)
        api.sitesError = nil
        if removed { api.sites = [Self.site("b")] }
        let verified = await app.verifyRefreshAccess()
        #expect(verified == !removed)
        trips.holdFetch = false
        sheet.resumeIfVerified()
        await original.reload()
        #expect(trips.fetchCount == 2)
        if removed {
            #expect(sheet.model === original)
        } else {
            let replacement = sheet.model
            #expect(replacement !== original)
            #expect(replacement.jobID == "car")
            await replacement.reload()
            #expect(replacement.phase == .ready)
            sheet.resumeIfVerified()
            #expect(sheet.model === replacement)
        }
        trips.releaseFetches()
        await delayed.value
        #expect(original.phase != .ready)
    }
}

import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Background solar forecast refresh", .serialized)
struct BackgroundSolarForecastTests {
    @Test("Refresh revalidates the saved site without loading the dashboard")
    func headlessRefresh() async throws {
        let harness = try await BackgroundForecastHarness()
        let refreshed = await harness.model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
        )
        #expect(refreshed)
        #expect(await harness.provider.refreshes == 1)
        #expect(harness.api.siteFetches == 1)
        #expect(harness.model.coordinator == nil)
        #expect(!harness.model.sessionVerified)
    }

    @Test("Foreground restores the remaining home after background revocation")
    func secondaryHomeRemoved() async throws {
        let harness = try await BackgroundForecastHarness(cacheSites: true)
        let model = harness.model
        harness.api.sites.append(MobileSite(id: "site-b", name: "Cabin", utility: "Test"))
        await model.bootstrap()
        try #require(model.offlineAccess?.siteIDs.count == 2)
        harness.api.sites.removeLast()
        let refreshed = await model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
        )
        #expect(!refreshed)
        #expect(model.coordinator == nil)
        #expect(model.offlineAccess == nil)
        await model.refreshGateAfterForeground()
        #expect(model.screenState == .signedIn)
        #expect(model.sessionVerified)
        #expect(model.selectedSiteID == "site-a")
        #expect(model.offlineAccess?.siteIDs == ["site-a"])
    }

    @Test("Revocation during a suspended foreground check recovers without another activation")
    func secondaryHomeRemovedDuringForeground() async throws {
        let ready = AuthStatus(gate: .ready, accountsSignIn: true)
        let accounts = AccountsAPIGateFake([ready])
        let harness = try await BackgroundForecastHarness(cacheSites: true, accounts: accounts)
        let model = harness.model
        harness.api.sites.append(MobileSite(id: "site-b", name: "Cabin", utility: "Test"))
        await model.bootstrap()
        try #require(model.offlineAccess?.siteIDs.count == 2)
        accounts.holdStatuses = true
        model.sceneIsActive = true
        let foreground = Task { await model.refreshGateAfterForeground() }
        try await eventually { accounts.heldStatusCount == 1 }
        accounts.holdStatuses = false
        harness.api.sites.removeLast()
        let refreshed = await model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
        )
        accounts.resumeStatus(0, with: ready)
        await foreground.value
        try await eventually { model.sessionVerified }
        #expect(!refreshed)
        #expect(model.screenState == .signedIn)
        #expect(model.sessionVerified)
        #expect(model.offlineAccess?.siteIDs == ["site-a"])
    }

    @Test("A stale sites fetch cannot block recovery after background revocation")
    func secondaryHomeRemovedDuringSitesFetch() async throws {
        let harness = try await BackgroundForecastHarness(cacheSites: true)
        let model = harness.model
        harness.api.sites.append(MobileSite(id: "site-b", name: "Cabin", utility: "Test"))
        await model.bootstrap()
        try #require(model.offlineAccess?.siteIDs.count == 2)
        model.sceneIsActive = true
        harness.api.holdNextSites = true
        let stale = Task { await model.refreshGateAfterForeground() }
        try await eventually { harness.api.heldSites != nil }
        model.scenePhaseChanged(isActive: false)
        harness.api.sites.removeLast()
        let refreshed = await model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
        )
        model.sceneIsActive = true
        await model.refreshGateAfterForeground()
        #expect(model.sessionVerified)
        harness.api.heldSites?.resume()
        await stale.value
        #expect(!refreshed)
        #expect(model.screenState == .signedIn)
        #expect(model.offlineAccess?.siteIDs == ["site-a"])
    }

    @Test("Background expiry restores a verified dashboard on the next foreground")
    func expiredAccessWhileInactive() async throws {
        let harness = try await BackgroundForecastHarness(cacheSites: true)
        let model = harness.model
        await model.bootstrap()
        let expiry = try #require(model.offlineAccess?.expiresAt)
        model.scenePhaseChanged(isActive: false)
        let fetches = harness.api.siteFetches
        harness.api.clock.set(expiry)
        await model.refreshBackgroundForecast()
        #expect(model.expiredAccess != nil)
        let refreshed = await model.refreshBackgroundForecast(using: harness.api, now: expiry, lowPowerMode: false)
        #expect(!refreshed)
        #expect(harness.api.siteFetches == fetches)
        #expect(model.offlineAccess == nil)
        #expect(model.coordinator == nil)
        model.sceneIsActive = true
        await model.refreshGateAfterForeground()
        #expect(model.screenState == .signedIn)
        #expect(model.sessionVerified)
        #expect(model.selectedSiteID == "site-a")
        #expect(model.offlineAccess?.verifiedAt == expiry)
    }

    @Test("Automatic provider refreshes background forecast")
    func automaticProviderIgnoresSavedCredentials() async throws {
        let harness = try await BackgroundForecastHarness()
        let refreshed = await harness.model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
        )
        #expect(refreshed)
        #expect(await harness.provider.refreshes == 1)
    }

    @Test("Background refresh accepts an existing manual setup without detected panels")
    func manualLayoutPersistsForBackgroundForecast() async throws {
        let harness = try await BackgroundForecastHarness()
        let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
        try await harness.records.remove(scope: scope)
        try await harness.records.setLocation(SolarProviderFixture.location, scope: scope)
        try await harness.records.setManualLayout(ManualSolarLayoutFixtures.layout(), scope: scope)
        let refreshed = await harness.model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
        )
        #expect(refreshed)
        let request = try #require(await harness.provider.requests.first)
        #expect(request.location == SolarProviderFixture.location)
        #expect(request.layout?.isManual == true)
        #expect(harness.api.siteFetches == 1)
        #expect(harness.api.planningContextFetches == 1)
        #expect(harness.model.coordinator == nil)
    }

    @Test("Missing layout does not refresh")
    func missingLayoutUsesHistory() async throws {
        let harness = try await BackgroundForecastHarness()
        let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
        try await harness.records.remove(scope: scope)
        try await harness.records.setLocation(SolarProviderFixture.location, scope: scope)
        #expect(await !harness.model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
        ))
        #expect(await harness.provider.refreshes == 0)
    }

    @Test("An automatic forecast failure returns false")
    func failedAutomaticUsesHistory() async throws {
        let harness = try await BackgroundForecastHarness()
        await harness.provider.setFailing(true)
        #expect(await !harness.model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
        ))
        #expect(await harness.provider.refreshes == 1)
    }

    @Test("Low Power Mode and missing account do not issue requests")
    func ineligibleRefresh() async throws {
        let harness = try await BackgroundForecastHarness()
        #expect(await !harness.model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: true
        ))
        harness.defaults.removeObject(forKey: PWUsageAppModel.accountScopeDefaultsKey)
        #expect(await !harness.model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
        ))
        #expect(harness.api.siteFetches == 0)
        #expect(await harness.provider.refreshes == 0)
        #expect(harness.defaults.string(forKey: PWUsageAppModel.accountScopeDefaultsKey) == nil)
    }

    @Test("A revoked site or missing layout cannot fetch weather")
    func revokedSite() async throws {
        let harness = try await BackgroundForecastHarness()
        harness.api.sites = []
        #expect(await !harness.model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
        ))
        harness.api.sites = [MobileSite(id: "site-a", name: "Home", utility: "Test")]
        let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
        try await harness.records.remove(scope: scope)
        #expect(await !harness.model.refreshBackgroundForecast(
            using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
        ))
        #expect(await harness.provider.refreshes == 0)
    }

    enum SessionChange: CaseIterable {
        case signOut, switchHome, reverify
    }

    @Test("Replacing background access during a request prevents publication", arguments: SessionChange.allCases)
    func accountFence(change: SessionChange) async throws {
        let harness = try await BackgroundForecastHarness()
        harness.api.holdPlanningContext = true
        let refresh = Task {
            await harness.model.refreshBackgroundForecast(
                using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
            )
        }
        try await eventually { harness.api.planningContextFetches == 1 }
        switch change {
        case .signOut: harness.defaults.removeObject(forKey: PWUsageAppModel.accountScopeDefaultsKey)
        case .switchHome: harness.defaults.set("site-b", forKey: PWUsageAppModel.selectedSiteDefaultsKey)
        case .reverify: _ = harness.model.claimSiteInstall()
        }
        harness.api.resumePlanningContext()
        #expect(await !refresh.value)
        #expect(await harness.provider.refreshes == 0)
    }

    @Test("A rejected background session clears the saved account, an offline check keeps it")
    func backgroundSessionCheck() async throws {
        let harness = try await BackgroundForecastHarness()
        harness.api.sitesError = URLError(.notConnectedToInternet)
        let model = harness.model
        let now = harness.api.clock.now()
        #expect(await !model.refreshBackgroundForecast(using: harness.api, now: now, lowPowerMode: false))
        #expect(harness.defaults.string(forKey: PWUsageAppModel.accountScopeDefaultsKey) != nil)
        harness.api.sitesError = PWUsageAPIError.signInRequired
        #expect(await !model.refreshBackgroundForecast(using: harness.api, now: now, lowPowerMode: false))
        #expect(harness.defaults.string(forKey: PWUsageAppModel.accountScopeDefaultsKey) == nil)
        #expect(harness.defaults.string(forKey: PWUsageAppModel.selectedSiteDefaultsKey) == nil)
        #expect(await harness.provider.refreshes == 0)
    }

    @Test("Cancelled work never requests weather")
    func cancellation() async throws {
        let harness = try await BackgroundForecastHarness()
        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return await harness.model.refreshBackgroundForecast(
                using: harness.api, now: harness.api.clock.now(), lowPowerMode: false
            )
        }
        #expect(await !task.value)
        #expect(harness.api.siteFetches == 0)
    }
}

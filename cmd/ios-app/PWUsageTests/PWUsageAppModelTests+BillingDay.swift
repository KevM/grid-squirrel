import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAppModelTests {
    private static func unconfirmedSite(_ id: String) -> MobileSite {
        MobileSite(id: id, name: "Home \(id)", utility: "Utility", billingDay: 1, billingDayConfirmed: false)
    }

    @Test("Billing updates retain current metadata and ignore homes added after the fetch started")
    func billingMergeKeepsInstalledHomes() {
        let refresh = BillingDayRefresh(sites: [Self.unconfirmedSite("a"), Self.site("removed")])
        var renamed = MobileSite(id: "a", name: "New name", utility: "Local", billingDayConfirmed: false)
        renamed.homeAdminNoticeKey = "notice"
        let added = Self.unconfirmedSite("added")
        let fetched = [Self.site("a").settingBillingDay(10), Self.site("removed"), added.settingBillingDay(3)]
        #expect(refresh.merging(fetched, into: [renamed, added]) == [renamed.settingBillingDay(10), added])
    }

    @Test("A different home's billing update does not reload the selected bill")
    func refreshOnlyChangedBill() async throws {
        let first = Self.unconfirmedSite("a")
        let second = Self.unconfirmedSite("b")
        let api = ApplicationAPISpy(sites: [first, second])
        let model = try makeModel(api: api)
        await model.bootstrap()
        let requests = api.billSiteIDs
        api.sites = [first, second.settingBillingDay(12)]
        await model.refreshBillingDays()
        #expect(model.sites == api.sites)
        #expect(api.billSiteIDs == requests)
    }

    @Test("A superseded site lookup cannot apply an older billing response")
    func supersededBillingRefresh() async throws {
        let home = Self.unconfirmedSite("a")
        let api = ApplicationAPISpy(sites: [home])
        let model = try makeModel(api: api)
        await model.bootstrap()
        api.holdSites = true
        let refresh = Task { await model.refreshBillingDays() }
        try await eventually { api.siteFetchCount == 2 }
        _ = model.claimSiteInstall()
        api.sites = [home.settingBillingDay(20)]
        api.resumeSites()
        await refresh.value
        #expect(model.sites == [home])
    }

    @Test("Saving the billing day posts it and marks the selected site confirmed")
    func savingBillingDayConfirmsSite() async throws {
        let api = ApplicationAPISpy(sites: [Self.unconfirmedSite("site-1")])
        let model = try makeModel(api: api)
        await model.bootstrap()

        try await model.saveBillingDay(15, siteID: "site-1")

        #expect(api.billingDayCalls.map(\.day) == [15])
        #expect(api.billingDayCalls.map(\.siteID) == ["site-1"])
        let site = try #require(model.sites.first)
        #expect(site.billingDay == 15)
        #expect(site.billingDayConfirmed)
    }

    @Test("A failed save leaves the site unchanged and throws")
    func failedSaveLeavesSiteUnchanged() async throws {
        let api = ApplicationAPISpy(sites: [Self.unconfirmedSite("site-1")])
        api.billingDayError = PWUsageAPIError.recoverableServerError(statusCode: 503)
        let model = try makeModel(api: api)
        await model.bootstrap()

        await #expect(throws: PWUsageAPIError.recoverableServerError(statusCode: 503)) {
            try await model.saveBillingDay(15, siteID: "site-1")
        }
        #expect(model.sites.first?.billingDay == 1)
        #expect(model.sites.first?.billingDayConfirmed == false)
    }

    @Test("A site outside the account list is never saved to the list")
    func unknownSiteIsNotInserted() async throws {
        let api = ApplicationAPISpy(sites: [Self.unconfirmedSite("site-1")])
        let model = try makeModel(api: api)
        await model.bootstrap()

        try await model.saveBillingDay(9, siteID: "elsewhere")

        #expect(model.sites.map(\.id) == ["site-1"])
        #expect(model.sites.first?.billingDayConfirmed == false)
    }

    @Test("The demo saves a billing day in memory without showing the first-run prompt")
    func demoSavesInMemoryWithoutPrompt() async throws {
        let api = DemoAPI()
        let model = PWUsageAppModel(
            configuration: try Self.makeConfiguration(), api: api, userDefaults: makeDefaults(), isDemo: true)
        await model.bootstrap()
        #expect(model.billingDayPromptSite == nil)

        try await model.saveBillingDay(15, siteID: DemoFixtures.site.id)

        #expect(model.sites.first?.billingDay == 15)
        #expect(model.sites.first?.billingDayConfirmed == true)
        #expect(model.coordinator?.billingDay == 15)
        #expect(model.billingDayPromptSite == nil)
    }

    @Test("The prompt is for the selected unconfirmed site and clears once it is saved")
    func promptFollowsSelectedSite() async throws {
        let api = ApplicationAPISpy(sites: [Self.unconfirmedSite("site-1"), Self.site("site-2")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        #expect(model.billingDayPromptSite?.id == "site-1")

        try await model.saveBillingDay(15, siteID: "site-1")
        #expect(model.billingDayPromptSite == nil)
    }

    @Test("Not now hides the prompt for that site until the next launch")
    func notNowHidesPromptForTheRun() async throws {
        let api = ApplicationAPISpy(sites: [Self.unconfirmedSite("site-1")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        #expect(model.billingDayPromptSite != nil)

        model.dismissBillingDayPrompt()

        #expect(model.billingDayPromptSite == nil)
        #expect(api.billingDayCalls.isEmpty)
        #expect(model.sites.first?.billingDayConfirmed == false)
    }

    @Test("A day chosen on the web clears the prompt when the app comes forward")
    func webConfirmationClearsPrompt() async throws {
        let api = ApplicationAPISpy(sites: [Self.unconfirmedSite("site-1")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        #expect(model.billingDayPromptSite != nil)

        api.sites = [MobileSite(id: "site-1", name: "Home site-1", utility: "Utility",
                                billingDay: 20, billingDayConfirmed: true)]
        await model.refreshBillingDays()

        #expect(model.billingDayPromptSite == nil)
        #expect(model.sites.first?.billingDay == 20)
    }

    @Test("A failed refresh of the billing days changes nothing")
    func failedRefreshChangesNothing() async throws {
        let api = ApplicationAPISpy(sites: [Self.unconfirmedSite("site-1")])
        let model = try makeModel(api: api)
        await model.bootstrap()

        api.sitesError = URLError(.notConnectedToInternet)
        await model.refreshBillingDays()

        #expect(model.sites == [Self.unconfirmedSite("site-1")])
    }

    @Test("A bill request already running when the day is saved is replaced by a fresh one")
    func saveSupersedesRunningBillRequest() async throws {
        let api = ApplicationAPISpy(sites: [Self.unconfirmedSite("site-1")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        let coordinator = try #require(model.coordinator)
        api.holdBill = true
        let running = Task { await coordinator.refreshBill(trigger: .userGesture) }
        while api.billSiteIDs.isEmpty { await Task.yield() }
        let before = api.billSiteIDs.count
        api.holdBill = false

        let saving = Task { try await model.saveBillingDay(15, siteID: "site-1") }
        await Task.yield()
        api.resumeBillRequests()
        try await saving.value
        await running.value

        #expect(api.billSiteIDs.count == before + 1)
    }

    @Test("A site refresh that started before a save cannot overwrite the saved day")
    func staleRefreshDoesNotOverwriteSave() async throws {
        let api = ApplicationAPISpy(sites: [Self.unconfirmedSite("site-1")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        api.holdSites = true
        let refresh = Task { await model.refreshBillingDays() }
        while api.siteFetchCount < 2 { await Task.yield() }

        try await model.saveBillingDay(15, siteID: "site-1")
        api.sites = [Self.unconfirmedSite("site-1")]
        api.resumeSites()
        await refresh.value

        #expect(model.sites.first?.billingDay == 15)
        #expect(model.sites.first?.billingDayConfirmed == true)
        #expect(model.billingDayPromptSite == nil)
    }
}

import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAppModelTests {
    @Test("A picker selection from a previous home list cannot change the display or preference")
    func stalePickerSelection() async throws {
        let defaults = makeDefaults()
        let api = ApplicationAPISpy(sites: [Self.site("current")])
        let model = try makeModel(api: api, userDefaults: defaults)
        await model.bootstrap()
        model.selectSite(Self.site("removed"))
        #expect(model.selectedSiteID == "current")
        #expect(model.coordinator?.selectedSiteID == "current")
        #expect(defaults.string(forKey: PWUsageAppModel.selectedSiteDefaultsKey) == "current")
    }

    @Test("A verified reload reuses the dashboard but adopts the updated billing cycle")
    func reattachDashboard() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let model = try makeModel(api: api)
        await model.bootstrap()
        let original = try #require(model.coordinator)
        api.sites = [Self.site("home").settingBillingDay(17)]
        await model.reloadSitesAfterSignIn()
        #expect(model.coordinator === original)
        #expect(original.billingDay == 17)
    }

    @Test("Switching homes uses the installed billing day even without an offline store")
    func pickerUsesInstalledBillingDay() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("a"), Self.site("b").settingBillingDay(14)])
        let model = try makeModel(api: api)
        await model.bootstrap()
        model.selectSite(Self.site("b"))
        #expect(model.coordinator?.billingDay == 14)
    }

    @Test("A replacement account never inherits an old dashboard even when the home ID matches")
    func replaceDashboardAfterScopeChange() async throws {
        let defaults = makeDefaults()
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let model = try makeModel(api: api, userDefaults: defaults)
        await model.bootstrap()
        let old = try #require(model.coordinator)
        defaults.set("replacement", forKey: PWUsageAppModel.accountScopeDefaultsKey)
        await model.reloadSitesAfterSignIn()
        #expect(model.coordinator !== old)
        #expect(model.coordinator?.accountScopeID == "replacement")
        #expect(!old.canRequestAccountData)
        #expect(model.screenState == .signedIn)
    }
}

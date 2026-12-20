import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAppModelTests {
    @Test("Failed checks do not extend saved viewing and expiry clears the home")
    func offlineExpiry() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = SiteStore(fileURL: directory.appendingPathComponent("sites"))
        let defaults = makeDefaults()
        let start = Date(timeIntervalSince1970: 1700000000)
        var now = start
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api,
                                    now: { now }, userDefaults: defaults, siteStore: store)
        await model.bootstrap()
        let dashboard = try #require(model.coordinator)
        #expect(dashboard.canRequestAccountData)
        now = start.addingTimeInterval(604799)
        api.sitesError = URLError(.notConnectedToInternet)
        await model.reloadSitesAfterSignIn()
        #expect(model.screenState == .signedIn)
        #expect(model.coordinator === dashboard)
        #expect(!dashboard.canRequestAccountData)
        #expect(!dashboard.pollingTimerIsActive)
        #expect(!dashboard.requiresSignIn)
        #expect(store.accessFile.read()?.verifiedAt == start)
        now = start.addingTimeInterval(604800)
        #expect(model.enforceAccess())
        #expect(model.coordinator == nil)
        #expect(model.sites.isEmpty)
        #expect(store.snapshot.sites.isEmpty)
        #expect(store.accessFile.read() == nil)
    }

    @Test("A different local account cannot reopen even a shared home")
    func offlineScopeMismatch() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = SiteStore(fileURL: directory.appendingPathComponent("sites"))
        let defaults = makeDefaults()
        let start = Date(timeIntervalSince1970: 1700000000)
        store.storeSites([Self.site("home")])
        store.accessFile.save(OfflineAccess(scope: "a", siteIDs: ["home"], verifiedAt: start))
        defaults.set("b", forKey: PWUsageAppModel.accountScopeDefaultsKey)
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: ApplicationAPISpy(sites: []),
                                    now: { start }, userDefaults: defaults, siteStore: store)
        #expect(model.coordinator == nil)
        #expect(store.snapshot.sites.isEmpty)
        #expect(store.accessFile.read() == nil)
    }
}

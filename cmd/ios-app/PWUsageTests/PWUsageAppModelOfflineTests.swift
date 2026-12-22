import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAppModelTests {
    @Test("Failed checks do not extend saved viewing and expiry hides readings until verified")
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
        let scope = try #require(model.offlineAccess?.scope)
        store.storeToday(.init(
            timeZoneIdentifier: "UTC", localDate: "2023-11-14", status: .current,
            day: nil, etag: nil, savedAt: start, checkedAt: start
        ), for: "home")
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
        #expect(store.latestSavedReading(siteID: "home") == start)
        #expect(store.accessFile.read() == nil)
        #expect(store.snapshot.selectedSiteID == nil)
        await model.bootstrap()
        #expect(model.screenState == .unavailable)
        api.sitesError = nil
        await model.reloadSitesAfterSignIn()
        #expect(model.offlineAccess?.scope == scope)
        #expect(model.offlineAccess?.verifiedAt == now)
        #expect(model.coordinator?.today.isRestored == true)
        #expect(model.coordinator?.today.lastSuccess == start)
    }

    @Test("Expiry survives offline relaunch and clock rollback until access is checked")
    func expiredRelaunch() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("sites")
        let store = SiteStore(fileURL: file)
        let defaults = makeDefaults()
        let access = OfflineAccess(scope: "a", siteIDs: ["home"], verifiedAt: Date())
        defaults.set(access.scope, forKey: PWUsageAppModel.accountScopeDefaultsKey)
        store.storeSites([Self.site("home")])
        store.accessFile.save(access)
        let api = ApplicationAPISpy(sites: [], sitesError: URLError(.notConnectedToInternet))
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api,
                                    now: { access.expiresAt }, userDefaults: defaults, siteStore: store)
        #expect(model.coordinator == nil)
        await model.bootstrap()
        await model.reloadSitesAfterSignIn()
        #expect(model.screenState == .unavailable)
        #expect(store.accessFile.readLocked() == access)
        let reopened = SiteStore(fileURL: file)
        let retry = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api,
                                    now: { access.verifiedAt }, userDefaults: defaults, siteStore: reopened)
        #expect(retry.coordinator == nil)
        #expect(reopened.snapshot.sites.count == 1)
        api.sitesError = nil
        await retry.bootstrap()
        #expect(reopened.snapshot.sites.isEmpty)
        #expect(retry.screenState == .noSites)
        #expect(retry.offlineAccess?.scope != access.scope)
    }

    @Test("A denial from an extension still clears locked readings")
    func revokedWhileLocked() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = SiteStore(fileURL: directory.appendingPathComponent("sites"))
        let defaults = makeDefaults()
        let access = OfflineAccess(scope: "a", siteIDs: ["home"], verifiedAt: Date())
        defaults.set(access.scope, forKey: PWUsageAppModel.accountScopeDefaultsKey)
        store.storeSites([Self.site("home")])
        store.accessFile.save(access)
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: ApplicationAPISpy(sites: []),
                                    now: { access.expiresAt }, userDefaults: defaults, siteStore: store)
        store.accessFile.revoke(access)
        #expect(model.enforceAccess())
        await model.finishHomeCleanup()
        #expect(store.snapshot.sites.isEmpty)
        #expect(!store.hasSavedFiles)
    }

    @Test("Legacy reconnect replaces the local scope even for an identical home",
          arguments: [false, true])
    func legacyReconnectAcrossExpiry(expires: Bool) async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("sites")
        let store = SiteStore(fileURL: file)
        let defaults = makeDefaults()
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let session = AppAuthWebSession()
        let config = try Self.makeConfiguration()
        let auth = MobileAuthService(configuration: config, api: api, sessionFactory: { url, _, completion in
            session.loginURL = url
            session.completion = completion
            return session
        })
        var now = Date()
        let model = PWUsageAppModel(configuration: config, api: api, now: { now }, userDefaults: defaults,
                                    siteStore: store, authService: auth)
        await model.bootstrap()
        let original = try #require(model.offlineAccess)
        store.storeToday(.init(
            timeZoneIdentifier: "UTC", localDate: "2023-11-14", status: .current,
            day: nil, etag: nil, savedAt: now, checkedAt: now
        ), for: "home")
        let reconnect = Task { await model.reconnectTesla() }
        try await waitUntil { session.completion != nil }
        if expires {
            now = original.expiresAt
            #expect(model.enforceAccess())
        }
        let url = try #require(session.loginURL)
        let state = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?
            .queryItems?.first(where: { $0.name == "mobile_state" })?.value)
        let callback = try #require(URL(string:
            "pwusage://auth/callback?code=opaque&attempt=9b47b05a-3f0b-498e-b604-9e43fa7df015&state=\(state)"))
        session.completion?(callback, nil)
        await reconnect.value
        let current = try #require(model.offlineAccess)
        #expect(current.scope != original.scope)
        let reopened = PWUsageAppModel(configuration: config, api: api, now: { now },
                                       userDefaults: defaults, siteStore: SiteStore(fileURL: file))
        #expect(reopened.accountScopeID == current.scope)
        #expect(reopened.coordinator?.today.response == nil)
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

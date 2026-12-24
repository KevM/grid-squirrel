import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAppModelTests {
    @Test("A cached launch stays read-only until verification succeeds despite an initial offline sample")
    func cachedLaunchPathHint() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = SiteStore(fileURL: directory.appendingPathComponent("sites"))
        let defaults = makeDefaults()
        let access = OfflineAccess(scope: "a", siteIDs: ["home"], verifiedAt: Date())
        defaults.set(access.scope, forKey: PWUsageAppModel.accountScopeDefaultsKey)
        store.storeSites([Self.site("home")])
        store.accessFile.save(access)
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api,
                                    userDefaults: defaults, siteStore: store)
        let dashboard = try #require(model.coordinator)
        api.holdSites = true
        let launch = Task { await model.bootstrap() }
        try await waitUntil { api.siteFetchCount > 0 }
        model.networkPathChanged(available: false)
        #expect(!model.sessionVerified)
        #expect(!dashboard.canRequestAccountData)
        api.resumeSites()
        await launch.value
        #expect(model.sessionVerified)
        #expect(dashboard.canRequestAccountData)
    }

    @Test("The first path sample is a hint even if site verification has started", arguments: [true, false])
    func initialOfflineSample(duringFetch: Bool) async throws {
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeModel(api: api, userDefaults: makeDefaults())
        if duringFetch {
            api.holdSites = true
            let launch = Task { await model.bootstrap() }
            try await waitUntil { api.siteFetchCount > 0 }
            model.networkPathChanged(available: false)
            api.resumeSites()
            await launch.value
        } else {
            await model.bootstrap()
            model.networkPathChanged(available: false)
        }
        #expect(model.sessionVerified)
        #expect(model.coordinator?.canRequestAccountData == true)
    }

    @Test("A stale path cannot defeat verification, but a newer loss suspends the result")
    func networkLossOrdering() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeModel(api: api, userDefaults: makeDefaults())
        model.networkPathChanged(available: false)
        await model.bootstrap()
        let dashboard = try #require(model.coordinator)
        #expect(model.sessionVerified)
        #expect(dashboard.canRequestAccountData)
        model.networkPathChanged(available: true)
        api.holdSites = true
        let count = api.siteFetchCount
        let reload = Task { await model.reloadSitesAfterSignIn() }
        try await waitUntil { api.siteFetchCount > count }
        model.networkPathChanged(available: false)
        api.resumeSites()
        await reload.value
        #expect(!model.sessionVerified)
        #expect(!dashboard.canRequestAccountData)
    }

    @Test("Network loss shows saved readings until a fresh site check succeeds without restarting")
    func networkPathRechecksAccess() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeModel(api: api, userDefaults: makeDefaults())
        model.scenePhaseChanged(isActive: true)
        defer { model.scenePhaseChanged(isActive: false) }
        await model.bootstrap()
        let coordinator = try #require(model.coordinator)
        let initialChecks = api.siteFetchCount
        model.networkPathChanged(available: true)
        #expect(model.sessionVerified)
        model.networkPathChanged(available: false)
        #expect(!model.sessionVerified)
        #expect(!coordinator.canRequestAccountData)
        api.holdSites = true
        model.networkPathChanged(available: true)
        model.networkPathChanged(available: true)
        try await waitUntil { api.siteFetchCount > initialChecks }
        #expect(!model.sessionVerified)
        #expect(!coordinator.canRequestAccountData)
        api.resumeSites()
        try await waitUntil { model.sessionVerified }
        #expect(coordinator.canRequestAccountData)
        #expect(api.siteFetchCount == initialChecks + 1)
    }

    @Test("Failed checks do not extend saved viewing and expiry hides readings until verified",
          arguments: [false, true])
    func offlineExpiry(accountsSignIn: Bool) async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = SiteStore(fileURL: directory.appendingPathComponent("sites"))
        let defaults = makeDefaults()
        let start = Date(timeIntervalSince1970: 1700000000)
        var now = start
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let ready = AuthStatus(gate: .ready, accountsSignIn: accountsSignIn)
        let accounts = AccountsAPIGateFake([ready, nil, ready])
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api,
                                    now: { now }, userDefaults: defaults, siteStore: store, accountsAPI: accounts)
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
        #expect(accounts.statusReads == 3)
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

    @Test("Locked retry must apply account gates before restoring cached homes",
          arguments: [AuthGate.confirmEmail, .connectTesla, .reconnectTesla, .signIn(passkeysAvailable: true)])
    func lockedRetryGate(gate: AuthGate) async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = SiteStore(fileURL: directory.appendingPathComponent("sites"))
        let defaults = makeDefaults()
        let access = OfflineAccess(scope: "old", siteIDs: ["home"], verifiedAt: Date())
        defaults.set(access.scope, forKey: PWUsageAppModel.accountScopeDefaultsKey)
        store.storeSites([Self.site("home")])
        store.accessFile.save(access)
        let accounts = AccountsAPIGateFake([nil])
        let api = ApplicationAPISpy(sites: [Self.site("home")], sitesError: URLError(.notConnectedToInternet))
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api,
                                    now: { access.expiresAt }, userDefaults: defaults, siteStore: store,
                                    accountsAPI: accounts)
        await model.bootstrap()
        #expect(model.screenState == .unavailable)
        api.sitesError = nil
        await model.reloadSitesAfterSignIn()
        #expect(model.screenState == .unavailable)
        #expect(store.accessFile.readLocked() == access)
        accounts.statuses = [AuthStatus(gate: gate, accountsSignIn: true)]
        if case .signIn = gate { api.sitesError = PWUsageAPIError.signInRequired }
        await model.reloadSitesAfterSignIn()
        await model.finishHomeCleanup()
        #expect(model.screenState == .accountGate(gate))
        #expect(model.coordinator == nil)
        #expect(!store.hasSavedFiles)
        #expect(defaults.string(forKey: PWUsageAppModel.accountScopeDefaultsKey) == nil)
    }

    @Test("Locked data clears on sign-out, rejection, clock invalidation or loss of one home",
          arguments: ["signOut", "rejected", "rollback", "partialLoss", "foreground"])
    func lockedRecovery(outcome: String) async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = SiteStore(fileURL: directory.appendingPathComponent("sites"))
        let defaults = makeDefaults()
        let access = OfflineAccess(scope: "old", siteIDs: ["a", "b"], verifiedAt: Date())
        defaults.set(access.scope, forKey: PWUsageAppModel.accountScopeDefaultsKey)
        let sites = [Self.site("a"), Self.site("b")]
        store.storeSites(sites)
        store.accessFile.lock(access)
        let api = ApplicationAPISpy(sites: sites, sitesError: URLError(.notConnectedToInternet))
        let now = outcome == "rollback" ? access.verifiedAt.addingTimeInterval(-1) : access.expiresAt
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api,
                                    now: { now }, userDefaults: defaults, siteStore: store)
        await model.bootstrap()
        #expect(model.screenState == .unavailable)
        switch outcome {
        case "signOut": await model.signOut()
        case "rejected":
            api.sitesError = PWUsageAPIError.signInRequired
            await model.reloadSitesAfterSignIn()
        case "partialLoss", "foreground":
            api.sitesError = nil
            if outcome == "partialLoss" { api.sites.removeLast() }
            await model.refreshGateAfterForeground()
            #expect(model.screenState == .signedIn)
            #expect((model.accountScopeID == access.scope) == (outcome == "foreground"))
            #expect(store.snapshot.sites == api.sites)
            return
        default: break
        }
        #expect(!store.hasSavedFiles)
        #expect(model.coordinator == nil)
        #expect(defaults.string(forKey: PWUsageAppModel.accountScopeDefaultsKey) == nil)
    }

    @Test("Locking removes widget files, control choices and Live Activities")
    func lockDisplays() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let widget = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget"))
        let controls = BatteryHoldControlSiteStore(fileURL: directory.appendingPathComponent("controls"))
        var reloads: [String] = []
        let store = SiteStore(fileURL: directory.appendingPathComponent("sites"), widgetStore: widget,
                              reloadTimelines: { reloads.append($0) })
        let host = FakeActivityHost()
        let live = BatteryHoldActivityCoordinator(
            host: host, api: FakeActivityAPI(), apnsEnvironment: .sandbox,
            store: .init(defaults: makeDefaults()), sleep: { _ in })
        var now = Date()
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api, now: { now },
                                    userDefaults: makeDefaults(), siteStore: store, controlSiteStore: controls,
                                    liveActivities: live)
        await model.bootstrap()
        let hold = try MobileContractDecoder.make().decode(BatteryHold.self, from: Data(BatteryHoldTests.holdJSON.utf8))
        live.show(hold, siteID: "site-1", timeZone: nil)
        let activity = try #require(host.handles.first)
        store.storeToday(.init(
            timeZoneIdentifier: "UTC", localDate: "2023-11-14", status: .current,
            day: nil, etag: nil, savedAt: now, checkedAt: now
        ), for: "site-1")
        try Data("{}".utf8).write(to: widget.refreshFileURL)
        #expect(widget.load() != nil)
        #expect(!controls.load().isEmpty)
        reloads.removeAll()
        now = try #require(model.offlineAccess?.expiresAt)
        #expect(model.enforceAccess())
        await model.finishHomeCleanup()
        #expect(widget.load() == nil)
        #expect(!FileManager.default.fileExists(atPath: widget.refreshFileURL.path))
        #expect(reloads == [TodayEnergySnapshot.widgetKind, TodayEnergySnapshot.metricWidgetKind])
        #expect(controls.load().isEmpty)
        #expect(activity.ends.first?.immediately == true)
        #expect(store.today(siteID: "site-1") != nil)
    }

    @Test("A failed lock write hides the dashboard and schedules full cleanup")
    func failedLockWrite() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let manager = FileManager.default
        defer {
            try? manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
            try? manager.removeItem(at: directory)
        }
        let store = SiteStore(fileURL: directory.appendingPathComponent("sites"))
        let defaults = makeDefaults()
        var now = Date()
        let api = ApplicationAPISpy(sites: [Self.site("home")])
        let model = PWUsageAppModel(configuration: try Self.makeConfiguration(), api: api,
                                    now: { now }, userDefaults: defaults, siteStore: store)
        await model.bootstrap()
        now = try #require(model.offlineAccess?.expiresAt)
        try manager.setAttributes([.posixPermissions: 0o500], ofItemAtPath: directory.path)
        #expect(model.enforceAccess())
        #expect(model.coordinator == nil)
        #expect(model.expiredAccess == nil)
        #expect(defaults.bool(forKey: PWUsageAppModel.cleanupKey))
        try manager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        await model.finishHomeCleanup()
        #expect(!store.hasSavedFiles)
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

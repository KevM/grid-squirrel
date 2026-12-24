import AuthenticationServices
import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// A gate that says "sign in" ends the session the device may still hold, the same way an expired
/// session does: cookie, forecast scope, cached sites and Live Activities all go.
extension PWUsageAppModelTests {
    private static func accountsOn(_ gate: AuthGate) -> AuthStatus { AuthStatus(gate: gate, accountsSignIn: true) }
    private static let signInGate = AuthGate.signIn(passkeysAvailable: false)

    private func makeSessionModel(
        api: ApplicationAPISpy,
        accounts: AccountsAPIGateFake,
        defaults: UserDefaults? = nil,
        siteStore: SiteStore? = nil,
        session: AppAuthWebSession = AppAuthWebSession()
    ) throws -> PWUsageAppModel {
        let configuration = try Self.makeConfiguration()
        return PWUsageAppModel(
            configuration: configuration,
            api: api,
            userDefaults: defaults ?? makeDefaults(),
            siteStore: siteStore,
            authService: MobileAuthService(configuration: configuration, api: api) { url, _, completion in
                session.loginURL = url
                session.completion = completion
                return session
            },
            accountsAPI: accounts
        )
    }

    @Test func navigationWaitsForGateAndRestoredDashboardObservesExpiry() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.ready)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeSessionModel(api: api, accounts: accounts)
        await model.bootstrap()
        accounts.statuses = [Self.accountsOn(.reconnectTesla)]
        await model.refreshGate()
        await model.openBatteryHold(siteID: "site-1")
        #expect(model.screenState == .accountGate(.reconnectTesla))
        #expect(model.pendingBatteryHoldSiteID == "site-1")
        accounts.statuses = [Self.accountsOn(.ready)]
        await model.refreshGate()
        #expect(model.screenState == .signedIn)
        accounts.statuses = [Self.accountsOn(Self.signInGate)]
        let coordinator = try #require(model.coordinator)
        coordinator.authenticationInvalidated()
        try await waitUntil { model.screenState == .accountGate(Self.signInGate) }
        expectSignedOutLocally(model, api: api)
    }

    @Test func failedReloadAfterReconnectAllowsRetry() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.ready)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeSessionModel(api: api, accounts: accounts)
        await model.bootstrap()
        accounts.statuses = [Self.accountsOn(.reconnectTesla)]
        await model.refreshGate()
        api.sitesError = URLError(.timedOut)
        accounts.statuses = [Self.accountsOn(.ready)]
        await model.refreshGate()
        #expect(model.screenState == .unavailable)
        api.sitesError = nil
        await model.reloadSitesAfterSignIn()
        #expect(model.screenState == .signedIn)
    }

    private func expectSignedOutLocally(_ model: PWUsageAppModel, api: ApplicationAPISpy) {
        #expect(model.screenState == .accountGate(Self.signInGate))
        #expect(api.cookieClearCount == 1)
        #expect(model.sites.isEmpty)
        #expect(model.coordinator == nil)
        #expect(!model.authService.isAuthenticated)
        #expect(model.accountScopeID == nil)
    }

    @Test("A sign-in gate on cold launch with cached sites ends the local session")
    func coldLaunchWithCachedSitesAndSignInGateInvalidates() async throws {
        let defaults = makeDefaults()
        let storeURL = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString)
            .appendingPathComponent("site-store.json")
        defer { try? FileManager.default.removeItem(at: storeURL.deletingLastPathComponent()) }
        let first = PWUsageAppModel(configuration: try Self.makeConfiguration(),
                                    api: ApplicationAPISpy(sites: [Self.site("site-1")]),
                                    userDefaults: defaults, siteStore: SiteStore(fileURL: storeURL))
        await first.bootstrap()

        let api = ApplicationAPISpy(sites: [], sitesError: PWUsageAPIError.signInRequired)
        let accounts = AccountsAPIGateFake([Self.accountsOn(Self.signInGate)])
        let cache = SiteStore(fileURL: storeURL)
        let model = try makeSessionModel(api: api, accounts: accounts, defaults: defaults, siteStore: cache)
        #expect(model.screenState == .signedIn)

        await model.bootstrap()

        expectSignedOutLocally(model, api: api)
        #expect(defaults.string(forKey: PWUsageAppModel.accountScopeDefaultsKey) == nil)
        #expect(cache.snapshot.sites.isEmpty)
    }

    @Test("Returning from deletion offline keeps the dashboard until the session is rejected")
    func deletionCheckRetriesAfterOfflineReturn() async throws {
        let accounts = AccountsAPIGateFake([nil])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeSessionModel(api: api, accounts: accounts)
        await model.bootstrap()
        model.passkeyPreference.isPreferred = true
        model.awaitingDeletionCheck = true
        api.sitesError = URLError(.notConnectedToInternet)
        await model.refreshGateAfterForeground()
        #expect(model.awaitingDeletionCheck)
        #expect(model.passkeyPreference.isPreferred)
        #expect(model.screenState == .signedIn)
        #expect(api.cookieClearCount == 0)

        api.sitesError = PWUsageAPIError.signInRequired
        await model.refreshGateAfterForeground()
        #expect(!model.awaitingDeletionCheck)
        #expect(!model.passkeyPreference.isPreferred)
        #expect(model.screenState == .signedOut)
        #expect(model.sites.isEmpty)
        #expect(model.accountScopeID == nil)
        #expect(api.cookieClearCount == 1)
    }

    @Test("A late deletion check cannot invalidate a replacement session")
    func staleDeletionCheckIsIgnored() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeSessionModel(api: api, accounts: AccountsAPIGateFake([nil]))
        await model.bootstrap()
        model.awaitingDeletionCheck = true
        api.holdSites = true
        let count = api.siteFetchCount
        let check = Task { await model.refreshGateAfterForeground() }
        try await waitUntil { api.siteFetchCount > count }
        _ = model.claimSiteInstall()
        api.sitesError = PWUsageAPIError.signInRequired
        api.resumeSites()
        await check.value
        #expect(model.screenState == .signedIn)
        #expect(api.cookieClearCount == 0)
    }

    @Test("Returning without deleting keeps the session")
    func cancelledDeletionPreservesSession() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeSessionModel(api: api, accounts: AccountsAPIGateFake([nil]))
        await model.bootstrap()
        model.awaitingDeletionCheck = true
        await model.refreshGateAfterForeground()
        #expect(!model.awaitingDeletionCheck)
        #expect(model.screenState == .signedIn)
        #expect(api.cookieClearCount == 0)
    }

    @Test("A sign-in gate on foreground ends the local session")
    func foregroundSignInGateInvalidates() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.ready)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeSessionModel(api: api, accounts: accounts)
        model.scenePhaseChanged(isActive: true)
        await model.bootstrap()
        #expect(model.screenState == .signedIn)
        accounts.statuses = [Self.accountsOn(Self.signInGate)]

        model.scenePhaseChanged(isActive: false)
        model.scenePhaseChanged(isActive: true)
        try await waitUntil { model.screenState == .accountGate(Self.signInGate) }

        // The invalidation finishes after the screen moves; wait for its last step.
        try await waitUntil { api.cookieClearCount == 1 && model.accountScopeID == nil }
        expectSignedOutLocally(model, api: api)
    }

    @Test("A sign-in gate while on another gate screen or no sites ends the local session",
          arguments: [AuthGate.confirmEmail, .connectTesla, .reconnectTesla, .ready])
    func expiryOnOtherScreensInvalidates(from gate: AuthGate) async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(gate)])
        // `.ready` with no sites is the no-sites screen.
        let api = ApplicationAPISpy(sites: gate == .ready ? [] : [Self.site("site-1")])
        let model = try makeSessionModel(api: api, accounts: accounts)
        await model.bootstrap()
        #expect(model.screenState == (gate == .ready ? .noSites : .accountGate(gate)))
        accounts.statuses = [Self.accountsOn(Self.signInGate)]

        await model.refreshGate()

        expectSignedOutLocally(model, api: api)
    }

    @Test("Already signed out on the account sign-in with nothing to clear, a sign-in gate does nothing more")
    func signInGateInvalidationIsIdempotent() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(Self.signInGate)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeSessionModel(api: api, accounts: accounts)
        await model.bootstrap()
        #expect(api.cookieClearCount == 1)

        await model.refreshGate()
        await model.refreshGate()
        model.scenePhaseChanged(isActive: true)
        await model.refreshGate()

        #expect(api.cookieClearCount == 1)
        #expect(model.screenState == .accountGate(Self.signInGate))
    }

    @Test("A sign-in gate with the switch off leaves today's flow alone")
    func signInGateWithSwitchOffDoesNotInvalidate() async throws {
        let accounts = AccountsAPIGateFake([AuthStatus(gate: .signIn(passkeysAvailable: false), accountsSignIn: false)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeSessionModel(api: api, accounts: accounts)
        await model.bootstrap()

        #expect(model.screenState == .signedIn)
        #expect(api.cookieClearCount == 0)
    }

    @Test("A fresh sign-in whose sites fail to load is retryable, never Tesla's sign-in")
    func freshSignInWithTransientSitesFailureIsUnavailable() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(Self.signInGate)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeSessionModel(api: api, accounts: accounts)
        await model.bootstrap()
        #expect(model.screenState == .accountGate(Self.signInGate))
        accounts.statuses = [Self.accountsOn(.ready)]
        api.sitesError = URLError(.notConnectedToInternet)

        await model.refreshGate()

        #expect(model.screenState == .unavailable)
        #expect(model.authService.isAuthenticated)

        api.sitesError = nil
        await model.reloadSitesAfterSignIn()
        #expect(model.screenState == .signedIn)
    }

    @Test("A reconnect that fails after the gate moved leaves the new screen without a stale message")
    func reconnectFailureMessageStaysOffARoutedScreen() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.ready)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeSessionModel(api: api, accounts: accounts)
        await model.bootstrap()
        #expect(model.screenState == .signedIn)
        accounts.ticketError = AccountsAPIError.rejected(statusCode: 401)
        accounts.statuses = [Self.accountsOn(Self.signInGate)]

        await model.reconnectTesla()

        #expect(model.screenState == .accountGate(Self.signInGate))
        #expect(model.signInMessage == nil)
    }

    @Test("A Tesla connect into an account with no sites lands on the no-sites screen")
    func connectWithNoSitesLandsOnNoSites() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.connectTesla)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let session = AppAuthWebSession()
        let model = try makeSessionModel(api: api, accounts: accounts, session: session)
        await model.bootstrap()
        #expect(model.screenState == .accountGate(.connectTesla))
        api.sites = []
        accounts.statuses = [Self.accountsOn(.ready)]

        let connect = Task { await model.connectTesla() }
        try await waitUntil { session.completion != nil }
        let url = try #require(session.loginURL)
        let state = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?
            .queryItems?.first { $0.name == "mobile_state" }?.value)
        session.completion?(try MobileAuthServiceTests.callbackURL(code: "opaque", state: state), nil)
        await connect.value

        #expect(model.screenState == .noSites)
        #expect(model.signInMessage == nil)
        #expect(!model.isSigningIn)
    }
}

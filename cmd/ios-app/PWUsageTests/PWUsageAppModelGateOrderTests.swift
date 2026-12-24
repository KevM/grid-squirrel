import AuthenticationServices
import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAppModelTests {
    private static func accountsOn(_ gate: AuthGate) -> AuthStatus { AuthStatus(gate: gate, accountsSignIn: true) }

    private static func loginState(_ session: AppAuthWebSession) throws -> String {
        let url = try #require(session.loginURL)
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        return try #require(components?.queryItems?.first { $0.name == "mobile_state" }?.value)
    }

    private func makeOrderModel(
        api: ApplicationAPISpy,
        accounts: AccountsAPIGateFake,
        session: AppAuthWebSession = AppAuthWebSession(),
        defaults: UserDefaults? = nil
    ) throws -> PWUsageAppModel {
        let configuration = try Self.makeConfiguration()
        return PWUsageAppModel(
            configuration: configuration,
            api: api,
            userDefaults: defaults ?? makeDefaults(),
            authService: MobileAuthService(configuration: configuration, api: api) { url, _, completion in
                session.loginURL = url
                session.completion = completion
                return session
            },
            accountsAPI: accounts
        )
    }

    @Test("Signing out with accounts on lands on the account sign-in, never Tesla's")
    func signOutWithAccountsOnShowsAccountSignIn() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.ready)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeOrderModel(api: api, accounts: accounts)
        await model.bootstrap()
        #expect(model.screenState == .signedIn)
        accounts.statuses = [Self.accountsOn(.signIn(passkeysAvailable: true))]

        model.passkeyPreference.isPreferred = true
        await model.signOut()
        #expect(model.passkeyPreference.isPreferred)
        #expect(!model.canAutoPromptForPasskey)
        accounts.statuses = [Self.accountsOn(.signIn(passkeysAvailable: true))]
        await model.refreshGateAfterForeground()
        #expect(!model.canAutoPromptForPasskey)

        let fresh = try makeOrderModel(api: api, accounts: accounts, defaults: model.userDefaults)
        accounts.statuses = [Self.accountsOn(.signIn(passkeysAvailable: true))]
        await fresh.bootstrap()
        #expect(fresh.canAutoPromptForPasskey)
        #expect(fresh.passkeyPreference.isPreferred)

        #expect(model.screenState == .accountGate(.signIn(passkeysAvailable: true)))
    }

    @Test("An invalidated session with accounts on lands on the account sign-in")
    func invalidateSessionWithAccountsOnShowsAccountSignIn() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.ready)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeOrderModel(api: api, accounts: accounts)
        await model.bootstrap()
        accounts.statuses = [Self.accountsOn(.signIn(passkeysAvailable: false))]

        model.passkeyPreference.isPreferred = true
        await model.invalidateSession(message: "Your session expired. Sign in to continue.")
        #expect(model.passkeyPreference.isPreferred)

        #expect(model.screenState == .accountGate(.signIn(passkeysAvailable: false)))
    }

    @Test("Sign-out lands on the sign-in even when the gate cannot be read")
    func signOutWithAccountsOnSurvivesAnUnreadableGate() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.ready)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeOrderModel(api: api, accounts: accounts)
        await model.bootstrap()
        accounts.statusError = PWUsageAPIError.invalidResponse

        await model.signOut()

        #expect(model.screenState == .accountGate(.signIn(passkeysAvailable: false)))
    }

    @Test("With accounts off, sign-out and invalidation still show Tesla's sign-in")
    func signOutWithAccountsOffStaysSignedOut() async throws {
        let accounts = AccountsAPIGateFake([AuthStatus(gate: .ready, accountsSignIn: false)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeOrderModel(api: api, accounts: accounts)
        await model.bootstrap()
        await model.signOut()
        #expect(model.screenState == .signedOut)

        await model.bootstrap()
        await model.invalidateSession(message: nil)
        #expect(model.screenState == .signedOut)
    }

    @Test("A gate answer that started earlier but lands later is ignored")
    func olderGateAnswerIsDropped() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.ready)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeOrderModel(api: api, accounts: accounts)
        await model.bootstrap()
        #expect(model.screenState == .signedIn)

        accounts.holdStatuses = true
        let stale = Task { await model.refreshGate() }
        try await waitUntil { accounts.heldStatusCount == 1 }
        let fresh = Task { await model.refreshGate() }
        try await waitUntil { accounts.heldStatusCount == 2 }

        accounts.resumeStatus(1, with: Self.accountsOn(.ready))
        _ = await fresh.value
        accounts.resumeStatus(0, with: Self.accountsOn(.confirmEmail))
        _ = await stale.value

        #expect(model.gate == .ready)
        #expect(model.screenState == .signedIn)
    }

    @Test("A failed status check and missing session retry without opening Tesla")
    func retryUnknownSignIn() async throws {
        let accounts = AccountsAPIGateFake([nil])
        accounts.statusError = PWUsageAPIError.invalidResponse
        let api = ApplicationAPISpy(sites: [], sitesError: PWUsageAPIError.signInRequired)
        let session = AppAuthWebSession()
        let model = try makeOrderModel(api: api, accounts: accounts, session: session)
        await model.bootstrap()
        #expect(model.screenState == .signedOut)
        #expect(!model.allowsTeslaSignIn)
        await model.signIn()
        #expect(session.loginURL == nil)

        accounts.statusError = nil
        await model.retrySignInOptions()
        #expect(model.screenState == .signedOut)
        #expect(!model.allowsTeslaSignIn)

        accounts.statuses = [Self.accountsOn(.signIn(passkeysAvailable: true))]
        await model.retrySignInOptions()
        #expect(model.screenState == .accountGate(.signIn(passkeysAvailable: true)))
        #expect(session.loginURL == nil)
    }

    @Test("Retry can confirm legacy Tesla sign-in")
    func retryLegacySignIn() async throws {
        let accounts = AccountsAPIGateFake([nil, AuthStatus(gate: .teslaSignIn, accountsSignIn: false)])
        let api = ApplicationAPISpy(sites: [], sitesError: PWUsageAPIError.signInRequired)
        let model = try makeOrderModel(api: api, accounts: accounts)
        await model.bootstrap()
        #expect(!model.allowsTeslaSignIn)
        await model.retrySignInOptions()
        #expect(model.screenState == .signedOut)
        #expect(model.allowsTeslaSignIn)
    }

    @Test("Reconnect waits for a known sign-in mode and preserves the dashboard on failure")
    func reconnectUnknownMode() async throws {
        let accounts = AccountsAPIGateFake([nil])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let session = AppAuthWebSession()
        let model = try makeOrderModel(api: api, accounts: accounts, session: session)
        await model.bootstrap()
        accounts.statusError = PWUsageAPIError.invalidResponse
        let attempt = Task { await model.reconnectTesla() }
        try await waitUntil { session.completion != nil || model.signInMessage != nil }
        session.completion?(nil, ASWebAuthenticationSessionError(.canceledLogin))
        await attempt.value
        #expect(session.loginURL == nil)
        #expect(model.signInMessage != nil)
        #expect(model.screenState == .signedIn)
        #expect(model.selectedSiteID == "site-1")
    }

    @Test("Reconnect checks the mode before choosing a ticket or legacy login", arguments: [true, false])
    func recoverReconnectMode(enabled: Bool) async throws {
        let accounts = AccountsAPIGateFake([nil, AuthStatus(gate: .ready, accountsSignIn: enabled)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let session = AppAuthWebSession()
        let model = try makeOrderModel(api: api, accounts: accounts, session: session)
        await model.bootstrap()
        let attempt = Task { await model.reconnectTesla() }
        try await waitUntil { session.completion != nil }
        session.completion?(nil, ASWebAuthenticationSessionError(.canceledLogin))
        await attempt.value
        #expect(accounts.statusReads == 2)
        #expect(session.loginURL?.query?.contains("connect_ticket") == enabled)
    }

    @Test("A Tesla sign-in refused for an email account re-reads the gate and explains why")
    func teslaSignInRefusedForEmailAccountReadsTheGate() async throws {
        // The server enabled accounts after explicitly offering Tesla sign-in.
        let accounts = AccountsAPIGateFake([
            AuthStatus(gate: .teslaSignIn, accountsSignIn: false), Self.accountsOn(.signIn(passkeysAvailable: false))
        ])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let session = AppAuthWebSession()
        let model = try makeOrderModel(api: api, accounts: accounts, session: session)
        await model.bootstrap()
        #expect(!model.accountsSignIn)
        let readsBefore = accounts.statusReads

        let signIn = Task { await model.signIn() }
        try await waitUntil { session.completion != nil }
        let state = try Self.loginState(session)
        session.completion?(URL(string: "pwusage://auth/callback?error=account_sign_in_required&state=\(state)"), nil)
        await signIn.value

        #expect(accounts.statusReads > readsBefore)
        #expect(model.accountsSignIn)
        #expect(model.signInMessage == PWUsageAppModel.signInMessage(for: .accountSignInRequired))
    }

    @Test("A connect callback with no Powerwall access shows the sign-in copy")
    func connectNoSitesUsesTheSignInCopy() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.connectTesla)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let session = AppAuthWebSession()
        let model = try makeOrderModel(api: api, accounts: accounts, session: session)
        await model.bootstrap()

        let connect = Task { await model.connectTesla() }
        try await waitUntil { session.completion != nil }
        let state = try Self.loginState(session)
        session.completion?(URL(string: "pwusage://auth/callback?error=no_sites&state=\(state)"), nil)
        await connect.value

        #expect(model.signInMessage == PWUsageAppModel.signInMessage(for: .noSites))
    }

    @Test("connect_unavailable re-reads the gate so a stale session reaches sign-in")
    func connectUnavailableRefreshesTheGate() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.connectTesla)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let session = AppAuthWebSession()
        let model = try makeOrderModel(api: api, accounts: accounts, session: session)
        await model.bootstrap()
        accounts.statuses = [Self.accountsOn(.signIn(passkeysAvailable: false))]

        let connect = Task { await model.connectTesla() }
        try await waitUntil { session.completion != nil }
        let state = try Self.loginState(session)
        session.completion?(URL(string: "pwusage://auth/callback?error=connect_unavailable&state=\(state)"), nil)
        await connect.value

        #expect(model.screenState == .accountGate(.signIn(passkeysAvailable: false)))
    }

    @Test("A connect that succeeds but whose status read fails says so")
    func connectWithUnreadableStatusShowsAMessage() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.connectTesla)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let session = AppAuthWebSession()
        let model = try makeOrderModel(api: api, accounts: accounts, session: session)
        await model.bootstrap()

        let connect = Task { await model.connectTesla() }
        try await waitUntil { session.completion != nil }
        let state = try Self.loginState(session)
        accounts.statusError = PWUsageAPIError.invalidResponse
        session.completion?(try MobileAuthServiceTests.callbackURL(code: "opaque", state: state), nil)
        await connect.value

        #expect(model.signInMessage == "Something went wrong. Try again.")
        #expect(!model.isSigningIn)
    }

    @Test("Bootstrap reads the gate and the sites at the same time")
    func bootstrapOverlapsGateAndSites() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.ready)])
        accounts.holdStatuses = true
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeOrderModel(api: api, accounts: accounts)

        let boot = Task { await model.bootstrap() }
        try await waitUntil { accounts.heldStatusCount == 1 && api.siteFetchCount == 1 }
        accounts.resumeStatus(0, with: Self.accountsOn(.ready))
        await boot.value

        #expect(model.screenState == .signedIn)
    }

    @Test("A gate that is not ready still wins over sites that load at the same time")
    func bootstrapGateWinsOverOverlappingSites() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.confirmEmail)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeOrderModel(api: api, accounts: accounts)

        await model.bootstrap()

        #expect(model.screenState == .accountGate(.confirmEmail))
        #expect(model.sites.isEmpty)
    }

    @Test("The connect screen shows no stale message after an expiry and a new sign-in")
    func connectScreenHasNoStaleMessageAfterExpiryAndNewSignIn() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.ready)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeOrderModel(api: api, accounts: accounts)
        await model.bootstrap()
        accounts.statuses = [Self.accountsOn(.signIn(passkeysAvailable: false))]

        await model.invalidateSession(message: "Your session expired. Sign in to continue.")
        #expect(model.screenState == .accountGate(.signIn(passkeysAvailable: false)))

        accounts.statuses = [Self.accountsOn(.connectTesla)]
        await model.refreshGate()

        #expect(model.screenState == .accountGate(.connectTesla))
        #expect(model.signInMessage == nil)
    }

    @Test("A connect failure on the connect screen still shows its message")
    func connectFailureMessageStillShows() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.connectTesla)])
        accounts.ticketError = AccountsAPIError.rejected(statusCode: 500)
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeOrderModel(api: api, accounts: accounts)
        await model.bootstrap()

        await model.connectTesla()

        #expect(model.screenState == .accountGate(.connectTesla))
        #expect(model.signInMessage == "Could not connect Tesla. Try again.")
    }

    @Test("A connect failure that re-routes to sign-in leaves no message behind")
    func rerouteAfterConnectFailureLeavesNoMessage() async throws {
        let accounts = AccountsAPIGateFake([Self.accountsOn(.connectTesla)])
        accounts.ticketError = AccountsAPIError.rejected(statusCode: 401)
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeOrderModel(api: api, accounts: accounts)
        await model.bootstrap()
        accounts.statuses = [Self.accountsOn(.signIn(passkeysAvailable: false))]

        await model.connectTesla()

        #expect(model.screenState == .accountGate(.signIn(passkeysAvailable: false)))
        #expect(model.signInMessage == nil)
    }
}

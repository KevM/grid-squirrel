import AuthenticationServices
import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// Answers `authStatus()` from a queue; the last answer repeats. Everything else is unused here.
@MainActor
final class AccountsAPIGateFake: AccountsAPI {
    var statuses: [AuthStatus?]
    var statusError: (any Error)?
    private(set) var statusReads = 0
    var ticket = "tkt-1"
    var ticketError: (any Error)?
    private(set) var ticketRequests = 0

    init(_ statuses: [AuthStatus?]) { self.statuses = statuses }

    /// While set, each status read waits for `resumeStatus` instead of answering.
    var holdStatuses = false
    private var heldStatuses: [CheckedContinuation<AuthStatus?, Never>] = []
    var heldStatusCount: Int { heldStatuses.count }

    nonisolated func authStatus() async throws -> AuthStatus? {
        try await readStatus()
    }

    private func readStatus() async throws -> AuthStatus? {
        statusReads += 1
        if let statusError { throw statusError }
        if holdStatuses { return await withCheckedContinuation { heldStatuses.append($0) } }
        return statuses.count > 1 ? statuses.removeFirst() : statuses.first ?? nil
    }

    /// Answers the held read that started `index`-th.
    func resumeStatus(_ index: Int, with status: AuthStatus?) {
        heldStatuses[index].resume(returning: status)
    }

    nonisolated func startEmailSignIn(email: String) async throws -> String { "" }
    nonisolated func verifyEmailSignIn(challengeID: String, code: String) async throws -> Bool { false }
    nonisolated func startEmailConfirmation(email: String) async throws -> String { "" }
    nonisolated func verifyEmailConfirmation(challengeID: String, code: String) async throws {}
    nonisolated func passkeySignInOptions() async throws -> Data { Data() }
    nonisolated func verifyPasskeySignIn(_ response: Data) async throws {}
    nonisolated func passkeyRegistrationOptions() async throws -> Data { Data() }
    nonisolated func registerPasskey(_ response: Data) async throws {}
    nonisolated func connectTicket() async throws -> String {
        try await MainActor.run {
            ticketRequests += 1
            if let ticketError { throw ticketError }
            return ticket
        }
    }
}

extension PWUsageAppModelTests {
    private static func on(_ gate: AuthGate) -> AuthStatus { AuthStatus(gate: gate, accountsSignIn: true) }
    private static func off(_ gate: AuthGate) -> AuthStatus { AuthStatus(gate: gate, accountsSignIn: false) }

    private func makeGateModel(
        api: ApplicationAPISpy,
        accounts: AccountsAPIGateFake,
        isDemo: Bool = false
    ) throws -> PWUsageAppModel {
        PWUsageAppModel(
            configuration: try Self.makeConfiguration(),
            api: api,
            userDefaults: makeDefaults(),
            accountsAPI: accounts,
            isDemo: isDemo
        )
    }

    @Test("Bootstrap reads the gate and routes an accounts-on gate to its screen")
    func testBootstrapReadsTheGate() async throws {
        let accounts = AccountsAPIGateFake([Self.on(.confirmEmail)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeGateModel(api: api, accounts: accounts)

        await model.bootstrap()

        #expect(model.gate == .confirmEmail)
        #expect(model.accountsSignIn)
        #expect(model.screenState == .accountGate(.confirmEmail))
        #expect(model.sites.isEmpty, "A gate that is not ready must not publish sites.")
    }

    @Test("A disconnect closes the current home when the server requires Tesla reconnection")
    func accountDisconnect() async throws {
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let accounts = AccountsAPIGateFake([Self.on(.ready), Self.on(.reconnectTesla)])
        let model = try makeGateModel(api: api, accounts: accounts)
        await model.bootstrap()
        await model.teslaDisconnected(scope: "previous-account")
        #expect(model.screenState == .signedIn)
        await model.teslaDisconnected(scope: model.accountScopeID)
        #expect(model.screenState == .accountGate(.reconnectTesla))
        #expect(model.coordinator == nil)
        #expect(model.sites.isEmpty)
    }

    @Test("Foreground re-reads the gate and follows it")
    func testForegroundRereadsTheGate() async throws {
        let accounts = AccountsAPIGateFake([Self.on(.ready), Self.on(.confirmEmail)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeGateModel(api: api, accounts: accounts)
        model.scenePhaseChanged(isActive: true)
        await model.bootstrap()
        #expect(model.gate == .ready)
        #expect(model.screenState == .signedIn)

        model.scenePhaseChanged(isActive: false)
        model.scenePhaseChanged(isActive: true)
        try await waitUntil { model.gate == .confirmEmail }

        #expect(model.screenState == .accountGate(.confirmEmail))
    }

    @Test("A nil or failed read keeps the current screen")
    func testNilGateKeepsTheCurrentScreen() async throws {
        let accounts = AccountsAPIGateFake([Self.on(.ready), nil])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeGateModel(api: api, accounts: accounts)
        await model.bootstrap()
        #expect(model.screenState == .signedIn)

        await model.refreshGate()
        #expect(model.gate == .ready)
        #expect(model.screenState == .signedIn)

        accounts.statusError = PWUsageAPIError.invalidResponse
        await model.refreshGate()
        #expect(model.gate == .ready)
        #expect(model.screenState == .signedIn)
    }

    @Test("Switch off and signed out shows today's Tesla sign-in")
    func testSwitchOffSignedOutShowsTeslaSignIn() async throws {
        let accounts = AccountsAPIGateFake([Self.off(.teslaSignIn)])
        let api = ApplicationAPISpy(sites: [], sitesError: PWUsageAPIError.signInRequired)
        let model = try makeGateModel(api: api, accounts: accounts)

        await model.bootstrap()

        #expect(model.gate == .teslaSignIn)
        #expect(!model.accountsSignIn)
        #expect(model.screenState == .signedOut)
    }

    @Test("Switch off keeps the existing reconnect behaviour")
    func switchOffReconnectAddsNoScreen() async throws {
        let accounts = AccountsAPIGateFake([Self.off(.reconnectTesla)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeGateModel(api: api, accounts: accounts)

        await model.bootstrap()

        #expect(model.screenState == .signedIn)
    }

    @Test("Leaving a gate for ready loads the sites")
    func gateBecomingReadyLoadsSites() async throws {
        let accounts = AccountsAPIGateFake([Self.on(.connectTesla), Self.on(.ready)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeGateModel(api: api, accounts: accounts)
        await model.bootstrap()
        #expect(model.screenState == .accountGate(.connectTesla))

        await model.refreshGate()

        #expect(model.screenState == .signedIn)
        // Bootstrap's fetch raced the gate and was discarded; clearing the gate loads the sites once more.
        #expect(api.siteFetchCount == 2)
    }

    @Test("Foreground while gated neither reloads sites nor leaves the gate")
    func foregroundWhileGatedKeepsTheGate() async throws {
        let accounts = AccountsAPIGateFake([Self.on(.ready), Self.on(.confirmEmail)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeGateModel(api: api, accounts: accounts)
        model.scenePhaseChanged(isActive: true)
        await model.bootstrap()
        await model.refreshGate()
        #expect(model.screenState == .accountGate(.confirmEmail))
        let fetches = api.siteFetchCount

        api.sitesError = PWUsageAPIError.signInRequired
        let appliedBefore = model.appliedGateSerial
        model.scenePhaseChanged(isActive: false)
        model.scenePhaseChanged(isActive: true)
        // The foreground status read has been applied; from here nothing may leave the gate.
        try await waitUntil { model.appliedGateSerial > appliedBefore }

        try await staysTrue {
            api.siteFetchCount == fetches && model.screenState == .accountGate(.confirmEmail)
        }
    }

    @Test("Switching the accounts switch off while gated returns to today's signed-out screen")
    func switchTurnedOffWhileGatedLeavesTheGate() async throws {
        let accounts = AccountsAPIGateFake([Self.on(.confirmEmail), Self.off(.teslaSignIn)])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeGateModel(api: api, accounts: accounts)
        await model.bootstrap()
        #expect(model.screenState == .accountGate(.confirmEmail))

        await model.refreshGate()

        #expect(model.screenState == .signedOut)
    }

    @Test("Demo mode never reads the gate")
    func testDemoModeNeverReadsTheGate() async throws {
        let accounts = AccountsAPIGateFake([Self.on(.signIn(passkeysAvailable: false))])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeGateModel(api: api, accounts: accounts, isDemo: true)

        model.scenePhaseChanged(isActive: true)
        await model.bootstrap()
        await model.refreshGate()

        #expect(accounts.statusReads == 0)
        #expect(model.gate == nil)
    }
}

extension PWUsageAppModelTests {
    private func makeConnectModel(
        api: ApplicationAPISpy,
        accounts: AccountsAPIGateFake,
        status: AuthStatus,
        session: AppAuthWebSession
    ) throws -> PWUsageAppModel {
        let configuration = try Self.makeConfiguration()
        accounts.statuses = [status]
        return PWUsageAppModel(
            configuration: configuration,
            api: api,
            userDefaults: makeDefaults(),
            authService: MobileAuthService(configuration: configuration, api: api) { url, _, completion in
                session.loginURL = url
                session.completion = completion
                return session
            },
            accountsAPI: accounts
        )
    }

    private static func mobileState(of session: AppAuthWebSession) throws -> String {
        let url = try #require(session.loginURL)
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        return try #require(components?.queryItems?.first { $0.name == "mobile_state" }?.value)
    }

    @Test("A connect refusal keeps the session and shows the refusal copy")
    func testRefusalKeepsTheSession() async throws {
        let accounts = AccountsAPIGateFake([])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let session = AppAuthWebSession()
        let model = try makeConnectModel(
            api: api, accounts: accounts,
            status: AuthStatus(gate: .connectTesla, accountsSignIn: true), session: session
        )
        await model.bootstrap()
        #expect(model.screenState == .accountGate(.connectTesla))

        let connect = Task { await model.connectTesla() }
        try await waitUntil { session.completion != nil }
        let state = try Self.mobileState(of: session)
        #expect(session.loginURL?.query?.contains("connect_ticket=tkt-1") == true)
        let reason = "signed_in_account_not_empty"
        session.completion?(
            URL(string: "pwusage://auth/callback?error=connect_refused&reason=\(reason)&state=\(state)"), nil)
        await connect.value

        #expect(model.signInMessage == ConnectRefusal.signedInAccountNotEmpty.message)
        #expect(model.screenState == .accountGate(.connectTesla))
        #expect(api.cookieClearCount == 0)
        #expect(!model.isSigningIn)
    }

    @Test("connect_unavailable asks to try again")
    func testConnectUnavailableMessage() async throws {
        let accounts = AccountsAPIGateFake([])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let session = AppAuthWebSession()
        let model = try makeConnectModel(
            api: api, accounts: accounts,
            status: AuthStatus(gate: .connectTesla, accountsSignIn: true), session: session
        )
        await model.bootstrap()
        let connect = Task { await model.connectTesla() }
        try await waitUntil { session.completion != nil }
        let state = try Self.mobileState(of: session)
        session.completion?(URL(string: "pwusage://auth/callback?error=connect_unavailable&state=\(state)"), nil)
        await connect.value

        #expect(model.signInMessage == "Something changed while connecting. Try again.")
    }

    @Test("A ticket request that fails with 401 re-reads the gate")
    func testTicketUnauthorizedRefreshesGate() async throws {
        let accounts = AccountsAPIGateFake([])
        accounts.ticketError = AccountsAPIError.rejected(statusCode: 401)
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeConnectModel(
            api: api, accounts: accounts,
            status: AuthStatus(gate: .connectTesla, accountsSignIn: true), session: AppAuthWebSession()
        )
        await model.bootstrap()
        let reads = accounts.statusReads
        accounts.statuses = [AuthStatus(gate: .signIn(passkeysAvailable: false), accountsSignIn: true)]

        await model.connectTesla()

        #expect(accounts.statusReads > reads)
        #expect(model.screenState == .accountGate(.signIn(passkeysAvailable: false)))
    }

    @Test("With accounts on, reconnect asks for a ticket")
    func testReconnectUsesTheTicketWhenAccountsAreOn() async throws {
        let accounts = AccountsAPIGateFake([])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let session = AppAuthWebSession()
        let model = try makeConnectModel(
            api: api, accounts: accounts,
            status: AuthStatus(gate: .ready, accountsSignIn: true), session: session
        )
        await model.bootstrap()
        #expect(model.screenState == .signedIn)

        let reconnect = Task { await model.reconnectTesla() }
        try await waitUntil { session.completion != nil }
        #expect(accounts.ticketRequests == 1)
        #expect(session.loginURL?.query?.contains("connect_ticket=tkt-1") == true)
        session.completion?(nil, ASWebAuthenticationSessionError(.canceledLogin))
        await reconnect.value
        #expect(model.screenState == .signedIn)
    }

    @Test("With accounts off, reconnect sends no ticket")
    func testReconnectSendsNoTicketWhenAccountsAreOff() async throws {
        let accounts = AccountsAPIGateFake([])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let session = AppAuthWebSession()
        let model = try makeConnectModel(
            api: api, accounts: accounts,
            status: AuthStatus(gate: .ready, accountsSignIn: false), session: session
        )
        await model.bootstrap()
        let reconnect = Task { await model.reconnectTesla() }
        try await waitUntil { session.completion != nil }
        #expect(accounts.ticketRequests == 0)
        #expect(session.loginURL?.query?.contains("connect_ticket") == false)
        session.completion?(nil, ASWebAuthenticationSessionError(.canceledLogin))
        await reconnect.value
    }

    @Test("A Tesla 409 with accounts on re-reads the gate")
    func testTeslaConnectionRequiredRefreshesGate() async throws {
        let accounts = AccountsAPIGateFake([])
        let api = ApplicationAPISpy(sites: [Self.site("site-1")])
        let model = try makeConnectModel(
            api: api, accounts: accounts,
            status: AuthStatus(gate: .ready, accountsSignIn: true), session: AppAuthWebSession()
        )
        await model.bootstrap()
        let coordinator = try #require(model.coordinator)
        accounts.statuses = [AuthStatus(gate: .reconnectTesla, accountsSignIn: true)]

        coordinator.requiresTeslaReconnect = true

        try await waitUntil { model.screenState == .accountGate(.reconnectTesla) }
    }
}

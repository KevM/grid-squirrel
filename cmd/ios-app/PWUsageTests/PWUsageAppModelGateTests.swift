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

    init(_ statuses: [AuthStatus?]) { self.statuses = statuses }

    nonisolated func authStatus() async throws -> AuthStatus? {
        try await MainActor.run {
            statusReads += 1
            if let statusError { throw statusError }
            return statuses.count > 1 ? statuses.removeFirst() : statuses.first ?? nil
        }
    }

    nonisolated func startEmailSignIn(email: String) async throws -> String { "" }
    nonisolated func verifyEmailSignIn(challengeID: String, code: String) async throws {}
    nonisolated func startEmailConfirmation(email: String) async throws -> String { "" }
    nonisolated func verifyEmailConfirmation(challengeID: String, code: String) async throws {}
    nonisolated func passkeySignInOptions() async throws -> Data { Data() }
    nonisolated func verifyPasskeySignIn(_ response: Data) async throws {}
    nonisolated func passkeyRegistrationOptions() async throws -> Data { Data() }
    nonisolated func registerPasskey(_ response: Data) async throws {}
    nonisolated func connectTicket() async throws -> String { "" }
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
        #expect(api.siteFetchCount == 0, "A gate that is not ready must not load sites.")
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
        #expect(api.siteFetchCount == 1)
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
        model.scenePhaseChanged(isActive: false)
        model.scenePhaseChanged(isActive: true)
        try await Task.sleep(for: .milliseconds(200))

        #expect(api.siteFetchCount == fetches)
        #expect(model.screenState == .accountGate(.confirmEmail))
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

import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct AccountGateSessionTests {
    private static func on(_ gate: AuthGate) -> AuthStatus { AuthStatus(gate: gate, accountsSignIn: true) }
    private static func off(_ gate: AuthGate) -> AuthStatus { AuthStatus(gate: gate, accountsSignIn: false) }

    private final class Session: AccountGateSession {
        var screenState = SessionScreen.signedIn
        var gateSession = AccountGateState()
        var authStatus: AuthStatus?
        let accountsAPI: (any AccountsAPI)?
        var isDemo = false
        var isSigningOut = false
        var hasLocalSessionToEnd = true
        var effects: [String] = []

        init(_ accounts: AccountsAPIGateFake?) { accountsAPI = accounts }
        func invalidateSession(message _: String?, refreshStatus _: Bool) async {
            effects.append("invalidate")
            gateSession.invalidatePendingReads()
            screenState = .signedOut
        }
        func restoreGateSession() { effects.append("restore") }
        func prepareForGate(_: AuthGate) { effects.append("prepare") }
        func reloadSitesAfterSignIn() async { effects.append("reload") }
    }

    @Test("A nil or failed read keeps the current screen")
    func testNilGateKeepsTheCurrentScreen() async throws {
        let accounts = AccountsAPIGateFake([Self.on(.ready), nil])
        let model = Session(accounts)
        await model.refreshGate()
        #expect(model.screenState == .signedIn)

        await model.refreshGate()
        #expect(model.gate == .ready)
        #expect(model.screenState == .signedIn)

        accounts.statusError = PWUsageAPIError.invalidResponse
        await model.refreshGate()
        #expect(model.gate == .ready)
        #expect(model.screenState == .signedIn)
    }

    @Test("Switching the accounts switch off while gated returns to today's signed-out screen")
    func switchTurnedOffWhileGatedLeavesTheGate() async throws {
        let accounts = AccountsAPIGateFake([Self.on(.confirmEmail), Self.off(.teslaSignIn)])
        let model = Session(accounts)
        await model.refreshGate()
        #expect(model.screenState == .accountGate(.confirmEmail))

        await model.refreshGate()

        #expect(model.screenState == .signedOut)
    }

    @Test("A gate answer that started earlier but lands later is ignored")
    func olderGateAnswerIsDropped() async throws {
        let accounts = AccountsAPIGateFake([Self.on(.ready)])
        let model = Session(accounts)
        await model.refreshGate()
        #expect(model.screenState == .signedIn)

        accounts.holdStatuses = true
        let stale = Task { await model.refreshGate() }
        try await eventually { accounts.heldStatusCount == 1 }
        let fresh = Task { await model.refreshGate() }
        try await eventually { accounts.heldStatusCount == 2 }

        accounts.resumeStatus(1, with: Self.on(.ready))
        _ = await fresh.value
        accounts.resumeStatus(0, with: Self.on(.confirmEmail))
        _ = await stale.value

        #expect(model.gate == .ready)
        #expect(model.screenState == .signedIn)
    }

    @Test func readyReloadsOnlyOnceAfterAnAccountGate() async {
        let model = Session(AccountsAPIGateFake([Self.on(.confirmEmail), Self.on(.ready)]))
        await model.refreshGate()
        #expect(await model.refreshGate())
        #expect(!(await model.refreshGate()))
        #expect(model.effects == ["prepare", "restore", "reload"])
    }

    @Test func invalidationRetiresPendingAnswer() async throws {
        let accounts = AccountsAPIGateFake([])
        accounts.holdStatuses = true
        let model = Session(accounts)
        let pending = Task { await model.readGate() }
        try await eventually { accounts.heldStatusCount == 1 }
        model.gateSession.invalidatePendingReads()
        accounts.resumeStatus(0, with: Self.on(.ready))
        #expect(await pending.value == .superseded)
        #expect(model.authStatus == nil)
    }

    @Test func logoutSuppressesPasskeysUntilTheNextAcceptedSession() async {
        let signIn = Self.on(.signIn(passkeysAvailable: true))
        let model = Session(AccountsAPIGateFake([signIn, Self.on(.ready), signIn]))
        model.gateSession.suppressPasskeyAfterSignOut = true
        await model.refreshGate()
        #expect(model.screenState == .accountGate(signIn.gate))
        #expect(!model.canAutoPromptForPasskey)
        #expect(model.effects == ["invalidate", "prepare"])
        await model.refreshGate()
        await model.refreshGate()
        #expect(model.canAutoPromptForPasskey)
    }

    @Test func bootstrapNeedsAnUnverifiedOrTransientScreen() {
        #expect(!SessionScreen.signedIn.canBootstrap(verified: true))
        #expect(SessionScreen.signedIn.canBootstrap(verified: false))
        #expect(SessionScreen.noSites.canBootstrap(verified: true))
        #expect(!SessionScreen.accountGate(.confirmEmail).canBootstrap(verified: false))
        #expect(!SessionScreen.signedOut.canBootstrap(verified: false))
    }

    @Test(arguments: [true, false])
    func expiryMessageOnLaunchDependsOnPendingControl(hasControl: Bool) throws {
        let failure = SessionLoad.launch(rejectedSiteID: nil).failure(
            PWUsageAPIError.signInRequired, hasControl: hasControl, keepsSession: false)
        guard case let .invalidate(message, clearsUpdate) = failure else {
            Issue.record("Expected session invalidation")
            return
        }
        #expect((message != nil) == hasControl)
        #expect(!clearsUpdate)
    }

    @Test func transportFailurePreservesUpdateGate() {
        let failure = SessionLoad.updateRetry.failure(URLError(.timedOut), hasControl: false, keepsSession: false)
        guard case .keepUpdate = failure else {
            Issue.record("A failed compatibility check must keep the update screen")
            return
        }
    }

    @Test(arguments: [true, false])
    func failedReloadRespectsSessionEvidence(verified: Bool) {
        let failure = SessionLoad.reload.failure(URLError(.timedOut), hasControl: false, keepsSession: verified)
        guard case let .reloadOffline(screen) = failure else {
            Issue.record("Expected offline fallback")
            return
        }
        #expect(screen == (verified ? .unavailable : .signedOut))
    }

    @Test func selectedSiteMustStillBelongToASignedInSession() {
        let sites = [MobileSite(id: "one", name: "Home", utility: "Utility")]
        #expect(SessionScreen.signedIn.home(among: sites, selectedID: "one")?.id == "one")
        #expect(SessionScreen.signedIn.home(among: sites, selectedID: "old") == nil)
        #expect(SessionScreen.signedOut.home(among: sites, selectedID: "one") == nil)
    }
}

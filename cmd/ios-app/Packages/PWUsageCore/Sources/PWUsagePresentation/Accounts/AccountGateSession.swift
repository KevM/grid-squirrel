import PWUsageCore

/// How a gate read ended.
enum AccountGateRead: Equatable {
    /// No answer: no accounts client, a failed request, or a status the gate does not know.
    case unreadable
    /// A newer read was applied first, so this answer was dropped.
    case superseded
    /// Applied. `reloadedSites` is true when the gate had held the sites back and this read
    /// cleared it, so the sites were reloaded here and the caller must not load them again.
    case applied(reloadedSites: Bool)
}

/// Invalidation retires pending responses without losing the identity of a previously
/// accepted answer that is still finishing its local session cleanup.
struct AccountGateState {
    private var requested = 0
    private(set) var applied = 0
    var passkeysAvailableHint = false
    var suppressPasskeyAfterSignOut = false

    mutating func beginRead() -> Int {
        requested += 1
        return requested
    }

    mutating func invalidatePendingReads() { requested += 1 }

    mutating func accept(_ serial: Int) -> Bool {
        guard serial == requested, serial > applied else { return false }
        applied = serial
        return true
    }
}

@MainActor
protocol AccountGateSession: AnyObject {
    var screenState: SessionScreen { get set }
    var gateSession: AccountGateState { get set }
    var authStatus: AuthStatus? { get set }
    var accountsAPI: (any AccountsAPI)? { get }
    var isDemo: Bool { get }
    var isSigningOut: Bool { get }
    var hasLocalSessionToEnd: Bool { get }

    func invalidateSession(message: String?, refreshStatus: Bool) async
    func restoreGateSession()
    func prepareForGate(_ gate: AuthGate)
    func reloadSitesAfterSignIn() async
}

extension AccountGateSession {
    var gate: AuthGate? { authStatus?.gate }
    var accountsSignIn: Bool { authStatus?.accountsSignIn ?? false }

    var isGated: Bool {
        if case .accountGate = screenState { return true }
        return false
    }

    /// A missing status is not evidence that the server uses Tesla sign-in.
    var allowsTeslaSignIn: Bool {
        accountsAPI == nil || authStatus?.accountsSignIn == false
    }

    // Explicit logout leaves this sign-in screen quiet, including foreground refreshes.
    // A new app process can try the saved preference again.
    var canAutoPromptForPasskey: Bool {
        !gateSession.suppressPasskeyAfterSignOut && gate == .signIn(passkeysAvailable: true)
    }

    /// Reads the server's sign-in gate. A missing answer keeps the previous status and the current
    /// screen. The demo has no server session and never asks.
    /// Returns `true` when the gate had held the sites back and this read cleared it, so the sites
    /// were reloaded here and the caller must not load them again.
    @discardableResult
    func refreshGate() async -> Bool {
        if case .applied(reloadedSites: true) = await readGate() { return true }
        return false
    }

    func readGate() async -> AccountGateRead {
        guard !isDemo, let accountsAPI else { return .unreadable }
        let serial = gateSession.beginRead()
        let status: AuthStatus?
        do {
            status = try await accountsAPI.authStatus()
        } catch {
            return .unreadable
        }
        guard let status else { return .unreadable }
        // A read that began earlier but finished later describes an older moment; the newer one stands.
        guard !Task.isCancelled, gateSession.accept(serial) else { return .superseded }
        authStatus = status
        if !status.gate.endsSession(accountsSignIn: status.accountsSignIn), !isSigningOut {
            gateSession.suppressPasskeyAfterSignOut = false
        }
        if case let .signIn(passkeysAvailable) = status.gate { gateSession.passkeysAvailableHint = passkeysAvailable }
        let wasGated = isGated
        // A session the server no longer accepts ends here the way an expired one does; the sites
        // fetch of a cold launch cannot, because this read bumps the install generation past it.
        if status.gate.endsSession(accountsSignIn: status.accountsSignIn), hasLocalSessionToEnd,
           status.accountsSignIn || screenState != .signedOut {
            await invalidateSession(message: nil, refreshStatus: false)
            guard serial == gateSession.applied else { return .superseded }
        }
        routeToGate(status)
        guard wasGated, !isGated, status.gate == .ready else { return .applied(reloadedSites: false) }
        // The server confirmed the session this sign-in made; sites that then fail to load are a
        // retryable error, not a signed-out device.
        if status.accountsSignIn { restoreGateSession() }
        await reloadSitesAfterSignIn()
        return .applied(reloadedSites: true)
    }

    func routeToGate(_ status: AuthStatus) {
        guard status.accountsSignIn else {
            // The switch was turned off under a gate: today's flows own the screen again.
            if isGated { screenState = status.gate == .ready ? .bootstrapping : .signedOut }
            return
        }
        switch status.gate {
        case .ready:
            if isGated { screenState = .bootstrapping }
        case .teslaSignIn:
            if isGated { screenState = .signedOut }
        case .signIn, .confirmEmail, .connectTesla, .reconnectTesla:
            prepareForGate(status.gate)
            screenState = .accountGate(status.gate)
        }
    }
}

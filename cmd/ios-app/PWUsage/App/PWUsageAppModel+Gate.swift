import PWUsageCore

extension PWUsageAppModel {
    /// Reads the server's sign-in gate. A missing answer (no accounts client, a failed request, or a
    /// status the gate does not know) keeps the previous status and the current screen. The demo has
    /// no server session and never asks.
    func refreshGate() async {
        guard !isDemo, let accountsAPI else { return }
        let status: AuthStatus?
        do {
            status = try await accountsAPI.authStatus()
        } catch {
            return
        }
        guard let status else { return }
        authStatus = status
        routeToGate(status)
    }

    /// With the switch off the gate adds no screen: today's sign-in and reconnect flows own those cases.
    private func routeToGate(_ status: AuthStatus) {
        guard status.accountsSignIn else { return }
        switch status.gate {
        case .ready:
            if case .accountGate = screenState { screenState = .bootstrapping }
        case .teslaSignIn:
            break
        case .signIn, .confirmEmail, .connectTesla, .reconnectTesla:
            if screenState == .signedIn { teardownCoordinator() }
            screenState = .accountGate(status.gate)
        }
    }

    /// A gate that cleared while the app was away loads the sites the earlier gate held back.
    func refreshGateAfterForeground() async {
        await refreshGate()
        if screenState == .bootstrapping, gate == .ready { await reloadSitesAfterSignIn() }
    }
}

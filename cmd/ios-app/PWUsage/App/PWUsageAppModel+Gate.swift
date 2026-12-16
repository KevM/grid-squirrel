import PWUsageCore

extension PWUsageAppModel {
    /// Reads the server's sign-in gate. A missing answer (no accounts client, a failed request, or a
    /// status the gate does not know) keeps the previous status and the current screen. The demo has
    /// no server session and never asks.
    /// Returns `true` when the gate had held the sites back and this read cleared it, so the sites
    /// were reloaded here and the caller must not load them again.
    @discardableResult
    func refreshGate() async -> Bool {
        guard !isDemo, let accountsAPI else { return false }
        let status: AuthStatus?
        do {
            status = try await accountsAPI.authStatus()
        } catch {
            return false
        }
        guard let status else { return false }
        authStatus = status
        let wasGated = isGated
        routeToGate(status)
        guard wasGated, !isGated, status.gate == .ready else { return false }
        await reloadSitesAfterSignIn()
        return true
    }

    /// The passkey service the sign-in screen and its email flow share. Built once per model, on first use.
    func passkeyService(api: any AccountsAPI) -> PasskeyService {
        if let passkeys { return passkeys }
        let service = PasskeyService(
            api: api,
            authorizer: SystemPasskeyAuthorizer(),
            defaults: userDefaults,
            passkeysAvailable: { [weak self] in
                if case .signIn(true)? = self?.gate { return true }
                return false
            },
            refreshGate: { [weak self] in await self?.refreshGate() ?? false }
        )
        passkeys = service
        return service
    }

    var isGated: Bool {
        if case .accountGate = screenState { return true }
        return false
    }

    /// With the switch off the gate adds no screen: today's sign-in and reconnect flows own those cases.
    private func routeToGate(_ status: AuthStatus) {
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
            if screenState == .signedIn { teardownCoordinator() }
            // An attempt still in flight must not publish sites over the gate.
            siteInstallGeneration += 1
            screenState = .accountGate(status.gate)
        }
    }

    /// A gate that cleared while the app was away loads the sites the earlier gate held back.
    func refreshGateAfterForeground() async {
        await refreshGate()
    }
}

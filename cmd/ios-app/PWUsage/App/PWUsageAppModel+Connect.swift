import PWUsageCore

extension PWUsageAppModel {
    /// A legacy handoff can replace the account, even if the same homes are returned.
    /// Invalidate the old scope before storing the cookie, including when expiry raced the sheet.
    func legacySignIn() async throws {
        let needsConfirmation = coordinator?.requiresTeslaReconnect == true
        var discardedGeneration: Int?
        try await authService.signIn { [weak self] in
            guard let self, accountScopeID != nil || offlineAccess != nil || expiredAccess != nil else { return }
            discardHome()
            discardedGeneration = siteInstallGeneration
        }
        guard discardedGeneration == siteInstallGeneration, !isSigningOut else { return }
        await bootstrap()
        if needsConfirmation, let coordinator, coordinator.canRequestAccountData {
            await coordinator.refreshAll(trigger: .automaticRecovery)
        }
    }

    /// The Tesla login sheet. With accounts on, a single-use ticket first ties the sheet to the
    /// signed-in account (the sheet shares no cookies with the app); off, it is today's sign-in.
    func runTeslaLogin() async throws {
        // A successful homes read can restore the dashboard before the sign-in mode is known.
        if accountsAPI != nil, authStatus == nil {
            let generation = siteInstallGeneration
            guard case .applied = await readGate(), generation == siteInstallGeneration,
                  screenState == .signedIn, !isSigningOut, !Task.isCancelled
            else { throw PWUsageAPIError.invalidResponse }
        }
        if allowsTeslaSignIn { return try await legacySignIn() }
        guard accountsSignIn, let accountsAPI else { throw PWUsageAPIError.invalidResponse }
        let ticket = try await accountsAPI.connectTicket()
        try await authService.connectTesla(ticket: ticket)
    }

    /// The message for a failed Tesla login, or nil when the person cancelled. A refusal never ends
    /// the session; a ticket request the server answers 401 means the session is gone, so the gate
    /// is re-read.
    func connectFailureMessage(_ error: Error, fallback: String) async -> String? {
        if let authError = error as? MobileAuthService.AuthError {
            switch authError {
            case .cancelled: return nil
            case .connectUnavailable:
                // The session may be what changed; the next gate read sends a stale one to sign-in.
                if accountsSignIn { await refreshGate() }
                return Self.signInMessage(for: authError)
            case .connectRefused, .noSites: return Self.signInMessage(for: authError)
            default: return fallback
            }
        }
        if accountsSignIn, Self.isUnauthorized(error) { await refreshGate() }
        return fallback
    }

    private static func isUnauthorized(_ error: Error) -> Bool {
        (error as? AccountsAPIError) == .rejected(statusCode: 401) || (error as? PWUsageAPIError) == .signInRequired
    }

    /// Connect or reconnect Tesla from the account gate screens.
    func connectTesla() async {
        if isDemo { return presentDemoSheet() }
        guard accountsSignIn, !isSigningIn, !isSigningOut else { return }
        isSigningIn = true
        signInMessage = nil
        defer { isSigningIn = false }
        let wasAuthenticated = authService.isAuthenticated
        let screen = screenState
        do {
            try await runTeslaLogin()
        } catch {
            if wasAuthenticated { authService.restoreAuthenticatedSession() }
            let message = await connectFailureMessage(error, fallback: "Could not connect Tesla. Try again.")
            // A gate read that moved to another screen already owns the message; this one is for the old screen.
            if screenState == screen { signInMessage = message }
            return
        }
        switch await readGate() {
        case .applied(reloadedSites: true), .superseded: return
        case .applied(reloadedSites: false): if !isGated { await reloadSitesAfterSignIn() }
        case .unreadable: signInMessage = "Something went wrong. Try again."
        }
    }
}

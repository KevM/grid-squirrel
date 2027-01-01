import Foundation
import PWUsageCore

extension PWUsageAppModel {
    func signIn() async {
        if isDemo { return presentDemoSheet() }
        guard allowsTeslaSignIn, !isSigningIn, !isSigningOut else { return }
        isSigningIn = true
        signInMessage = nil
        defer { isSigningIn = false }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        do {
            try await completeSignIn(generation: generation)
        } catch {
            guard generation == siteInstallGeneration else { return }
            await handleSignInFailure(error)
        }
    }

    private func handleSignInFailure(_ error: any Error) async {
        switch error {
        case let error as PWUsageAPIError:
            if case .updateRequired(let requirement) = error {
                requireAppUpdate(requirement)
            } else if error == .signInRequired {
                await invalidateSession(message: "Sign-in expired. Try again.")
            } else if authService.isAuthenticated {
                screenState = .unavailable
                signInMessage =
                    "You’re signed in, but \(Brand.name) could not load your sites. "
                        + "Check your connection and try again."
            } else {
                screenState = .signedOut
                signInMessage = "Could not complete sign-in. Try again."
            }
        case let error as MobileAuthService.AuthError:
            screenState = .signedOut
            // The server has accounts on, but this launch could not see it: re-read so the account sign-in shows.
            if error == .accountSignInRequired { _ = await refreshGate() }
            signInMessage = Self.signInMessage(for: error)
        default:
            screenState = .signedOut
            signInMessage = "Could not connect to \(Brand.name). Try again."
        }
    }

    private func completeSignIn(generation: Int) async throws {
        try await legacySignIn()
        guard generation == siteInstallGeneration, !Task.isCancelled else { return }
        let availableSites = try await api.fetchSites()
        await installAuthorizedSites(availableSites, generation: generation)
        guard generation == siteInstallGeneration, !Task.isCancelled else { return }
        _ = await refreshGate()
    }

    static func signInMessage(for error: MobileAuthService.AuthError) -> String? {
        switch error {
        case .cancelled: nil
        case .connectUnavailable: "Something changed while connecting. Try again."
        case .accountSignInRequired: "This account signs in with its email or a passkey."
        case let .connectRefused(refusal): refusal.message
        case .noSites:
            "Tesla sign-in worked, but this account has no Powerwall access. "
                + "If someone removed your access in Tesla, ask them to add you again."
        default: "Could not complete sign-in. Try again."
        }
    }

    /// Reauthorization is optional while the dashboard session is still valid.
    /// Only an authorized API rejecting that session should send the user out.
    func reconnectTesla() async {
        if isDemo { return presentDemoSheet() }
        guard screenState == .signedIn, !isSigningIn else { return }
        isSigningIn = true
        signInMessage = nil
        defer { isSigningIn = false }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        let wasAuthenticated = authService.isAuthenticated
        let screen = screenState
        do {
            try await runTeslaLogin()
        } catch {
            guard generation == siteInstallGeneration else { return }
            // A failed handoff exchange clears the service's local auth flag,
            // even though it does not clear the existing dashboard cookie.
            if wasAuthenticated { authService.restoreAuthenticatedSession() }
            let message = await connectFailureMessage(error, fallback: "Could not reconnect Tesla. Try again.")
            // A gate read that moved to another screen already owns the message; this one is for the old screen.
            if screenState == screen { signInMessage = message }
            return
        }
        guard generation == siteInstallGeneration else { return }
        coordinator?.requiresTeslaCommandReauthorization = false
        await siteHistory?.fullHistory.refresh()
        guard generation == siteInstallGeneration, !Task.isCancelled else { return }
        await reloadSitesAfterSignIn()
        // Only a fresh reading clears the reconnect screen. Stay "Connecting…" until it
        // lands, or the screen offers its button again after the auth sheet closes.
        // The app is asking, not the person: recovery joins the restored poll and imports no history.
        if let coordinator, coordinator.requiresTeslaReconnect, coordinator.canRequestAccountData {
            await coordinator.refreshAll(trigger: .automaticRecovery)
        }
    }
}

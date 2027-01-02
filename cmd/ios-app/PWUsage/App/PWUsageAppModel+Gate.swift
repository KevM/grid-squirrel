import PWUsageCore

extension PWUsageAppModel: AccountGateSession {
    typealias GateRead = AccountGateRead

    func restoreGateSession() {
        authService.restoreAuthenticatedSession()
    }

    func prepareForGate(_ gate: AuthGate) {
        if screenState == .signedIn || expiredAccess != nil {
            discardHome()
            Task { await finishHomeCleanup() }
        }
        // An attempt still in flight must not publish sites over the gate.
        siteInstallGeneration += 1
        // A message belongs to the screen that set it; a different gate screen starts clean.
        if screenState != .accountGate(gate) { signInMessage = nil }
    }

    func retrySignInOptions() async {
        guard screenState == .signedOut, !isSigningOut, !allowsTeslaSignIn else { return }
        screenState = .bootstrapping
        await bootstrap()
    }

    /// With accounts on, a session that ends (sign-out, expiry) goes to the account sign-in, never to
    /// Tesla's. The last known passkey offer shows until the server's answer replaces it; with the
    /// switch off today's signed-out screen stays.
    func routeToAccountSignInIfNeeded() async {
        guard accountsSignIn, !isDemo, accountsAPI != nil else { return }
        // The account sign-in shows no message; a stale one must not surface on a later gate screen.
        signInMessage = nil
        screenState = .accountGate(.signIn(passkeysAvailable: gateSession.passkeysAvailableHint))
        await refreshGate()
    }

    var passkeyPreference: PasskeyPreference {
        PasskeyPreference(defaults: userDefaults, origin: apiOrigin.absoluteString)
    }

    /// The passkey service shared by sign-in and Account settings. Built once per model, on first use.
    func passkeyService(api: any AccountsAPI) -> PasskeyService {
        if let passkeys { return passkeys }
        let service = PasskeyService(
            api: api,
            authorizer: SystemPasskeyAuthorizer(),
            preference: passkeyPreference,
            passkeysAvailable: { [weak self] in
                if case .signIn(true)? = self?.gate { return true }
                return false
            },
            refreshGate: { [weak self] in
                guard let self else { return true }
                await refreshGate()
                // Still asking to sign in (or never read): the passkey did not take.
                if case .signIn? = gate { return true }
                return gate == nil
            }
        )
        passkeys = service
        return service
    }

    /// Whether the device holds anything a signed-out account sign-in screen would not: a screen other
    /// than that sign-in, cached sites, a coordinator or a session flag. False once the session has
    /// been ended, so repeated sign-in gate reads clear nothing twice.
    var hasLocalSessionToEnd: Bool {
        if case .accountGate(.signIn) = screenState {
            return authService.isAuthenticated || !sites.isEmpty || coordinator != nil || sessionVerified
        }
        return true
    }

    /// A Tesla failure is not a sign-out. Only a ready account with access to this Home
    /// can keep browsing. Legacy sign-in still requires the full reconnect screen.
    var canBrowseSavedHome: Bool {
        guard accountsSignIn, gate == .ready, screenState == .signedIn, !isSigningOut,
              let id = selectedSiteID, let coordinator, coordinator.selectedSiteID == id,
              !coordinator.requiresSignIn, sites.contains(where: { $0.id == id }) else { return false }
        if sessionVerified { return coordinator.canRequestAccountData }
        return offlineAccess?.permitsActivity(siteID: id, scope: accountScopeID, at: accessNow()) == true
    }

    /// Hide the old Home immediately. A disconnect can remove conditional membership.
    /// Only a fresh gate and site list may unlock the previous account's saved readings.
    func teslaDisconnected(scope: String?) async {
        guard accountsSignIn, !isSigningOut, screenState == .signedIn, scope == accountScopeID else { return }
        if let access = offlineAccess {
            lockHome(access)
            if expiredAccess == access {
                await bootstrap()
                return
            }
        }
        let status = AuthStatus(gate: .reconnectTesla, accountsSignIn: true)
        authStatus = status
        routeToGate(status)
        await refreshGate()
    }

    func reloadSitesAfterSignIn() async {
        // Keep external navigation pending until the gate clears and reloads the sites.
        guard !isGated, !isSigningOut else { return }
        if pendingBatteryHoldSiteID != nil { batteryHoldNavigationMessage = nil }
        if expiredAccess != nil {
            screenState = .bootstrapping
            await bootstrap()
            return
        }
        await reloadUngatedSites()
    }

    /// A gate that cleared while the app was away loads the sites the earlier gate held back.
    func refreshGateAfterForeground() async {
        if expiredAccess != nil {
            if siteRequestCount == 0 { await reloadSitesAfterSignIn() }
            return
        }
        await resumeAfterGateRead(await readGate())
    }

    private func resumeAfterGateRead(_ result: GateRead) async {
        guard !isDemo, !isSigningOut, result != .superseded else { return }
        // Until a new install claims this generation, any outstanding site requests
        // predate the revocation and cannot restore the discarded dashboard.
        let resumeBootstrap = revokedHomeGeneration == siteInstallGeneration && screenState == .bootstrapping
        let refreshDashboard = (sessionVerified || coordinator != nil) && siteRequestCount == 0
        if !isGated, resumeBootstrap || refreshDashboard {
            if case .applied(reloadedSites: true) = result { return }
            await reloadSitesAfterSignIn()
            if sessionVerified { awaitingDeletionCheck = false }
            return
        }
        guard awaitingDeletionCheck else { return }
        if case .applied = result, accountsSignIn {
            awaitingDeletionCheck = false
            return
        }
        // Legacy sign-in has no account gate. Only a rejected session ends local access.
        // A network failure keeps the check pending for the next foreground.
        let generation = siteInstallGeneration
        do {
            _ = try await api.fetchSites()
            guard generation == siteInstallGeneration else { return }
            awaitingDeletionCheck = false
        } catch PWUsageAPIError.signInRequired {
            guard generation == siteInstallGeneration, awaitingDeletionCheck else { return }
            await sessionExpired()
        } catch {
            return
        }
    }
}

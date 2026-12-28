import PWUsageCore

extension PWUsageAppModel {
    /// A missing status is not evidence that the server uses Tesla sign-in.
    var allowsTeslaSignIn: Bool {
        accountsAPI == nil || authStatus?.accountsSignIn == false
    }

    func retrySignInOptions() async {
        guard screenState == .signedOut, !isSigningOut, !allowsTeslaSignIn else { return }
        screenState = .bootstrapping
        await bootstrap()
    }

    /// How a gate read ended.
    enum GateRead: Equatable {
        /// No answer: no accounts client, a failed request, or a status the gate does not know.
        case unreadable
        /// A newer read was applied first, so this answer was dropped.
        case superseded
        /// Applied. `reloadedSites` is true when the gate had held the sites back and this read
        /// cleared it, so the sites were reloaded here and the caller must not load them again.
        case applied(reloadedSites: Bool)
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

    func readGate() async -> GateRead {
        guard !isDemo, let accountsAPI else { return .unreadable }
        gateRequestSerial += 1
        let serial = gateRequestSerial
        let status: AuthStatus?
        do {
            status = try await accountsAPI.authStatus()
        } catch {
            return .unreadable
        }
        guard let status else { return .unreadable }
        // A read that began earlier but finished later describes an older moment; the newer one stands.
        guard !Task.isCancelled, serial == gateRequestSerial, serial > appliedGateSerial else { return .superseded }
        appliedGateSerial = serial
        authStatus = status
        if !status.gate.endsSession(accountsSignIn: status.accountsSignIn), !isSigningOut {
            suppressPasskeyAfterSignOut = false
        }
        if case let .signIn(passkeysAvailable) = status.gate { passkeysAvailableHint = passkeysAvailable }
        let wasGated = isGated
        // A session the server no longer accepts ends here the way an expired one does; the sites
        // fetch of a cold launch cannot, because this read bumps the install generation past it.
        if status.gate.endsSession(accountsSignIn: status.accountsSignIn), hasLocalSessionToEnd,
           status.accountsSignIn || screenState != .signedOut {
            await invalidateSession(message: nil, refreshStatus: false)
            guard serial == appliedGateSerial else { return .superseded }
        }
        routeToGate(status)
        guard wasGated, !isGated, status.gate == .ready else { return .applied(reloadedSites: false) }
        // The server confirmed the session this sign-in made; sites that then fail to load are a
        // retryable error, not a signed-out device.
        if status.accountsSignIn { authService.restoreAuthenticatedSession() }
        await reloadSitesAfterSignIn()
        return .applied(reloadedSites: true)
    }

    /// With accounts on, a session that ends (sign-out, expiry) goes to the account sign-in, never to
    /// Tesla's. The last known passkey offer shows until the server's answer replaces it; with the
    /// switch off today's signed-out screen stays.
    func routeToAccountSignInIfNeeded() async {
        guard accountsSignIn, !isDemo, accountsAPI != nil else { return }
        // The account sign-in shows no message; a stale one must not surface on a later gate screen.
        signInMessage = nil
        screenState = .accountGate(.signIn(passkeysAvailable: passkeysAvailableHint))
        await refreshGate()
    }

    // Explicit logout leaves this sign-in screen quiet, including foreground refreshes.
    // A new app process can try the saved preference again.
    var canAutoPromptForPasskey: Bool {
        !suppressPasskeyAfterSignOut && gate == .signIn(passkeysAvailable: true)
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
    private var hasLocalSessionToEnd: Bool {
        if case .accountGate(.signIn) = screenState {
            return authService.isAuthenticated || !sites.isEmpty || coordinator != nil || sessionVerified
        }
        return true
    }

    var isGated: Bool {
        if case .accountGate = screenState { return true }
        return false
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
            if screenState == .signedIn || expiredAccess != nil {
                discardHome()
                Task { await finishHomeCleanup() }
                // Teardown cancels the expiry observer. Build a new coordinator even for the same site.
                coordinator = nil
            }
            // An attempt still in flight must not publish sites over the gate.
            siteInstallGeneration += 1
            // A message belongs to the screen that set it; a different gate screen starts clean.
            if screenState != .accountGate(status.gate) { signInMessage = nil }
            screenState = .accountGate(status.gate)
        }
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

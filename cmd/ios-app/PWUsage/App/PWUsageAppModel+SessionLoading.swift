import Foundation
import PWUsageCore

extension PWUsageAppModel {
    private enum SessionLoad {
        case launch(rejectedSiteID: String?)
        case reload
        case updateRetry
    }

    /// Retries until a terminal state is reached. The `.task` that drives this is
    /// cancelled when the view disappears, which can land inside
    /// `installAuthorizedSites` and leave the screen on the spinner, so a
    /// latch set on entry would strand it with no way back. A generation token
    /// instead: a retry is free to run alongside the attempt it supersedes, and
    /// the older one cannot publish.
    func bootstrap(rejectedSiteID: String? = nil) async {
        guard !isSigningOut else { return }
        enforceAccess()
        await finishHomeCleanup()
        hasBootstrapAttempted = true
        // A held-back screen (a gate, a verified session) only re-reads the gate.
        guard canBootstrap else {
            await refreshGate()
            return
        }
        await loadSession(.launch(rejectedSiteID: rejectedSiteID))
    }

    func reloadUngatedSites() async {
        await loadSession(.reload)
    }

    func retryAfterUpdateRequired() async {
        await loadSession(.updateRetry)
    }

    /// Launch overlaps the gate and homes requests. Reload already has a gate decision.
    /// Claim before either request so a replacement or sign-out supersedes both replies.
    private func loadSession(_ reason: SessionLoad) async {
        guard !isSigningOut else { return }
        siteRequestCount += 1
        defer { siteRequestCount -= 1 }
        let generation = claimSiteInstall()
        async let gate = launchGate(for: reason)
        let result: Result<[MobileSite], any Error>
        do {
            result = try await .success(api.fetchSites())
        } catch {
            result = .failure(error)
        }
        let gateRead = await gate
        guard generation == siteInstallGeneration, !Task.isCancelled else { return }
        if case .launch = reason, !canBootstrap { return }
        switch result {
        case .success(let available):
            if case .launch(let rejected?) = reason, available.contains(where: { $0.id == rejected }) {
                // Avoid restarting polling on a home whose endpoint already rejected this session.
                screenState = .unavailable
                return
            }
            if case .updateRetry = reason { requiredUpdate = nil }
            await installAuthorizedSites(available, generation: generation, gateRead: gateRead)
            guard case .updateRetry = reason, generation == siteInstallGeneration,
                  !Task.isCancelled, screenState == .signedIn, sessionVerified else { return }
            await coordinator?.refreshAll(trigger: .userGesture)
        case .failure(let error):
            await handleSessionFailure(error, reason: reason)
        }
    }

    private func launchGate(for reason: SessionLoad) async -> GateRead? {
        guard case .launch = reason else { return nil }
        return await readGate()
    }

    private func handleSessionFailure(_ error: any Error, reason: SessionLoad) async {
        if case .updateRequired(let requirement) = error as? PWUsageAPIError {
            requireAppUpdate(requirement)
            return
        }
        if error as? PWUsageAPIError == .signInRequired {
            if case .updateRetry = reason { requiredUpdate = nil }
            var message: String? = "Your session expired. Sign in to continue."
            if case .launch = reason, pendingBatteryHoldSiteID == nil { message = nil }
            await invalidateSession(message: message)
            return
        }
        switch reason {
        case .updateRetry:
            // No compatible response yet. Keep the update gate visible.
            return
        case .launch:
            if coordinator == nil { screenState = .unavailable }
            coordinator?.launchSiteCheckFailed()
        case .reload:
            if coordinator == nil { screenState = keepsSession ? .unavailable : .signedOut }
            enterOfflineMode()
        }
        if pendingBatteryHoldSiteID != nil {
            batteryHoldNavigationMessage =
                "Could not verify this control’s site. Check your connection and try again."
        }
    }

    /// A verified signed-in session is already loaded; only the transient states retry.
    private var canBootstrap: Bool {
        switch screenState {
        case .signedIn: !sessionVerified
        case .signedOut, .unavailable, .accountGate: false
        case .bootstrapping, .noSites: true
        }
    }

    /// A failed sites load keeps the session when the device is signed in or, with accounts on, the
    /// server just confirmed it; Tesla's sign-in screen would be wrong for an account session.
    private var keepsSession: Bool {
        expiredAccess != nil || authService.isAuthenticated || (accountsSignIn && gate == .ready)
    }

    func scenePhaseChanged(isActive: Bool) {
        sceneIsActive = isActive
        if isActive, enforceAccess() {
            Task { await bootstrap() }
            return
        }
        defer { updateSiteHistory() }
        if isActive, hasBootstrapAttempted { Task { await refreshGateAfterForeground() } }
        if !isActive { coordinator?.scenePhaseChanged(isActive: false) }
        if sessionVerified, isActive {
            coordinator?.scenePhaseChanged(isActive: true)
            liveActivities?.reconcileInBackground()
            if selectedSiteNeedsBillingDay { Task { await refreshBillingDays() } }
        }
    }
}

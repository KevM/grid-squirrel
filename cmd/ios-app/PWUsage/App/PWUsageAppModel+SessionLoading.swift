import Foundation
import PWUsageCore

extension PWUsageAppModel {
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
        guard screenState.canBootstrap(verified: sessionVerified) else {
            await refreshGate()
            return
        }
        await loadSession(.launch(rejectedSiteID: rejectedSiteID))
    }

    var hasExpiredAccess: Bool { expiredAccess != nil }
    var hasDashboard: Bool { coordinator != nil }

    func refreshAfterUpdate() async {
        await coordinator?.refreshAll(trigger: .userGesture)
    }

    func launchSiteCheckFailed() {
        coordinator?.launchSiteCheckFailed()
    }

    /// A failed sites load keeps the session when the device is signed in or, with accounts on, the
    /// server just confirmed it; Tesla's sign-in screen would be wrong for an account session.
    var keepsSession: Bool {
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

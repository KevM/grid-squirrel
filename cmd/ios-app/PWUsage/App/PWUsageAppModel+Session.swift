import Combine
import PWUsageCore
import SwiftUI

extension PWUsageAppModel {
    func requireAppUpdate(_ requirement: AppUpdateRequirement) {
        requiredUpdate = requirement
    }

    func openSitePicker() {
        guard screenState == .signedIn, !sites.isEmpty else { return }
        isSitePickerPresented = true
    }

    private enum SessionEnd {
        case signOut
        case invalidated
    }

    func signOut() async {
        if isDemo { return presentDemoSheet() }
        await endSession(.signOut, message: nil, refreshStatus: true)
    }

    func sessionExpired() async {
        await invalidateSession(message: "Your session expired. Sign in to continue.")
    }

    func invalidateSession(message: String?, refreshStatus: Bool = true) async {
        await endSession(.invalidated, message: message, refreshStatus: refreshStatus)
    }

    /// Hold the sign-out lock across the entire transition, including any previous cleanup.
    /// Explicit logout drops pending links. Expiry keeps them for the next sign-in.
    private func endSession(_ reason: SessionEnd, message: String?, refreshStatus: Bool) async {
        guard !isSigningOut else { return }
        isSigningOut = true
        defer { isSigningOut = false }
        if reason == .signOut {
            passkeys?.reset()
            suppressPasskeyAfterSignOut = true
        }
        screenState = .signedOut
        let clearedHome = teardownCoordinator()
        cleanupGeneration += 1
        await expiryTask?.value
        await cleanupTask?.value
        let clearedCredentials: Bool
        switch reason {
        case .signOut:
            clearedCredentials = await logoutDevice()
        case .invalidated:
            clearedCredentials = await expireDeviceSession()
        }
        let cleanupFailed = !clearedHome || !clearedCredentials
        screenState = .signedOut
        userDefaults.set(cleanupFailed, forKey: Self.cleanupKey)
        solarCleanupPending = cleanupFailed
        signInMessage = cleanupFailed ? "Could not clear saved home data. Try again." : message
        if refreshStatus { await routeToAccountSignInIfNeeded() }
    }

    private func logoutDevice() async -> Bool {
        // Unregister this device while the cookie is still available.
        await liveActivities?.signOut()
        pendingNavigation = nil
        batteryHoldNavigationMessage = nil
        screenState = .signedOut
        signInMessage = nil
        await EvChargeNotificationScheduler.shared.clearAllNotifications()
        do {
            try await authService.logout(beforeRemoteLogout: clearSignedInState)
        } catch let error as MobileAuthService.AuthError where error == .forecastCleanupFailed {
            return false
        } catch {
            // A remote logout failure does not prevent local sign-out.
        }
        return true
    }

    private func expireDeviceSession() async -> Bool {
        await EvChargeNotificationScheduler.shared.clearAllNotifications()
        await liveActivities?.sessionInvalidated()
        var cleared = true
        do {
            try await authService.invalidateAuthenticatedSession()
        } catch {
            cleared = false
        }
        if awaitingDeletionCheck { passkeyPreference.isPreferred = false }
        await clearSignedInState()
        passkeys?.reset()
        return cleared
    }

    private func clearSignedInState() async {
        awaitingDeletionCheck = false
        coordinator = nil
        coordinatorAuthSubscription = nil
        sites = []
        selectedSiteID = nil
        isSitePickerPresented = false
        userDefaults.removeObject(forKey: Self.selectedSiteDefaultsKey)
        clearSelectedTab()
        await clearAccountScopeID()
    }

    func clearSharedHome() -> Bool {
        siteStore?.accessFile.clear()
        siteStore?.clear()
        controlSiteStore?.clear()
        let controlFile = controlSiteStore?.fileURL
        let controlRemains = controlFile.map { FileManager.default.fileExists(atPath: $0.path) } ?? false
        return !controlRemains && siteStore?.hasSavedFiles != true
    }

    /// The coordinator must not outlive the session. `authenticationInvalidated`
    /// discards in-flight work; going inactive is what actually stops the
    /// polling timer, which otherwise keeps a strong reference and keeps asking
    /// for authenticated data after the user has signed out.
    @discardableResult
    func teardownCoordinator() -> Bool {
        removedHomesMessage = nil
        expiredAccess = nil
        if !isDemo { userDefaults.set(true, forKey: Self.cleanupKey) }
        stopHomeSession()
        FullHistoryModel.clearNotices(in: userDefaults)
        SiteJobsCache(userDefaults: userDefaults).removeAll()
        JobPickStore(userDefaults: userDefaults).removeAll()
        return clearSharedHome()
    }

    func stopHomeSession() {
        gateRequestSerial += 1
        offlineAccess = nil
        siteHistory?.stop()
        solarProgress.stop()
        siteInstallGeneration += 1
        sessionVerified = false
        // End the stores first: a reply still on its way would otherwise save the Jobs again.
        jobsStores.invalidateAll()
        coordinatorAuthSubscription = nil
        coordinator?.authenticationInvalidated()
        coordinator?.scenePhaseChanged(isActive: false)
    }
}

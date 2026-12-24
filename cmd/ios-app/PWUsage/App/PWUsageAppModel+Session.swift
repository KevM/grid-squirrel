import Combine
import PWUsageCore
import SwiftUI

extension PWUsageAppModel {
    func requireAppUpdate(_ requirement: AppUpdateRequirement) {
        requiredUpdate = requirement
    }

    func retryAfterUpdateRequired() async {
        let generation = claimSiteInstall()
        do {
            let availableSites = try await api.fetchSites()
            guard !Task.isCancelled, generation == siteInstallGeneration else { return }
            requiredUpdate = nil
            await installAuthorizedSites(availableSites, generation: generation)
            if screenState == .signedIn, sessionVerified, let coordinator {
                await coordinator.refreshAll(trigger: .userGesture)
            }
        } catch PWUsageAPIError.updateRequired(let requirement) {
            requireAppUpdate(requirement)
        } catch let error as PWUsageAPIError where error == .signInRequired {
            guard generation == siteInstallGeneration else { return }
            requiredUpdate = nil
            await invalidateSession(message: "Your session expired. Sign in to continue.")
        } catch {
            // Keep the update gate active until a server response confirms compatibility.
        }
    }

    func openSitePicker() {
        guard screenState == .signedIn, !sites.isEmpty else { return }
        isSitePickerPresented = true
    }

    func signOut() async {
        if isDemo { return presentDemoSheet() }
        guard !isSigningOut else { return }
        isSigningOut = true
        passkeys?.reset()
        suppressPasskeyAfterSignOut = true
        defer { isSigningOut = false }
        // First, while the session cookie can still unregister this device's pushes.
        screenState = .signedOut
        var cleanupFailed = !teardownCoordinator()
        cleanupGeneration += 1
        await expiryTask?.value
        await cleanupTask?.value
        await liveActivities?.signOut()
        pendingBatteryHoldSiteID = nil
        batteryHoldNavigationMessage = nil
        screenState = .signedOut
        signInMessage = nil
        await EvChargeNotificationScheduler.shared.clearAllNotifications()
        do {
            try await authService.logout(beforeRemoteLogout: clearSignedInState)
        } catch let error as MobileAuthService.AuthError where error == .forecastCleanupFailed {
            cleanupFailed = true
        } catch {
            // A remote logout failure does not prevent local sign-out.
        }
        screenState = .signedOut
        userDefaults.set(cleanupFailed, forKey: Self.cleanupKey)
        solarCleanupPending = cleanupFailed
        signInMessage = cleanupFailed ? "Could not clear saved home data. Try again." : nil
        await routeToAccountSignInIfNeeded()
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

    func sessionExpired() async {
        guard !isSigningOut else { return }
        await invalidateSession(message: "Your session expired. Sign in to continue.")
    }

    func invalidateSession(message: String?, refreshStatus: Bool = true) async {
        guard !isSigningOut else { return }
        isSigningOut = true
        defer { isSigningOut = false }
        screenState = .signedOut
        var cleanupFailed = !teardownCoordinator()
        cleanupGeneration += 1
        await expiryTask?.value
        await cleanupTask?.value
        await EvChargeNotificationScheduler.shared.clearAllNotifications()
        await liveActivities?.sessionInvalidated()
        do {
            try await authService.invalidateAuthenticatedSession()
        } catch {
            cleanupFailed = true
        }
        if awaitingDeletionCheck { passkeyPreference.isPreferred = false }
        await clearSignedInState()
        screenState = .signedOut
        passkeys?.reset()
        userDefaults.set(cleanupFailed, forKey: Self.cleanupKey)
        solarCleanupPending = cleanupFailed
        signInMessage = cleanupFailed
            ? "Could not clear saved home data. Try again."
            : message
        if refreshStatus { await routeToAccountSignInIfNeeded() }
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
        jobsStores.values.forEach { $0.invalidate() }
        jobsStores.removeAll()
        coordinatorAuthSubscription = nil
        coordinator?.authenticationInvalidated()
        coordinator?.scenePhaseChanged(isActive: false)
    }
}

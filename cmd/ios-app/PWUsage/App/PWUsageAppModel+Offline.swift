import Foundation
import PWUsageCore

extension PWUsageAppModel {
    static let cleanupKey = "pwusage.pendingHomeCleanup"

    var cachedUpdate: Date? {
        guard !isDemo, !sessionVerified, let id = selectedSiteID else { return nil }
        return siteStore?.latestSavedReading(siteID: id)
    }

    /// An offline dashboard is read-only. Never queue a command for a later connection.
    func verifyCommandAccess(for siteID: String) async throws {
        let generation = siteInstallGeneration
        do {
            try await CommandAccess.verify(
                siteID: siteID,
                isCurrent: {
                    generation == self.siteInstallGeneration && self.sessionVerified
                        && !self.isSigningOut && self.commandWindowIsOpen
                },
                fetchSites: { try await Set(self.api.fetchSites().map(\.id)) },
                previouslyAuthorized: offlineAccess?.siteIDs ?? [],
                revoked: {
                    await self.removeLostHomes()
                }
            )
        } catch {
            guard generation == siteInstallGeneration, !Task.isCancelled else { throw CancellationError() }
            if error as? PWUsageAPIError == .signInRequired {
                await sessionExpired()
            } else if error is URLError {
                enterOfflineMode()
            }
            throw error
        }
    }

    /// Losing the path suspends polling immediately. A path returning is only a
    /// reason to verify access, never permission to resume account requests.
    func networkPathChanged(available: Bool) {
        let previous = networkPathAvailable
        networkPathAvailable = available
        // The monitor's initial snapshot can arrive after a successful request.
        // Only a transition from a working path can invalidate that verification.
        if previous == true, !available { pathLossGeneration = siteInstallGeneration }
        guard previous != available, !isDemo, screenState == .signedIn, !isSigningOut else { return }
        guard available else {
            if previous == true || !sessionVerified { enterOfflineMode() }
            return
        }
        // Initial launch and foreground transitions already run their own checks.
        guard previous == false, sceneIsActive, !sessionVerified, !isSigningIn else { return }
        let generation = siteInstallGeneration
        Task { [weak self] in
            guard let self, networkPathAvailable == true, sceneIsActive, screenState == .signedIn,
                  generation == siteInstallGeneration, !sessionVerified, !isSigningIn, !isSigningOut else { return }
            await bootstrap()
        }
    }

    func enterOfflineMode() {
        sessionVerified = false
        for index in sites.indices where sites[index].homeAdminNoticeKey != nil {
            sites[index].homeAdminNoticeKey = nil
        }
        siteHistory?.stop()
        solarProgress.stop()
        coordinator?.launchSiteCheckFailed()
    }

    private var commandWindowIsOpen: Bool {
        if enforceAccess() {
            Task { await bootstrap() }
            return false
        }
        return true
    }

    func restoreAccess() -> Bool {
        guard !isDemo, let siteStore else { return true }
        let scope = userDefaults.string(forKey: Self.accountScopeDefaultsKey)
        let cached = siteStore.snapshot.sites
        let now = accessNow()
        let locked = siteStore.accessFile.readLocked()
        guard !userDefaults.bool(forKey: Self.cleanupKey),
              let access = locked ?? siteStore.accessFile.read(),
              access.siteIDs == Set(cached.map(\.id)) else {
            if scope != nil || !cached.isEmpty || siteStore.hasSavedFiles
                || userDefaults.bool(forKey: Self.cleanupKey) {
                discardHome()
            }
            return false
        }
        switch OfflineGrantDecision.evaluate(access, scope: scope, now: now, locked: locked != nil) {
        case .discard:
            discardHome()
            return false
        case .lock:
            lockHome(access)
            return false
        case .allow:
            offlineAccess = access
            return true
        }
    }

    func lockHome(_ access: OfflineAccess) {
        siteStore?.accessFile.lock(access)
        guard siteStore?.accessFile.readLocked() == access else {
            discardHome()
            return
        }
        expiredAccess = access
        stopHomeSession()
        siteStore?.selectWidgetSite(nil)
        controlSiteStore?.clear()
        hideHome()
        expiryTask = Task { [liveActivities] in
            await liveActivities?.sessionInvalidated()
            await EvChargeNotificationScheduler.shared.clearAllNotifications()
        }
    }

    private func hideHome() {
        screenState = .bootstrapping
        revokedHomeGeneration = siteInstallGeneration
        coordinator = nil
        sites = []
        selectedSiteID = nil
        isSitePickerPresented = false
        resetNavigation()
    }

    func discardHome() {
        guard !isDemo else { return }
        teardownCoordinator()
        hideHome()
        userDefaults.removeObject(forKey: Self.selectedSiteDefaultsKey)
        userDefaults.removeObject(forKey: Self.accountScopeDefaultsKey)
        accountScopeID = nil
        solarCleanupPending = true
        cleanupGeneration += 1
        userDefaults.set(true, forKey: Self.cleanupKey)
    }

    func finishHomeCleanup() async {
        await expiryTask?.value
        guard !isDemo, solarCleanupPending else { return }
        while solarCleanupPending, !isSigningOut {
            let generation = cleanupGeneration
            if let existing = cleanupTask {
                await existing.value
                if generation == cleanupGeneration { break }
                continue
            }
            let task = Task {
                defer { cleanupTask = nil }
                await retrySolarCleanup(generation: generation)
            }
            cleanupTask = task
            await task.value
            if generation == cleanupGeneration { break }
        }
    }

    @discardableResult
    func enforceAccess() -> Bool {
        guard !isDemo, let access = offlineAccess ?? expiredAccess else { return false }
        let saved = expiredAccess == nil ? siteStore?.accessFile.read() : siteStore?.accessFile.readLocked()
        let scope = userDefaults.string(forKey: Self.accountScopeDefaultsKey)
        let decision = saved == access
            ? OfflineGrantDecision.evaluate(access, scope: scope, now: accessNow(), locked: expiredAccess != nil)
            : .discard
        switch decision {
        case .discard: discardHome()
        case .lock:
            guard expiredAccess == nil else { return false }
            lockHome(access)
        case .allow: return false
        }
        return true
    }

    func watchAccess() async {
        guard let access = offlineAccess else { return }
        while !Task.isCancelled, offlineAccess == access {
            if enforceAccess() {
                Task { await bootstrap() }
                return
            }
            let delay = min(60, max(0, access.expiresAt.timeIntervalSince(accessNow())))
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
        }
    }

    func restoreCachedSession() {
        guard let cachedSites = siteStore?.snapshot.sites, !cachedSites.isEmpty else { return }
        sites = cachedSites
        let savedID = userDefaults.string(forKey: Self.selectedSiteDefaultsKey)
        let chosen = cachedSites.first(where: { $0.id == savedID }) ?? cachedSites[0]
        selectedSiteID = chosen.id
        installCoordinator(siteID: chosen.id, accountScopeID: ensureAccountScopeID())
        screenState = .signedIn
    }
}

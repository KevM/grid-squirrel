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
                    self.discardHome()
                    await self.bootstrap()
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

    func enterOfflineMode() {
        sessionVerified = false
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
        guard !userDefaults.bool(forKey: Self.cleanupKey),
              let access = siteStore.accessFile.read(),
              access.canRestore(scope: scope, cachedSites: Set(cached.map(\.id)), at: accessNow()) else {
            if scope != nil || !cached.isEmpty || siteStore.hasSavedFiles
                || userDefaults.bool(forKey: Self.cleanupKey) {
                discardHome()
            }
            return false
        }
        offlineAccess = access
        return true
    }

    func discardHome() {
        guard !isDemo else { return }
        screenState = .bootstrapping
        teardownCoordinator()
        revokedHomeGeneration = siteInstallGeneration
        coordinator = nil
        sites = []
        selectedSiteID = nil
        isSitePickerPresented = false
        resetNavigation()
        userDefaults.removeObject(forKey: Self.selectedSiteDefaultsKey)
        userDefaults.removeObject(forKey: Self.accountScopeDefaultsKey)
        accountScopeID = nil
        solarCleanupPending = true
        cleanupGeneration += 1
        userDefaults.set(true, forKey: Self.cleanupKey)
    }

    func finishHomeCleanup() async {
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
        guard !isDemo, let offlineAccess else { return false }
        guard accessNow() < offlineAccess.verifiedAt || accessNow() >= offlineAccess.expiresAt
            || siteStore?.accessFile.read() != offlineAccess
            || userDefaults.string(forKey: Self.accountScopeDefaultsKey) != offlineAccess.scope else { return false }
        discardHome()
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

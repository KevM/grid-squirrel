import Combine
import Foundation
import PWUsageCore
import SwiftUI

extension PWUsageAppModel {
    /// Claims ownership of the published site state, superseding any attempt that has
    /// not finished. A retry is deliberately *not* blocked on the attempt it replaces —
    /// §3.2 requires it to run to completion while the older attempt is still parked —
    /// so the guard is on publishing, not on entry.
    func claimSiteInstall() -> Int {
        checkStartedAt = accessNow()
        siteInstallGeneration += 1
        return siteInstallGeneration
    }

    /// Publishes `availableSites`, unless `generation` has been superseded.
    ///
    /// Two attempts can be in flight at once — the root `.task` is cancelled on
    /// disappear, but an API or actor call that ignores cancellation keeps running,
    /// and the re-appearing `.task` starts a second one — so the losing attempt
    /// reaches this function too. A single check on entry is therefore not enough:
    /// a loser that is already inside when the winner starts publishing resumes
    /// *after* the winner and overwrites the selected site and the coordinator.
    /// The generation is compared again after the `await` for that reason.
    ///
    /// The pre-`await` writes are deliberately left unguarded. §3.2 requires
    /// `sites` to be populated while the state is still `.bootstrapping`, because
    /// that is what makes the screen retryable rather than a permanent spinner;
    /// a superseded attempt reaching them has already lost a race the newer
    /// attempt wins again immediately afterwards.
    func installAuthorizedSites(_ availableSites: [MobileSite], generation: Int, gateRead: GateRead? = nil) async {
        guard !Task.isCancelled, !isSigningOut, !isGated, generation == siteInstallGeneration else { return }
        let verifiedAt = checkStartedAt ?? accessNow()
        let ids = Set(availableSites.map(\.id))
        if let access = offlineAccess ?? expiredAccess, !access.siteIDs.isSubset(of: ids) {
            await removeLostHomes()
            return
        }
        if enforceAccess() {
            await bootstrap()
            return
        }
        guard await canUnlockHome(gateRead, generation: generation) else { return }
        sites = availableSites
        authService.restoreAuthenticatedSession()
        let accountScopeID = ensureAccountScopeID()
        await finishHomeCleanup()
        guard !solarCleanupPending else {
            if generation == siteInstallGeneration { screenState = .unavailable }
            return
        }
        guard generation == siteInstallGeneration else { return }
        await forecastService?.activateAccountScope(accountScopeID)
        guard generation == siteInstallGeneration else { return }
        guard !Task.isCancelled, !isSigningOut, !isGated else { return }
        guard !enforceAccess() else {
            await bootstrap()
            return
        }
        saveVerification(availableSites, scope: accountScopeID, verifiedAt: verifiedAt)
    }

    // Membership alone cannot clear a locked account's email or Tesla gate.
    private func canUnlockHome(_ gateRead: GateRead?, generation: Int) async -> Bool {
        guard expiredAccess != nil, accountsAPI != nil else { return true }
        let result = if let gateRead { gateRead } else { await readGate() }
        guard generation == siteInstallGeneration, !isGated, !isSigningOut else { return false }
        guard case .applied = result else {
            screenState = .unavailable
            return false
        }
        return true
    }

    private func saveVerification(_ availableSites: [MobileSite], scope: String, verifiedAt: Date) {
        if !isDemo, let siteStore {
            let access = OfflineAccess(scope: scope, siteIDs: Set(availableSites.map(\.id)), verifiedAt: verifiedAt)
            guard accessNow() >= verifiedAt, accessNow() < access.expiresAt else {
                if coordinator == nil { screenState = .unavailable }
                return
            }
            siteStore.accessFile.save(access)
            guard siteStore.accessFile.read() == access else {
                discardHome()
                screenState = .unavailable
                Task { await finishHomeCleanup() }
                return
            }
            expiredAccess = nil
            offlineAccess = access
        }
        publishSites(availableSites, accountScopeID: scope)
    }

    private func publishSites(_ availableSites: [MobileSite], accountScopeID: String) {
        siteStore?.storeSites(availableSites)
        sessionVerified = true
        controlSiteStore?.save(availableSites.map { BatteryHoldControlSite(id: $0.id, name: $0.name) })
        liveActivities?.sitesAuthorized(availableSites)
        guard !availableSites.isEmpty else {
            pendingSmartShiftRoute = nil
            resolveBatteryHoldNavigation()
            coordinatorAuthSubscription = nil
            coordinator?.authenticationInvalidated()
            coordinator?.scenePhaseChanged(isActive: false)
            coordinator = nil
            selectedSiteID = nil
            screenState = .noSites
            updateSiteHistory()
            return
        }

        // The saved default belongs to the user and only `selectSite` changes it.
        // A control launch moves the dashboard for this visit, and an ordinary
        // reload keeps whatever is already on screen, so neither rewrites it.
        let savedID = userDefaults.string(forKey: Self.selectedSiteDefaultsKey)
        let defaultSite = availableSites.first(where: { $0.id == savedID }) ?? availableSites[0]
        let chosen = availableSites.first(where: { $0.id == pendingBatteryHoldSiteID })
            ?? availableSites.first(where: { $0.id == pendingSmartShiftRoute?.siteID })
            ?? availableSites.first(where: { $0.id == selectedSiteID })
            ?? defaultSite
        selectedSiteID = chosen.id
        userDefaults.set(defaultSite.id, forKey: Self.selectedSiteDefaultsKey)

        if let coordinator, coordinator.selectedSiteID == chosen.id {
            coordinator.authenticationRestored()
            coordinator.scenePhaseChanged(isActive: sceneIsActive)
        } else {
            coordinatorAuthSubscription = nil
            coordinator?.authenticationInvalidated()
            coordinator?.scenePhaseChanged(isActive: false)
            installCoordinator(siteID: chosen.id, accountScopeID: accountScopeID)
            coordinator?.scenePhaseChanged(isActive: sceneIsActive)
        }
        screenState = .signedIn
        // A successful check outweighs an older path hint (for example, an on-demand VPN).
        // A loss during this check can still make its response stale.
        if networkPathAvailable == false, pathLossGeneration == siteInstallGeneration {
            enterOfflineMode()
        }
        resolveBatteryHoldNavigation()
        resolveSmartShiftNavigation()
        updateSiteHistory()
        warmSmartShift(siteID: chosen.id)
    }

    /// From the banner; `focusingLocation` opens straight into the home location step.
    func openSolarSystem(focusingLocation: Bool = false, focusingFullHistory: Bool = false) {
        selectTab(.settings)
        let launch = focusingLocation || focusingFullHistory
            ? SolarSystemLaunch(location: focusingLocation, fullHistory: focusingFullHistory) : nil
        settingsPath = [.solarSystem(launch)]
    }

    /// Solar System is the visible screen, where the banner would only repeat it.
    var isShowingSolarSystem: Bool {
        guard selectedTab == .settings, case .solarSystem? = settingsPath.last else { return false }
        return true
    }

    /// A sign-out that could not remove every account file is retried before the next account's
    /// data loads. If it fails again, the dashboard stays hidden and a later
    /// authorization tries once more.
    func retrySolarCleanup(generation: Int) async {
        guard solarCleanupPending else { return }
        do {
            try await HomeCleanup(
                clearWidgets: { self.clearSharedHome() },
                endActivities: { await self.liveActivities?.sessionInvalidated() },
                clearNotifications: { await EvChargeNotificationScheduler.shared.clearAllNotifications() },
                clearHistory: { try await self.solarSessionCleanup.signOut() }
            ).run()
            guard generation == cleanupGeneration else { return }
            solarCleanupPending = false
            signInMessage = nil
            userDefaults.removeObject(forKey: Self.cleanupKey)
        } catch {
            guard generation == cleanupGeneration else { return }
            signInMessage = "Could not clear saved home data. Try again."
        }
    }

    func installCoordinator(siteID: String, accountScopeID: String) {
        let nextCoordinator = coordinatorFactory(siteID, accountScopeID)
        if let site = sites.first(where: { $0.id == siteID }) {
            nextCoordinator.billingDay = site.billingDay
        }
        nextCoordinator.restoreLaunchCache(siteStore, sessionVerified: sessionVerified)
        nextCoordinator.batteryHoldActivityObserver = liveActivities
        if !isDemo {
            nextCoordinator.verifyCommandAccess = { [weak self] siteID in
                guard let self else { throw CancellationError() }
                try await verifyCommandAccess(for: siteID)
            }
        }
        nextCoordinator.onTeslaReconnectRequired = { [weak self, weak nextCoordinator] in
            guard let self, accountsAPI != nil, authStatus?.accountsSignIn != false else { return }
            Task { @MainActor in
                guard let nextCoordinator, self.coordinator === nextCoordinator else { return }
                await self.refreshGate()
                // A ready account can have a different Home left after losing this one.
                guard self.coordinator === nextCoordinator, self.canBrowseSavedHome,
                      self.sessionVerified, nextCoordinator.requiresTeslaReconnect else { return }
                _ = await self.verifyRefreshAccess()
            }
        }
        coordinator = nextCoordinator
        coordinatorAuthSubscription = nextCoordinator.$requiresSignIn
            .removeDuplicates()
            .sink { [weak self] required in
                guard required else { return }
                self?.homeRequestRejected()
            }
    }

    static let selectedSiteDefaultsKey = "pwusage.selectedSiteID"
    nonisolated static let accountScopeDefaultsKey = "pwusage.localAccountScopeID"
    static let selectedTabDefaultsKey = "pwusage.selectedTab"

    /// The next session starts on Home, not on whatever tab this one ended on.
    func clearSelectedTab() {
        selectedTab = .home
        settingsPath = []
        userDefaults.removeObject(forKey: Self.selectedTabDefaultsKey)
    }

    struct DefaultCoordinatorDependencies {
        let api: any PWUsageApplicationAPI
        let now: () -> Date
        let cadenceNow: () -> ContinuousClock.Instant
        let forecastService: (any SolarForecastServing)?
        let solarHistory: SolarHistoryStore
        let solarSetup: ServerSolarLayoutRecords
        let historySync: SolarHistorySync?
    }

    static func makeDefaultCoordinatorFactory(
        _ deps: DefaultCoordinatorDependencies
    ) -> CoordinatorFactory {
        { siteID, accountScopeID in
            DashboardCoordinator(
                siteID: siteID,
                api: deps.api,
                planningAPI: deps.api,
                accountScopeID: accountScopeID,
                now: deps.now,
                cadenceNow: deps.cadenceNow,
                forecastService: deps.forecastService,
                history: deps.solarHistory,
                records: deps.solarSetup,
                solarSetup: deps.solarSetup,
                historySync: deps.historySync
            )
        }
    }

    func ensureAccountScopeID() -> String {
        if let existing = userDefaults.string(forKey: Self.accountScopeDefaultsKey), !existing.isEmpty {
            accountScopeID = existing
            return existing
        }
        let created = UUID().uuidString.lowercased()
        userDefaults.set(created, forKey: Self.accountScopeDefaultsKey)
        accountScopeID = created
        return created
    }

    func clearAccountScopeID() async {
        accountScopeID = nil
        userDefaults.removeObject(forKey: Self.accountScopeDefaultsKey)
        await forecastService?.activateAccountScope(nil)
    }
}

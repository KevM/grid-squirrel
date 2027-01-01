import Combine
import Foundation
import PWUsageCore

extension PWUsageAppModel {
    /// Reuse only the dashboard for this account and home. A retained dashboard still
    /// needs the latest cycle when a web edit arrives through a full sites reload.
    func activateDashboard(for home: MobileSite, accountScopeID: String) {
        if let coordinator, coordinator.selectedSiteID == home.id, coordinator.accountScopeID == accountScopeID {
            coordinator.billingDay = home.billingDay
            coordinator.authenticationRestored()
        } else {
            detachDashboard()
            installCoordinator(for: home, accountScopeID: accountScopeID)
        }
        coordinator?.scenePhaseChanged(isActive: sceneIsActive)
    }

    /// Unsubscribe before invalidating: invalidation itself publishes a sign-in requirement.
    func stopDashboard() {
        coordinatorAuthSubscription = nil
        coordinator?.authenticationInvalidated()
        coordinator?.scenePhaseChanged(isActive: false)
    }

    func detachDashboard(alreadyInvalidated: Bool = false) {
        if alreadyInvalidated {
            coordinatorAuthSubscription = nil
            coordinator?.scenePhaseChanged(isActive: false)
        } else {
            stopDashboard()
        }
        coordinator = nil
    }

    func installCoordinator(for home: MobileSite, accountScopeID: String) {
        let nextCoordinator = coordinatorFactory(home.id, accountScopeID)
        nextCoordinator.billingDay = home.billingDay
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
            .sink { [weak self, weak nextCoordinator] required in
                guard required, let self, let nextCoordinator, coordinator === nextCoordinator else { return }
                homeRequestRejected()
            }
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
}

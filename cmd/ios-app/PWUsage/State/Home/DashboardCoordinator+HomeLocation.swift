import Foundation
import PWUsageCore

enum SolarLocationShareResult: Equatable {
    case shared
    case denied
    case restricted
    case unavailable
    case failed
    /// The originating screen is no longer current. A submitted save may have completed.
    case cancelled

    /// Only a permission the user can change in Settings gets the Open Settings button.
    var offersOpenSettings: Bool { self == .denied || self == .restricted }
}

extension DashboardCoordinator {
    func isCurrentSession(siteID: String, generation: Int) -> Bool {
        generation == siteGeneration && siteID == selectedSiteID && canRequestAccountData
    }

    /// Called only after the user confirmed they are at `confirmedSiteID`. Takes one fix and
    /// saves it to the server.
    func shareHomeLocation(
        confirmedSiteID: String,
        provider: any HomeLocationProviding
    ) async -> SolarLocationShareResult {
        guard !Task.isCancelled, canRequestAccountData, let accountScopeID,
              confirmedSiteID == selectedSiteID else { return .cancelled }
        let generation = siteGeneration
        let location: SolarHomeLocation
        do {
            location = try await provider.currentRoundedLocation()
        } catch let error as HomeLocationError {
            switch error {
            case .denied: return .denied
            case .restricted: return .restricted
            case .unavailable: return .unavailable
            }
        } catch {
            return .cancelled
        }
        guard generation == siteGeneration, accountScopeID == self.accountScopeID else { return .cancelled }
        return await saveHomeLocation(location, confirmedSiteID: confirmedSiteID)
    }

    /// Saves a location the user chose for `confirmedSiteID` (a fix, a searched place or a map
    /// pin) to the server, rounded before it is sent. The server clears a result fitted for the
    /// old location and looks again.
    func saveHomeLocation(_ location: SolarHomeLocation, confirmedSiteID: String) async -> SolarLocationShareResult {
        guard !Task.isCancelled, canRequestAccountData, let accountScopeID,
              confirmedSiteID == selectedSiteID else { return .cancelled }
        let generation = siteGeneration
        let scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: confirmedSiteID)
        do {
            guard let solarSetup else { return .failed }
            try await solarSetup.setLocation(location, scope: scope)
        } catch {
            // A lost reply does not tell us whether the server stored the move.
            // Keep the write unconfirmed and require a fresh plan without replaying it.
            if Self.locationMayHaveChanged(error) {
                await invalidateUnverifiedLocation(scope)
            }
            guard !(error is CancellationError), !Task.isCancelled,
                  isCurrentSession(siteID: confirmedSiteID, generation: generation) else { return .cancelled }
            return .failed
        }
        guard isCurrentSession(siteID: confirmedSiteID, generation: generation) else {
            if selectedSiteID == confirmedSiteID, canRequestAccountData, retainsLocationAccess(scope) {
                // The user returned to this home. Refresh for the new session only.
                solar.invalidateLayout()
                await evCalendar.syncSavedLocation(siteID: confirmedSiteID, generation: siteGeneration)
            } else {
                await invalidateUnverifiedLocation(scope)
            }
            return .cancelled
        }
        solar.invalidateLayout()
        async let planning: Void = loadSolarPlanningDetail(manual: false)
        await evCalendar.syncSavedLocation(siteID: confirmedSiteID, generation: generation)
        await planning
        guard isCurrentSession(siteID: confirmedSiteID, generation: generation) else { return .cancelled }
        // A new location replaces any country inferred from the old one.
        if let stored = await tariffRepository.saved(for: scope)?.timeline.rateCountry {
            Task { [weak self] in
                guard let self, isCurrentSession(siteID: confirmedSiteID, generation: generation) else { return }
                await syncSiteRateCountry(stored: stored)
            }
        }
        return .shared
    }

    private static func locationMayHaveChanged(_ error: any Error) -> Bool {
        switch error {
        case PWUsageAPIError.requestRejected, PWUsageAPIError.signInRequired, PWUsageAPIError.updateRequired,
             ServerSolarLayoutRecordsError.unavailable, URLError.notConnectedToInternet,
             URLError.cannotFindHost, URLError.cannotConnectToHost:
            false
        default:
            true
        }
    }

    private func retainsLocationAccess(_ scope: SolarForecastSiteScope) -> Bool {
        !requiresSignIn && accountScopeID == scope.accountScopeID
            && siteStore?.snapshot.sites.contains(where: { $0.id == scope.siteID }) != false
    }

    private func invalidateUnverifiedLocation(_ scope: SolarForecastSiteScope) async {
        guard retainsLocationAccess(scope) else { return }
        if selectedSiteID == scope.siteID { solar.invalidateLayout() }
        await evCalendar.invalidateUnverifiedLocation(scope)
    }

    /// Revalidate setup on entry even if the forecast cannot run for this site.
    func solarSettingsAppeared() async {
        guard canRequestAccountData, !Task.isCancelled else { return }
        solar.appeared(.settings)
        guard let scope = solarScope else { return }
        _ = try? await solarSetup?.refresh(scope: scope)
    }
}

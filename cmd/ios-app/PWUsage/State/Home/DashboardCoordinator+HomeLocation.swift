import Foundation
import OSLog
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
                  isCurrentEvSession(siteID: confirmedSiteID, generation: generation) else { return .cancelled }
            return .failed
        }
        guard isCurrentEvSession(siteID: confirmedSiteID, generation: generation) else {
            if selectedSiteID == confirmedSiteID, canRequestAccountData, retainsLocationAccess(scope) {
                // The user returned to this home. Refresh for the new session only.
                invalidateSolarLayout()
                await syncSavedLocation(siteID: confirmedSiteID, generation: siteGeneration)
            } else {
                await invalidateUnverifiedLocation(scope)
            }
            return .cancelled
        }
        invalidateSolarLayout()
        mapStopsModel.reset()
        async let planning: Void = loadSolarPlanningDetail(manual: false)
        await syncSavedLocation(siteID: confirmedSiteID, generation: generation)
        await planning
        guard isCurrentEvSession(siteID: confirmedSiteID, generation: generation) else { return .cancelled }
        // A new location replaces any country inferred from the old one.
        if let stored = await savedTimeline(for: scope)?.timeline.rateCountry {
            Task { [weak self] in await self?.syncSiteRateCountry(stored: stored) }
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
        if selectedSiteID == scope.siteID {
            invalidateSolarLayout()
            invalidateLocationPlan()
            evForecastState = .failed(saved: nil)
            evForecastRefreshFailed = true
        } else {
            markLocationPending(for: scope)
        }
        await evChargeNotificationScheduler?.clearPendingNotifications(for: scope.siteID)
    }

    // A committed location needs a complete sync even when its sheet disappears.
    // Subsequent edits wait, then request a fresh forecast using their own settings.
    private func syncSavedLocation(siteID: String, generation: Int) async {
        // Record the committed move before another sync or a home switch can intervene.
        invalidateLocationPlan()
        let cleanup = evChargeNotificationScheduler?.beginClearingPendingNotifications(for: siteID)
        // Only the latest save owns the waiting state and can release queued readers.
        let previous = locationCalendarSync
        previous?.cancel()
        let sync = Task {
            defer { if !Task.isCancelled, generation == siteGeneration { locationCalendarSync = nil } }
            await previous?.value
            await cleanup?.value
            guard !Task.isCancelled, isCurrentEvSession(siteID: siteID, generation: generation) else { return }
            _ = await syncLinkedCalendars(afterLocationSave: true)
            if !Task.isCancelled, isCurrentEvSession(siteID: siteID, generation: generation),
               case .waiting = evForecastState {
                // A cancelled transport can return without publishing a result.
                evForecastState = .failed(saved: nil)
                evForecastRefreshFailed = true
            }
        }
        locationCalendarSync = sync
        await sync.value
    }

    private func invalidateLocationPlan() {
        // A pre-move response must not validate the new home while reminder cleanup waits.
        evCalendarTask?.cancel()
        evCalendarTask = nil
        evCalendarRequestToken += 1
        // A location change invalidates the live forecast as well as its trips.
        // Keep the last complete offline snapshot untouched until a new forecast arrives.
        requireFreshEvDistances()
        restoreEvPlan(loadSaved: false)
        evCalendarLastLoadedAt = nil
    }

    /// Another device can move this home. Persist the same validation requirement
    /// whether we saved the location here or received stale household estimates.
    func requireFreshEvDistances() {
        awaitingLocationForecast = true
        if let scope = solarScope { markLocationPending(for: scope) }
    }

    private func markLocationPending(for scope: SolarForecastSiteScope) {
        do {
            try evPlanStore.markLocationPending(for: scope)
        } catch {
            Logger(subsystem: "fm.rodeo.pwusage", category: "ev-plan")
                .error("Could not persist the pending location check")
        }
    }

    /// Only a current forecast request can finish a move. A mutation response may
    /// predate it, and a failed calendar sync can return the previous cached plan.
    func validateRequestedForecast(_ forecast: EvCalendarForecast, siteID: String) throws {
        guard forecast.siteId == siteID else { throw PWUsageAPIError.invalidResponse }
        guard awaitingLocationForecast else { return }
        // A viewer's feed error can coexist with a valid partial plan. Only the
        // server can check distances belonging to other members of this home.
        let parsed = forecast.subscriptions.contains { $0.lastParsedAt != nil }
        let usable: Bool = switch forecast.syncStatus {
        case nil, "ok", "not_modified", "no_cars": true
        case "sync_failed", "no_home_location": false
        // A failed personal feed cannot vouch for other members’ trips. The
        // server can still explicitly confirm their routes are current.
        case "fetch_failed", "http_error", "network", "timeout", "not_calendar", "too_large",
             "too_many_redirects", "invalid_url", "not_https", "credentials_in_url", "blocked_address":
            forecast.hasStaleTripEstimates == false
        default: parsed && forecast.hasStaleTripEstimates == false
        }
        if forecast.hasCalendars, forecast.hasStaleTripEstimates == true || !usable {
            throw URLError(.cannotLoadFromNetwork)
        }
        evLocationRevision += 1
        awaitingLocationForecast = false
    }

    /// The server can commit a change before or after the move's forecast read.
    /// Once the location changes, only a new read can account for both writes.
    func applyMutationForecast(
        _ forecast: EvCalendarForecast, generation: Int, revision: Int,
        trips: [EvTripForecast]? = nil, preserveMapStops: Bool = false
    ) async {
        guard isCurrentEvSession(siteID: forecast.siteId, generation: generation) else { return }
        guard await waitForLocationSync(), generation == siteGeneration else { return }
        if revision == evLocationRevision, !awaitingLocationForecast {
            if trips != nil || forecast.hasStaleTripEstimates == true {
                // An earlier read cannot supersede the edited trips or verify the new location.
                evCalendarRequestToken += 1
                evCalendarTask?.cancel()
                evCalendarTask = nil
            }
            if let trips, forecast.hasCalendars, forecast.hasStaleTripEstimates != true {
                if !preserveMapStops { mapStopsModel.reset() }
                installEditedTrips(trips, for: forecast)
            }
            await applyEvCalendarForecast(forecast, generation: generation)
        } else {
            await refreshAfterCalendarEdit()
        }
    }

    func installEditedTrips(_ trips: [EvTripForecast], for forecast: EvCalendarForecast) {
        evTripsRequest.reset()
        evTripsRequest.requestedFor = forecast.generatedAt
        evTrips = trips.map(EvSavedTrip.init)
        evTripsLoadedFor = forecast.generatedAt
    }

    func waitForLocationSync() async -> Bool {
        let generation = siteGeneration
        while let pending = locationCalendarSync {
            await pending.value
            guard generation == siteGeneration, !Task.isCancelled else { return false }
        }
        return true
    }

    /// Revalidate setup on entry even if the forecast cannot run for this site.
    func solarSettingsAppeared() async {
        guard canRequestAccountData, !Task.isCancelled else { return }
        solarSurfaceAppeared(.settings)
        guard let scope = solarScope else { return }
        _ = try? await solarSetup?.refresh(scope: scope)
    }
}

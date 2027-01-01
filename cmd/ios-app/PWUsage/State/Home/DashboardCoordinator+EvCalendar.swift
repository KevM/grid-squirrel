import Foundation
import PWUsageCore

extension DashboardCoordinator {
    var evCalendarAPI: (any EvCalendarAPI)? { api as? any EvCalendarAPI }

    var evForecastState: EvForecastState { evForecast.state }
    var evCalendarForecast: EvCalendarForecast? { evForecastState.forecast }
    var loadedEvForecast: EvCalendarForecast? { evForecast.live }
    var evForecastRefreshFailed: Bool { evForecast.refreshFailed }
    var evCalendarError: String? { evForecast.errorMessage }
    var evTripCache: EvTripCache { evForecast.tripCache }
    var evPlanStore: EvPlanStore {
        get { evForecast.store }
        set { evForecast.store = newValue }
    }

    /// Sets the state for the selected home: its saved plan if there is one, otherwise waiting.
    /// A home without a calendar API (an isolated preview) is `.unsupported` and never touches the disk.
    func restoreEvPlan(loadSaved: Bool = true) {
        guard evCalendarAPI != nil else {
            evForecast.reset(supported: false)
            return
        }
        let scope = loadSaved ? solarScope : nil
        if let scope { awaitingLocationForecast = evPlanStore.needsLocationForecast(for: scope) }
        let snapshot = awaitingLocationForecast ? nil : scope.flatMap { evPlanStore.snapshot(for: $0) }
        if snapshot?.forecast.hasStaleTripEstimates == true { requireFreshEvDistances() }
        if let scope, awaitingLocationForecast {
            evForecast.reminders.clearPending(for: scope.siteID)
        }
        let saved = !awaitingLocationForecast && snapshot?.forecast.siteId == selectedSiteID ? snapshot : nil
        evForecast.reset(supported: true, saved: saved)
    }

    var evTrips: [EvSavedTrip] { evTripCache.trips }
    var evTripsAreKnown: Bool { evTripCache.knowsTrips(for: loadedEvForecast) }

    /// Whether an answer that began under `generation` for `siteID` may still be shown or saved.
    private func canApplyEvAnswer(siteID: String, generation: Int) -> Bool {
        generation == siteGeneration && siteID == selectedSiteID && canRequestAccountData && !Task.isCancelled
    }

    /// Reject screens from a previous home or sign-in, even after returning to the same home.
    func isCurrentEvSession(siteID: String, generation: Int) -> Bool {
        generation == siteGeneration && siteID == selectedSiteID && canRequestAccountData
    }

    func refreshEvTripsIfNeeded(force: Bool, afterLocationSave: Bool = false) async {
        if !afterLocationSave, !(await waitForLocationSync()) { return }
        guard let evCalendarAPI else { return }
        let siteID = selectedSiteID
        let generation = siteGeneration
        await evTripCache.refresh(
            force: force, api: evCalendarAPI,
            currentForecast: { [self] in
                guard isCurrentEvSession(siteID: siteID, generation: generation),
                      loadedEvForecast?.siteId == siteID else { return nil }
                return loadedEvForecast
            },
            save: { [self] in evForecast.save($0, scope: solarScope) })
    }

    /// Wait for all job writes so the plan reflects the new charge level. Ignore switches to another home.
    func refreshEvCalendarForecast(afterJobEditsIn store: LoadProfileStore, siteID: String) async {
        await store.waitUntilIdle()
        guard siteID == selectedSiteID else { return }
        await refreshEvCalendarForecast(forceSync: false, bypassCooldown: true)
    }

    /// Refresh once per expired plan. If the replacement has expired too, show the stale estimate.
    func refetchExpiredEvForecast() async {
        guard canRequestAccountData, evCalendarAPI != nil else { return }
        let generation = siteGeneration
        await evForecast.refreshExpired(
            isCurrent: { generation == siteGeneration && canRequestAccountData },
            refresh: { await refreshEvCalendarForecast(bypassCooldown: true) })
    }

    /// Settle saved readings until authenticationRestored verifies the home again.
    func launchSiteCheckFailed() {
        guard !requiresSignIn else { return }
        if sessionVerified {
            // Foreground revalidation can fail while a previously authorized dashboard is polling.
            // Invalidate outstanding responses without clearing the permitted offline snapshot.
            sessionVerified = false
            isForeground = false
            batteryHold.suspend()
            stopTimer()
            siteGeneration += 1
            _ = beginForecastOperation()
            cancelInFlightRequests()
            cancelLayoutRevalidation()
            historySync?.cancel()
        }
        launchSiteCheckHasFailed = true
        settleOfflineReadings(at: now())
        refreshSettled = true
        // No bill and none coming: the screen says so rather than staying gray.
        if bill.response == nil { bill.isUnavailable = true }
        if solarForecastConnection == .checking { solarForecastConnection = .notConnected }
        evForecast.failWaitingPlan()
    }

    /// A home switched to while the launch check is still failing is failed too, not left waiting.
    func reapplyLaunchSiteCheckFailure() {
        if launchSiteCheckHasFailed { launchSiteCheckFailed() }
    }

    /// The site check passed. After a failed launch check the page's lookups run again, solar and car forecast
    /// together; otherwise only a car forecast that was held back for the check is fetched.
    func resumeAfterSiteCheck() {
        guard launchSiteCheckHasFailed else { return fetchEvForecastHeldBackBySession() }
        launchSiteCheckHasFailed = false
        reconcileInterruptedCommand()
        evForecast.awaitsSession = false
        if bill.response == nil { bill.isUnavailable = false }
        if solarForecastConnection == .notConnected { solarForecastConnection = .checking }
        Task { await loadTimingDetailAppeared(surface: nil) }
    }

    /// Runs the forecast fetch that had to wait for the site check, or retries one that failed because of it.
    func fetchEvForecastHeldBackBySession() {
        var failed = false
        if case .failed = evForecastState { failed = true }
        guard evForecast.awaitsSession || failed, evCalendarAPI != nil else { return }
        evForecast.awaitsSession = false
        Task { await refreshEvCalendarForecast(bypassCooldown: true) }
    }

    /// Subscription writes already attempted a sync. Don't retry a slow feed while the editor waits.
    func refreshAfterCalendarEdit(syncIfStale: Bool = true) async {
        _ = await reloadCalendarTrips(mode: syncIfStale ? .forecast : .saved, afterEdit: true, afterLocationSave: false)
    }

    /// Settings and Home Location need trips even when Smart Shift isn't on screen.
    func syncLinkedCalendars(afterLocationSave: Bool = false, afterEdit: Bool = false) async -> Bool {
        await reloadCalendarTrips(mode: .sync, afterEdit: afterEdit, afterLocationSave: afterLocationSave)
    }

    private func reloadCalendarTrips(
        mode: EvForecastModel.Read, afterEdit: Bool, afterLocationSave: Bool
    ) async -> Bool {
        evCalendarReloads.begin()
        defer { evCalendarReloads.end() }
        let siteID = selectedSiteID
        let generation = siteGeneration
        if !afterLocationSave, !(await waitForLocationSync()) { return false }
        if afterEdit { evTripCache.reset() }
        guard await requestCalendarForecast(mode: mode, bypassCooldown: true),
              canApplyEvAnswer(siteID: siteID, generation: generation) else { return false }
        // A dismissed sheet still owes the verified home its status update.
        defer {
            if afterLocationSave, isCurrentEvSession(siteID: siteID, generation: generation) {
                evLocationSyncRevision += 1
            }
        }
        guard !evForecastRefreshFailed, let forecast = loadedEvForecast else { return false }
        guard forecast.hasCalendars else { return true }
        let request = evForecast.revision
        await refreshEvTripsIfNeeded(force: false, afterLocationSave: afterLocationSave)
        guard canApplyEvAnswer(siteID: siteID, generation: generation),
              request == evForecast.revision, forecast.generatedAt == loadedEvForecast?.generatedAt else {
            return false
        }
        if afterEdit || afterLocationSave, !evTripsAreKnown { evForecast.markIncomplete() }
        return evTripsAreKnown
    }

    /// Whether the request was answered: the forecast applied or the failure recorded. False when it was held
    /// back, cancelled or dropped for a changed home, so a caller can try again.
    @discardableResult
    func refreshEvCalendarForecast(forceSync: Bool = false, bypassCooldown: Bool = false) async -> Bool {
        guard await waitForLocationSync() else { return false }
        return await requestCalendarForecast(mode: forceSync ? .sync : .forecast, bypassCooldown: bypassCooldown)
    }

    /// After an uncertain write, keep the last complete plan until both reads succeed.
    func refreshAfterTripEdit() async {
        guard await waitForLocationSync() else { return }
        evTripCache.cancelRequest()
        _ = await requestCalendarForecast(mode: .withTrips, bypassCooldown: true)
    }

    private func requestCalendarForecast(mode: EvForecastModel.Read, bypassCooldown: Bool) async -> Bool {
        guard let evCalendarAPI else { return false }
        let siteID = selectedSiteID
        let generation = siteGeneration
        let session = EvForecastModel.Session(
            siteID: siteID, api: evCalendarAPI,
            isCurrent: { [self] in isCurrentEvSession(siteID: siteID, generation: generation) },
            validate: { [self] in try validateRequestedForecast($0, siteID: siteID) },
            apply: { [self] in await applyEvCalendarForecast($0, generation: generation) })
        return await evForecast.refresh(
            mode, bypassCooldown: bypassCooldown, session: session, onCooldown: syncEvNotificationsIfNeeded)
    }

    /// `generation` is the `siteGeneration` the caller's request began under, when it knows it. Without it the
    /// answer is still dropped after sign-out or for another home, but not across sign-out and sign-in again.
    func applyEvCalendarForecast(_ forecast: EvCalendarForecast, generation: Int? = nil) async {
        guard !awaitingLocationForecast, canRequestAccountData, forecast.siteId == selectedSiteID,
              generation.map({ $0 == siteGeneration }) ?? true else { return }
        if forecast.hasStaleTripEstimates == true {
            requireFreshEvDistances()
            evForecast.rejectStaleDistances()
            await evForecast.reminders.clearPending(for: forecast.siteId)?.value
            return
        }
        evForecast.accept(forecast, scope: solarScope)
        await syncEvNotificationsIfNeeded()
    }
}

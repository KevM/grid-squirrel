import Foundation
import OSLog
import PWUsageCore

extension EvCalendarSession {
    /// Sets the state for the selected home: its saved plan if there is one, otherwise waiting.
    /// A home without a calendar API (an isolated preview) is `.unsupported` and never touches the disk.
    func restorePlan(loadSaved: Bool = true) {
        guard api != nil else {
            forecast.reset(supported: false)
            return
        }
        let scope = loadSaved ? self.scope : nil
        if let scope { awaitingLocationForecast = store.needsLocationForecast(for: scope) }
        let snapshot = awaitingLocationForecast ? nil : scope.flatMap { store.snapshot(for: $0) }
        if snapshot?.forecast.hasStaleTripEstimates == true { requireFreshDistances() }
        if let scope, awaitingLocationForecast {
            reminders.clearPending(for: scope.siteID)
        }
        let saved = !awaitingLocationForecast && snapshot?.forecast.siteId == selectedSiteID ? snapshot : nil
        forecast.reset(supported: true, saved: saved)
    }

    /// Whether an answer that began under `generation` for `siteID` may still be shown or saved.
    private func canApplyEvAnswer(siteID: String, generation: Int) -> Bool {
        isCurrent(siteID: siteID, generation: generation) && !Task.isCancelled
    }

    /// Reject screens from a previous home or sign-in, even after returning to the same home.
    func isCurrent(siteID: String, generation: Int) -> Bool {
        generation == siteGeneration && siteID == selectedSiteID && canRequestAccountData
    }

    func refreshTripsIfNeeded(force: Bool, afterLocationSave: Bool = false) async {
        if !afterLocationSave, !(await waitForLocationSync()) { return }
        guard let api else { return }
        let siteID = selectedSiteID
        let generation = siteGeneration
        await tripCache.refresh(
            force: force, api: api,
            currentForecast: { [self] in
                guard isCurrent(siteID: siteID, generation: generation),
                      forecast.live?.siteId == siteID else { return nil }
                return forecast.live
            },
            save: { [self] in savePlan($0) })
    }

    private func savePlan(_ forecast: EvCalendarForecast) {
        guard let scope, forecast.siteId == scope.siteID else { return }
        let snapshot = EvPlanSnapshot(forecast: forecast, trips: tripCache.trips, savedAt: now())
        do {
            try store.save(snapshot, for: scope)
        } catch {
            let kind = String(describing: type(of: error))
            Logger(subsystem: "fm.rodeo.pwusage", category: "ev-plan")
                .error("Could not save the charging plan: \(kind, privacy: .public)")
        }
    }

    /// Wait for all job writes so the plan reflects the new charge level. Ignore switches to another home.
    func refreshForecast(afterJobEditsIn store: LoadProfileStore, siteID: String) async {
        let generation = siteGeneration
        await store.waitUntilIdle()
        guard isCurrent(siteID: siteID, generation: generation) else { return }
        await refreshForecast(forceSync: false, bypassCooldown: true)
    }

    /// Refresh once per expired plan. If the replacement has expired too, show the stale estimate.
    func refreshExpiredForecast() async {
        guard canRequestAccountData, api != nil else { return }
        let generation = siteGeneration
        await forecast.refreshExpired(
            isCurrent: { generation == siteGeneration && canRequestAccountData },
            refresh: { await refreshForecast(bypassCooldown: true) })
    }

    /// Runs the forecast fetch that had to wait for the site check, or retries one that failed because of it.
    func resumeDeferredForecast() {
        var failed = false
        if case .failed = forecast.state { failed = true }
        guard forecast.awaitsSession || failed, api != nil else { return }
        forecast.awaitsSession = false
        let generation = siteGeneration
        Task {
            guard generation == siteGeneration else { return }
            await refreshForecast(bypassCooldown: true)
        }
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
        let activeReloads = reloads
        activeReloads.begin()
        defer { activeReloads.end() }
        let siteID = selectedSiteID
        let generation = siteGeneration
        if !afterLocationSave, !(await waitForLocationSync()) { return false }
        if afterEdit { tripCache.reset() }
        guard await requestCalendarForecast(mode: mode, bypassCooldown: true),
              canApplyEvAnswer(siteID: siteID, generation: generation) else { return false }
        // A dismissed sheet still owes the verified home its status update.
        defer {
            if afterLocationSave, isCurrent(siteID: siteID, generation: generation) {
                locationSyncRevision += 1
            }
        }
        guard !forecast.refreshFailed, let live = forecast.live else { return false }
        guard live.hasCalendars else { return true }
        let request = forecast.revision
        await refreshTripsIfNeeded(force: false, afterLocationSave: afterLocationSave)
        guard canApplyEvAnswer(siteID: siteID, generation: generation),
              request == forecast.revision, live.generatedAt == forecast.live?.generatedAt else {
            return false
        }
        if afterEdit || afterLocationSave, !tripsAreKnown { forecast.markIncomplete() }
        return tripsAreKnown
    }

    /// Whether the request was answered: the forecast applied or the failure recorded. False when it was held
    /// back, cancelled or dropped for a changed home, so a caller can try again.
    @discardableResult
    func refreshForecast(forceSync: Bool = false, bypassCooldown: Bool = false) async -> Bool {
        guard await waitForLocationSync() else { return false }
        return await requestCalendarForecast(mode: forceSync ? .sync : .forecast, bypassCooldown: bypassCooldown)
    }

    /// After an uncertain write, keep the last complete plan until both reads succeed.
    func refreshAfterTripEdit() async {
        guard await waitForLocationSync() else { return }
        tripCache.cancelRequest()
        _ = await requestCalendarForecast(mode: .withTrips, bypassCooldown: true)
    }

    private func requestCalendarForecast(mode: EvForecastModel.Read, bypassCooldown: Bool) async -> Bool {
        guard let api else { return false }
        let siteID = selectedSiteID
        let generation = siteGeneration
        let session = EvForecastModel.Session(
            siteID: siteID, api: api,
            isCurrent: { [self] in isCurrent(siteID: siteID, generation: generation) },
            validate: { [self] in try validateRequestedForecast($0, siteID: siteID) },
            apply: { [self] in await applyForecast($0, generation: generation) })
        return await forecast.refresh(
            mode, bypassCooldown: bypassCooldown, session: session, onCooldown: syncReminders)
    }

    /// `generation` is the `siteGeneration` the caller's request began under, when it knows it. Without it the
    /// answer is still dropped after sign-out or for another home, but not across sign-out and sign-in again.
    func applyForecast(_ forecast: EvCalendarForecast, generation: Int? = nil) async {
        guard !awaitingLocationForecast, canRequestAccountData, forecast.siteId == selectedSiteID,
              generation.map({ $0 == siteGeneration }) ?? true else { return }
        if forecast.hasStaleTripEstimates == true {
            requireFreshDistances()
            self.forecast.rejectStaleDistances()
            await reminders.clearPending(for: forecast.siteId)?.value
            return
        }
        self.forecast.accept(forecast)
        savePlan(forecast)
        await syncReminders()
    }
}

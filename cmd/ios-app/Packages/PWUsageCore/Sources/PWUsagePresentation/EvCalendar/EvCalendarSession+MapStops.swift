import PWUsageCore

extension EvCalendarSession {
    struct TripLoadKey: Equatable {
        let jobID: String
        let forecast: String
        let generation: Int
    }

    func tripLoadKey(selected: Bool, profile: LoadProfile?) -> TripLoadKey? {
        guard selected, let profile, profile.kind == .car,
              let live = forecast.live, live.hasCalendars else { return nil }
        return TripLoadKey(jobID: profile.id, forecast: live.generatedAt, generation: siteGeneration)
    }

    /// Stop requests depend on the planned trip keys. A new job or home can replace
    /// the caller while the shared trip fetch finishes.
    func refreshTripsAndMapStopsIfNeeded(force: Bool = false) async {
        let generation = siteGeneration
        await refreshTripsIfNeeded(force: force)
        guard !Task.isCancelled, generation == siteGeneration else { return }
        await refreshMapStopsIfNeeded(force: force)
    }

    func refreshMapStopsIfNeeded(force: Bool) async {
        guard let api else { return }
        let siteID = selectedSiteID
        let generation = siteGeneration
        await tripCache.mapStops.refresh(
            force: force, siteID: siteID, api: api,
            isCurrent: { [self] in isCurrent(siteID: siteID, generation: generation) },
            plannedKeys: { [self] in
                guard forecast.live?.hasCalendars == true, tripsAreKnown else { return nil }
                return EvMapStops.plannedKeys(of: trips)
            })
    }
}

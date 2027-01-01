extension EvCalendarModel {
    /// For the full-screen map, which loads its own list: asks for the page's trips again if they failed, because
    /// the stops wait for them, and then for the stops. Both go through their usual gates.
    func refreshTripsAndMapStopsIfNeeded() async {
        let generation = siteGeneration
        await refreshTripsIfNeeded(force: false)
        guard generation == siteGeneration else { return }
        await refreshMapStopsIfNeeded(force: false)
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

extension DashboardCoordinator {
    var evMapStops: EvMapStops? { evTripCache.mapStops.stops }

    /// For the full-screen map, which loads its own list: asks for the page's trips again if they failed, because
    /// the stops wait for them, and then for the stops. Both go through their usual gates.
    func refreshEvTripsAndMapStopsIfNeeded() async {
        await refreshEvTripsIfNeeded(force: false)
        await refreshEvMapStopsIfNeeded(force: false)
    }

    func refreshEvMapStopsIfNeeded(force: Bool) async {
        guard let evCalendarAPI else { return }
        let siteID = selectedSiteID
        let generation = siteGeneration
        await evTripCache.mapStops.refresh(
            force: force, siteID: siteID, api: evCalendarAPI,
            isCurrent: { [self] in isCurrentEvSession(siteID: siteID, generation: generation) },
            plannedKeys: { [self] in
                guard loadedEvForecast?.hasCalendars == true, evTripsAreKnown else { return nil }
                return EvMapStops.plannedKeys(of: evTrips)
            })
    }
}

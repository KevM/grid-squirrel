import PWUsageCore

@MainActor
protocol EvTripReading: AnyObject {
    func fetchEvCalendarTrips(siteID: String) async throws -> EvCalendarTripsResponse
}

@MainActor
protocol EvTripEditing: EvTripReading {
    func setEvTripExcluded(siteID: String, tripID: Int, excluded: Bool) async throws -> EvTripMutationResponse
    func setEvTripChained(siteID: String, tripID: Int, chained: Bool) async throws -> EvTripMutationResponse
    func ignoreEvTripLocation(siteID: String, tripID: Int, label: String?) async throws -> EvTripMutationResponse
}

@MainActor
protocol EvMapStopReading: AnyObject {
    func fetchEvTransientMapStops(siteID: String, date: String?) async throws -> EvTransientMapStopsResponse
}

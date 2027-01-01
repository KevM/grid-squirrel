import Foundation
import Observation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("EV trip cache")
struct EvTripCacheTests {
    let cache = EvTripCache(now: Date.init)
    let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())

    private func refresh(force: Bool = false) async {
        await cache.refresh(force: force, api: api, currentForecast: { api.forecast }, save: { _ in })
    }

    @Test("A saved empty list becomes known only after a live answer, even with the same timestamp")
    func verifiedEmptyList() async {
        cache.reset(saved: [])
        #expect(!cache.knowsTrips(for: api.forecast))
        await confirmation("The empty answer changes trip availability") { changed in
            _ = withObservationTracking { cache.knowsTrips(for: api.forecast) } onChange: { changed() }
            await refresh()
        }
        #expect(cache.knowsTrips(for: api.forecast))
        #expect(!cache.knowsTrips(for: EvPlanFixtures.forecast(siteID: "site-2")))
        cache.invalidate()
        #expect(!cache.knowsTrips(for: api.forecast))
        await refresh()
        #expect(api.tripsFetchCount == 2)
    }

    @Test("A failed forced read preserves the verified list and allows an ordinary retry")
    func retryAfterFailure() async {
        api.trips = [EvPlanFixtures.trip("original")]
        await refresh()
        api.tripsFailure = URLError(.timedOut)
        await refresh(force: true)
        #expect(cache.trips.map(\.stableKey) == ["original:car-1"])
        #expect(cache.knowsTrips(for: api.forecast))
        api.tripsFailure = nil
        api.trips = []
        await refresh()
        await refresh()
        #expect(cache.trips.isEmpty)
        #expect(api.tripsFetchCount == 3)
    }

    @Test("A late read cannot save over an edit with the same timestamp")
    func editedTripsWin() async throws {
        api.holdTrips = true
        let read = Task {
            await cache.refresh(
                force: false, api: api, currentForecast: { api.forecast },
                save: { _ in Issue.record("Superseded response reached the plan store") })
        }
        try await eventually { api.tripsArePending }
        cache.install([EvPlanFixtures.trip("edit")], for: api.forecast, preserveMapStops: false)
        api.holdTrips = false
        api.releaseTrips()
        await read.value
        await refresh()
        #expect(cache.trips.map(\.stableKey) == ["edit:car-1"])
        #expect(api.tripsFetchCount == 1)
    }
}

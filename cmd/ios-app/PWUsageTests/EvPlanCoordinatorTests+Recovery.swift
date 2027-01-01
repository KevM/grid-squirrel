@testable import PWUsage
import PWUsageCore
import Testing

extension EvPlanCoordinatorTests {
    @Test("A recovered session can load trips before the old session's read returns")
    func retryTripsAfterSessionCheck() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let store = EvPlanFixtures.makeStore()
        let coordinator = makeCoordinator(api, store: store)
        await coordinator.refreshEvCalendarForecast()
        api.trips = [EvPlanFixtures.trip("old")]
        api.holdTrips = true
        defer { api.releaseTrips() }
        let first = Task { await coordinator.refreshEvTripsIfNeeded(force: false) }
        try await eventually { api.tripsArePending }
        coordinator.launchSiteCheckFailed()
        api.holdTrips = false
        api.trips = [EvPlanFixtures.trip("fresh")]
        coordinator.authenticationRestored()
        let retry = Task { await coordinator.refreshEvTripsIfNeeded(force: false) }
        try await eventually { coordinator.evTripsAreKnown }
        api.releaseTrips()
        await first.value
        await retry.value
        #expect(coordinator.evTrips.map(\.stableKey) == ["fresh:car-1"])
        #expect(store.snapshot(for: scope)?.trips == coordinator.evTrips)
    }
}

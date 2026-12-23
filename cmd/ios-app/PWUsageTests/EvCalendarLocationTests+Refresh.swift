import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension EvCalendarLocationTests {
    @Test("A competing refresh waits for the saved location even after the sheet closes")
    func refreshDuringLocationSave() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.holdForecast = true
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventually { api.forecastIsPending }
        api.holdForecast = false
        save.cancel()
        let edit = Task { await coordinator.refreshEvCalendarForecast(bypassCooldown: true) }
        do {
            defer { api.releaseForecast() }
            try await staysTrue { api.fetchCount == 1 }
        }
        _ = await save.value
        let answered = await edit.value
        #expect(answered)
        #expect(api.fetchCount == 2)
        #expect(api.forcedSyncCount == 1)
        #expect(api.tripsFetchCount == 1)
        #expect(coordinator.evLocationSyncRevision == 1)
    }

    @Test("Trip failure after a location change leaves the forecast retryable")
    func tripFailureAfterSave() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.trips = [EvPlanFixtures.trip("previous-location")]
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvTripsIfNeeded(force: false)
        let scope = try #require(coordinator.solarScope)
        try #require(coordinator.evPlanStore.snapshot(for: scope)?.trips.count == 1)
        api.holdForecast = true
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        defer { api.releaseForecast() }
        try await eventually { api.forecastIsPending }
        await coordinator.refreshEvTripsIfNeeded(force: false)
        #expect(api.tripsFetchCount == 1)
        api.tripsFailure = URLError(.timedOut)
        api.holdForecast = false
        api.releaseForecast()
        #expect(await save.value == .shared)
        #expect(coordinator.evForecastRefreshFailed)
        #expect(coordinator.evTrips.isEmpty)
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.trips.isEmpty == true)
        #expect(coordinator.evLocationSyncRevision == 1)
        api.tripsFailure = nil
        #expect(await coordinator.syncLinkedCalendars())
        #expect(coordinator.evTripsAreKnown)
        #expect(!coordinator.evForecastRefreshFailed)
    }
}

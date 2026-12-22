import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("EV calendars after setting Home Location")
struct EvCalendarLocationTests {
    private let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(siteID: "site-a"))
    private let location = SolarHomeLocation(latitude: 43, longitude: -88, source: .searched)

    private func makeCoordinator(_ harness: AutomaticForecastHarness) -> DashboardCoordinator {
        let coordinator = DashboardCoordinator(
            siteID: "site-a", api: api, accountScopeID: "account-a",
            records: harness.solarSetup, solarSetup: harness.solarSetup)
        coordinator.evChargeNotificationScheduler = nil
        coordinator.evPlanStore = EvPlanFixtures.makeStore()
        return coordinator
    }

    @Test("A save bypasses cooldown and reloads trips even with the same forecast timestamp")
    func saveRefreshesTrips() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvTripsIfNeeded(force: false)
        api.trips = [EvPlanFixtures.trip("test")]

        let result = await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a")

        #expect(result == .shared)
        #expect(api.forcedSyncCount == 1)
        #expect(api.fetchCount == 2)
        #expect(api.tripsFetchCount == 2)
        #expect(coordinator.evTrips.count == 1)
        #expect(coordinator.evLocationSyncRevision == 1)
    }

    @Test("Wrong site and unverified sessions never sync")
    func invalidScope() async {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        #expect(await coordinator.saveHomeLocation(location, confirmedSiteID: "site-b") == .cancelled)
        coordinator.sessionVerified = false
        #expect(await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") == .cancelled)
        #expect(api.fetchCount == 0)
    }

    @Test("A sync failure does not undo the location save")
    func failedSync() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.failure = URLError(.notConnectedToInternet)
        #expect(await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") == .shared)
        #expect(coordinator.evForecastRefreshFailed)
        #expect(api.tripsFetchCount == 0)
    }

    @Test("A rejected location write does not start calendar sync")
    func failedSave() async {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let result = await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a")
        #expect(result == .failed)
        #expect(api.fetchCount == 0)
        #expect(coordinator.evLocationSyncRevision == 0)
    }

    @Test("Switching homes during a sync drops the old answer and never requests the new home's trips")
    func switchDuringSync() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.holdForecast = true
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventually { api.forecastIsPending }
        coordinator.selectSite("site-b")
        api.releaseForecast()
        let result = await save.value
        #expect(result == .cancelled)
        #expect(coordinator.evLocationSyncRevision == 0)
        #expect(api.tripsFetchCount == 0)
    }
}

import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
struct HomeLocationSavingTests {
    @Test func savingAChosenLocationSendsItRoundedToTheServer() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        let url = try #require(Bundle(for: SolarFixtureAnchor.self)
            .url(forResource: "server-solar-system", withExtension: "json"))
        let data = try Data(contentsOf: url)
        let system = try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data)
        await harness.setupAPI.setWriteNext(.body(system, data: data, etag: "\"v1\""))
        await harness.coordinator.loadTimingDetailAppeared()

        let chosen = SolarHomeLocation(latitude: 43.04123, longitude: -87.90987, source: .searched)
        let result = await harness.coordinator.saveHomeLocation(chosen, confirmedSiteID: "site-a")

        #expect(result == .shared)
        #expect(await harness.setupAPI.lastLocation
            == SolarHomeLocation(latitude: 43.04, longitude: -87.91, source: .searched))
    }

    @Test func savingForASiteNoLongerSelectedDoesNothing() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        let chosen = SolarHomeLocation(latitude: 43.04, longitude: -87.91, source: .map)
        #expect(await harness.coordinator.saveHomeLocation(chosen, confirmedSiteID: "site-b") == .cancelled)
    }
}

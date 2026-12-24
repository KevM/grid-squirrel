import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension EvCalendarLocationTests {
    @Test("A dismissal sent before moving cannot replace the new plan or its saved copy")
    func delayedDismissal() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.holdDismissal = true
        let dismissal = Task { await coordinator.dismissDetectedEvCharge(chargeEndedAt: "2026-12-10T00:00:00Z") }
        try await eventually { api.pendingDismissal != nil }
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T03:00:00Z")
        let result = await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a")
        api.pendingDismissal?.resume()
        await dismissal.value
        #expect(result == .shared)
        let scope = try #require(coordinator.solarScope)
        #expect(coordinator.loadedEvForecast == api.forecast)
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.forecast == api.forecast)
    }

    @Test("A charge change committed after moving refreshes the live and saved plan", arguments: [true, false])
    func chargeCommittedAfterMove(confirm: Bool) async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.holdChargeCommit = true
        let change = Task {
            let ended = "2026-12-10T00:00:00Z"
            if confirm {
                await coordinator.confirmDetectedEvCharge(vehicleJobID: "car-1", socPct: 75, chargeEndedAt: ended)
            } else {
                await coordinator.dismissDetectedEvCharge(chargeEndedAt: ended)
            }
        }
        try await eventually { api.pendingChargeCommit != nil }
        let result = await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a")
        let reads = api.fetchCount
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T05:00:00Z")
        api.pendingChargeCommit?.resume()
        await change.value
        #expect(result == .shared)
        #expect(api.fetchCount == reads + 1)
        let scope = try #require(coordinator.solarScope)
        #expect(coordinator.loadedEvForecast == api.forecast)
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.forecast == api.forecast)
    }

    @Test("A trip editor kept open across a move reloads the committed change")
    func editorAfterMove() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        let revision = coordinator.evLocationRevision
        let original = api.forecast
        #expect(await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") == .shared)
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T04:00:00Z")
        await coordinator.applyMutationForecast(original, generation: coordinator.siteGeneration, revision: revision)
        #expect(coordinator.loadedEvForecast == api.forecast)
    }
}

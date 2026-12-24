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

    @Test("A trip editor kept open across a move reloads the committed change")
    func editorAfterMove() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        let revision = coordinator.evLocationRevision
        let original = api.forecast
        #expect(await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") == .shared)
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T04:00:00Z")
        await coordinator.applyEditorForecast(original, generation: coordinator.siteGeneration, revision: revision)
        #expect(coordinator.loadedEvForecast == api.forecast)
    }
}

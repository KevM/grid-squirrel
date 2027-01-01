import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Automatic solar forecast presentation and visibility")
struct AutomaticForecastPresentationTests {
    @Test("Unknown eligibility stays checking while the actual layout request is pending")
    func checkingDuringLookup() async throws {
        let harness = await AutomaticForecastHarness()
        #expect(harness.coordinator.solar.consumerConnection == .checking)
        await harness.automatic.setHold(true)
        let load = Task { await harness.coordinator.loadTimingDetailAppeared() }
        try await eventually { harness.coordinator.solar.isPending }
        #expect(harness.coordinator.solar.consumerConnection == .checking)
        await harness.automatic.resume()
        await load.value
        #expect(harness.coordinator.solar.consumerConnection == .ready)
    }

    @Test("A beta setup problem offers automatic settings rather than Connect Solcast")
    func betaSetupAvailability() {
        let statuses: [MobileSolarLayoutResponse] = [
            .enabled(location: nil, layout: nil, reason: .needsLocation),
            .enabled(location: SolarProviderFixture.location, layout: nil, reason: .pending),
            .enabled(location: SolarProviderFixture.location, layout: nil, reason: .lowConfidence),
            .enabled(location: SolarProviderFixture.location, layout: nil, reason: .notEnoughHistory)]
        for status in statuses {
            let availability = LoadTimingForecastPresentation.forecastAvailability(
                .init(state: .basic, connection: .notConnected, cause: nil, reason: nil,
                      forecastFetchedAt: nil, now: .now),
                usesAutomaticForecast: true, automaticStatus: status
            )
            guard case .automaticUnavailable(let message) = availability else {
                Issue.record("Beta setup must not be represented as a missing Solcast connection")
                continue
            }
            #expect(!message.contains("Solcast"))
            #expect(!message.isEmpty)
        }
    }

    @Test("An automatic failure remains usable through history rather than loading forever")
    func completedFailure() async {
        let harness = await AutomaticForecastHarness()
        await harness.automatic.setFailing(true)
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solar.consumerConnection != .checking)
        #expect(harness.coordinator.solar.householdPattern != nil)
    }

    @Test("Leaving during the first lookup keeps both tabs waiting for a completed lookup")
    func cancelledFirstLookup() async throws {
        let harness = await AutomaticForecastHarness()
        let coordinator = harness.coordinator
        await harness.automatic.setHold(true)
        let first = Task { await coordinator.loadTimingDetailAppeared() }
        try await eventually { coordinator.solar.householdPattern != nil }
        first.cancel()
        await harness.automatic.resume()
        await first.value
        #expect(!coordinator.solar.isPending)
        #expect(!coordinator.solar.hasSettled)

        await harness.automatic.setHold(true)
        let retry = Task { await coordinator.loadTimingDetailAppeared() }
        try await eventually { coordinator.solar.isPending }
        #expect(coordinator.solar.consumerConnection == .checking)
        #expect(coordinator.billProjectionIsPending(at: coordinator.now()))
        await harness.automatic.resume()
        await retry.value
        #expect(coordinator.solar.consumerConnection == .ready)
    }

    @Test("Returning to Smart Shift keeps the history estimate while solar retries")
    func returningWithHistory() async throws {
        let harness = await AutomaticForecastHarness()
        let coordinator = harness.coordinator
        await harness.automatic.setFailing(true)
        await coordinator.loadTimingDetailAppeared()
        try #require(coordinator.solar.householdPattern != nil)
        try #require(coordinator.solar.consumerConnection == .notConnected)

        await harness.automatic.setFailing(false)
        await harness.automatic.setHold(true)
        let retry = Task { await coordinator.loadTimingDetailAppeared() }
        try await eventually { coordinator.solar.isPending }
        #expect(coordinator.solar.consumerConnection == .notConnected)
        await harness.automatic.resume()
        await retry.value
        #expect(coordinator.solar.consumerConnection == .ready)
    }

    @Test("Automatic forecasts trigger the same energy aging refresh as Solcast")
    func automaticEnergyAging() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.coordinator.loadTimingDetailAppeared()
        let through = try #require(harness.coordinator.bill.response?.sources.energyDataThrough)
        #expect(harness.coordinator.solar.connection != .ready)
        #expect(harness.coordinator.energyDataIsAgingForForecast(
            at: through.addingTimeInterval(DashboardCoordinator.forecastEnergyDataRefreshAge)
        ))
    }

    @Test("Closing settings does not hide the Bill surface underneath")
    func overlappingSurfaces() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        try await harness.setPending()
        harness.coordinator.scenePhaseChanged(isActive: true)
        await harness.coordinator.billOutlookAppeared()
        await harness.coordinator.solarSettingsAppeared()
        harness.coordinator.solar.disappeared(.settings)
        #expect(harness.coordinator.solar.isVisible)
        harness.coordinator.solar.disappeared(.bill)
        #expect(!harness.coordinator.solar.isVisible)
    }

    @Test("Open-Meteo attribution links to the weather data source")
    func weatherSourceLink() {
        let descriptor = OpenMeteoProvider().descriptor
        #expect(descriptor.attributionURL?.absoluteString == "https://open-meteo.com/")
    }

    @Test("Attribution is attached only to a projection that used the published forecast")
    func attributionRequiresSolarUse() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solar.attributionDescriptor(usesSolar: false) == nil)
        let source = try #require(harness.coordinator.solar.attributionDescriptor(usesSolar: true))
        #expect(source.id == .openMeteo)
        #expect(source.attribution == "Forecast by Open-Meteo.")
    }
    @Test("A newer operation clears the pending state owned by a superseded load")
    func supersededLoadDoesNotLeavePending() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.automatic.setHold(true)
        let load = Task { await harness.coordinator.loadTimingDetailAppeared() }
        try await eventually { harness.coordinator.solar.isPending }
        #expect(harness.coordinator.solar.isPending)
        harness.coordinator.solar.invalidate()
        await harness.automatic.resume()
        await load.value
        #expect(!harness.coordinator.solar.isPending)
    }

    @Test("Confirmed legacy sites cannot expose an automatic attempt from the previous role")
    func legacyDiagnosticsDoNotRetainAutomaticFailure() async throws {
        let harness = await AutomaticForecastHarness()
        harness.coordinator.solar.historyEnabled = false
        harness.coordinator.solar.attempt = .init(
            providerID: .openMeteo, outcome: .failed(.transient), diagnostic: "Old automatic request failed"
        )
        await harness.coordinator.loadTimingDetailAppeared()
        let diagnostics = try #require(harness.coordinator.solar.diagnostics())
        #expect(diagnostics.automaticProviderID == nil)
        #expect(diagnostics.automaticRefreshOutcome == nil)
        #expect(diagnostics.automaticDiagnostic == nil)
    }
}

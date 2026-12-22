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
        #expect(harness.coordinator.forecastConnectionForConsumers == .checking)
        await harness.automatic.setHold(true)
        let load = Task { await harness.coordinator.loadTimingDetailAppeared() }
        try await eventually { harness.coordinator.forecastOperationPending }
        #expect(harness.coordinator.forecastConnectionForConsumers == .checking)
        await harness.automatic.resume()
        await load.value
        #expect(harness.coordinator.forecastConnectionForConsumers == .ready)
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
        #expect(harness.coordinator.forecastConnectionForConsumers != .checking)
        #expect(harness.coordinator.householdPattern != nil)
    }

    @Test("Leaving during the first lookup keeps both tabs waiting for a completed lookup")
    func cancelledFirstLookup() async throws {
        let harness = await AutomaticForecastHarness()
        let coordinator = harness.coordinator
        await harness.automatic.setHold(true)
        let first = Task { await coordinator.loadTimingDetailAppeared() }
        try await eventually { coordinator.householdPattern != nil }
        first.cancel()
        await harness.automatic.resume()
        await first.value
        #expect(!coordinator.forecastOperationPending)
        #expect(!coordinator.forecastLoadSettled)

        await harness.automatic.setHold(true)
        let retry = Task { await coordinator.loadTimingDetailAppeared() }
        try await eventually { coordinator.forecastOperationPending }
        #expect(coordinator.forecastConnectionForConsumers == .checking)
        #expect(coordinator.billProjectionIsPending(at: coordinator.now()))
        await harness.automatic.resume()
        await retry.value
        #expect(coordinator.forecastConnectionForConsumers == .ready)
    }

    @Test("Returning to Smart Shift keeps the history estimate while solar retries")
    func returningWithHistory() async throws {
        let harness = await AutomaticForecastHarness()
        let coordinator = harness.coordinator
        await harness.automatic.setFailing(true)
        await coordinator.loadTimingDetailAppeared()
        try #require(coordinator.householdPattern != nil)
        try #require(coordinator.forecastConnectionForConsumers == .notConnected)

        await harness.automatic.setFailing(false)
        await harness.automatic.setHold(true)
        let retry = Task { await coordinator.loadTimingDetailAppeared() }
        try await eventually { coordinator.forecastOperationPending }
        #expect(coordinator.forecastConnectionForConsumers == .notConnected)
        await harness.automatic.resume()
        await retry.value
        #expect(coordinator.forecastConnectionForConsumers == .ready)
    }

    @Test("Automatic forecasts trigger the same energy aging refresh as Solcast")
    func automaticEnergyAging() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.coordinator.loadTimingDetailAppeared()
        let through = try #require(harness.coordinator.bill.response?.sources.energyDataThrough)
        #expect(harness.coordinator.solarForecastConnection != .ready)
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
        harness.coordinator.solarSurfaceDisappeared(.settings)
        #expect(harness.coordinator.solarSurfaceVisible)
        harness.coordinator.solarSurfaceDisappeared(.bill)
        #expect(!harness.coordinator.solarSurfaceVisible)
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
        #expect(harness.coordinator.attributionDescriptor(usesSolar: false) == nil)
        let source = try #require(harness.coordinator.attributionDescriptor(usesSolar: true))
        #expect(source.id == .openMeteo)
        #expect(source.attribution == "Forecast by Open-Meteo.")
    }
    @Test("A newer operation clears the pending state owned by a superseded load")
    func supersededLoadDoesNotLeavePending() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.automatic.setHold(true)
        let load = Task { await harness.coordinator.loadTimingDetailAppeared() }
        try await eventually { harness.coordinator.forecastOperationPending }
        #expect(harness.coordinator.forecastOperationPending)
        _ = harness.coordinator.beginForecastOperation()
        await harness.automatic.resume()
        await load.value
        #expect(!harness.coordinator.forecastOperationPending)
    }

    @Test("Confirmed legacy sites cannot expose an automatic attempt from the previous role")
    func legacyDiagnosticsDoNotRetainAutomaticFailure() async throws {
        let harness = await AutomaticForecastHarness()
        harness.coordinator.historyEnabled = false
        harness.coordinator.solarForecastAttempt = .init(
            providerID: .openMeteo, outcome: .failed(.transient), diagnostic: "Old automatic request failed"
        )
        await harness.coordinator.loadTimingDetailAppeared()
        let diagnostics = try #require(await harness.coordinator.solarForecastDiagnostics())
        #expect(diagnostics.automaticProviderID == nil)
        #expect(diagnostics.automaticRefreshOutcome == nil)
        #expect(diagnostics.automaticDiagnostic == nil)
    }
}

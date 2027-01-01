import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Automatic solar forecast coordinator")
struct AutomaticForecastCoordinatorTests {
    @Test("Without Solcast, a detected layout publishes the automatic forecast")
    func detectedLayoutPublishes() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solar.state == .enhanced)
        #expect(harness.coordinator.solar.source == .openMeteo)
        let intervals = try #require(harness.coordinator.solar.intervals)
        #expect(intervals.allSatisfy { $0.powerKw == 2 })
        #expect(harness.coordinator.solar.attribution == "Forecast by Open-Meteo.")
        #expect(harness.coordinator.solar.layoutStatus == AutomaticForecastHarness.detectedResponse)
    }

    @Test("Opening the day screen loads today's forecast once")
    func dayScreenLoadsForecast() async throws {
        let harness = await AutomaticForecastHarness()
        #expect(harness.coordinator.solar.publication == nil)

        await harness.coordinator.dayScreenAppeared()
        try await eventually { harness.coordinator.solar.publication != nil }
        let requests = await harness.automatic.requests.count

        await harness.coordinator.dayScreenAppeared()
        #expect(await harness.automatic.requests.count == requests, "A published forecast is not reloaded")
    }

    @Test("A changed layout drops the published forecast while the new one loads")
    func layoutChangeClearsOldForecast() async throws {
        let harness = await AutomaticForecastHarness()
        let coordinator = harness.coordinator
        await coordinator.loadTimingDetailAppeared()
        _ = try #require(coordinator.solar.publication)
        let scope = try #require(coordinator.solarScope)
        try await harness.records.setManualLayout(ManualSolarLayoutFixtures.layout(), scope: scope)
        await harness.automatic.setHold(true)
        let refresh = Task { await coordinator.loadTimingDetailAppeared() }
        do {
            try await eventually { coordinator.solar.layoutStatus != AutomaticForecastHarness.detectedResponse }
            #expect(coordinator.solar.publication == nil)
        } catch {
            refresh.cancel()
            await harness.automatic.resume()
            await refresh.value
            throw error
        }
        await harness.automatic.resume()
        await refresh.value
        #expect(await harness.automatic.requests.last?.layout?.isManual == true)
        #expect(coordinator.solar.publication != nil)
    }

    @Test("A persisted sync result overrides stale in-memory history availability")
    func persistedEligibilityWins() async throws {
        let harness = await AutomaticForecastHarness()
        let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
        harness.api.historyResponse = SiteDaysResponse(timeZone: .gmt, days: [], nextFrom: nil)
        _ = try await harness.historyStore.sync(scope: scope, api: harness.api, now: harness.api.now)
        harness.coordinator.solar.historyEnabled = false
        let fetches = harness.api.forecastHistoryFetches.count

        await harness.coordinator.loadTimingDetailAppeared()

        #expect(harness.api.forecastHistoryFetches.count == fetches)
        #expect(harness.coordinator.solar.historyEnabled)
        #expect(harness.coordinator.solar.layoutStatus != .disabled)
        #expect(harness.coordinator.solar.source == .openMeteo)
    }

    @Test("Low confidence keeps the basic estimate and exposes the reason")
    func lowConfidence() async throws {
        let harness = await AutomaticForecastHarness()
        try await harness.setLowConfidence()
        await harness.coordinator.loadTimingDetailAppeared()
        #expect(harness.coordinator.solar.state == .basic)
        guard case .enabled(_, _, let reason) = harness.coordinator.solar.layoutStatus else {
            Issue.record("Expected enabled status")
            return
        }
        #expect(reason == .lowConfidence)
        #expect(await harness.automatic.refreshes == 0)
    }

    @Test("Correction scales the automatic forecast; failed actuals leave it raw")
    func correction() async throws {
        let harness = await AutomaticForecastHarness()
        try await harness.seedCorrection(ratio: 0.8, providerID: .openMeteo, fingerprint: "stub")
        await harness.coordinator.loadTimingDetailAppeared()
        let corrected = try #require(harness.coordinator.solar.intervals)
        #expect(corrected.allSatisfy { abs($0.powerKw - 1.6) < 1e-9 })

        let failing = await AutomaticForecastHarness()
        await failing.coordinator.loadTimingDetailAppeared()
        #expect(failing.coordinator.solar.intervals?.allSatisfy { $0.powerKw == 2 } == true)
    }

    @Test("A suspended site A response is dropped after switching to site B")
    func siteSwitchDropsOldResponse() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.automatic.setHold(true)
        let pending = Task { await harness.coordinator.loadTimingDetailAppeared() }
        try await eventually { harness.coordinator.solar.isPending }
        harness.coordinator.selectSite("site-b")
        await harness.automatic.resume()
        await pending.value
        #expect(harness.coordinator.solar.source == nil)
        #expect(harness.coordinator.solar.intervals == nil)
        #expect(harness.coordinator.solar.layoutStatus == nil)
    }

    @Test("Diagnostics name the provider, revision, age, coverage and factors without secrets")
    func diagnostics() async throws {
        let harness = await AutomaticForecastHarness()
        try await harness.seedCorrection(ratio: 0.8, providerID: .openMeteo, fingerprint: "stub")
        await harness.coordinator.loadTimingDetailAppeared()
        let diagnostics = try #require(harness.coordinator.solar.diagnostics())
        let source = try #require(diagnostics.source)
        #expect(source.providerID == "open-meteo")
        #expect(source.configurationRevision == "stub")
        #expect(source.ageMinutes == 0)
        #expect(source.coverageEnd > source.coverageStart)
        #expect(source.sameDaySamples > 0)
        #expect(source.dayAheadFactors.values.allSatisfy { abs($0 - 0.8) < 1e-9 })
    }
    @Test("Automatic provider failures remain available to diagnostics")
    func failedAutomaticAttemptIsDiagnosable() async throws {
        let harness = await AutomaticForecastHarness()
        await harness.automatic.setFailing(true)
        await harness.coordinator.loadTimingDetailAppeared()
        let diagnostics = try #require(harness.coordinator.solar.diagnostics())
        #expect(diagnostics.automaticProviderID == "open-meteo")
        #expect(diagnostics.automaticRefreshOutcome != nil)
        #expect(harness.coordinator.solar.unavailableReason == .forecastNotUsable)
        #expect(harness.coordinator.solar.intervals == nil)
    }

    @Test("Site switch during history sync drops the old lookup and leaves the new site unchanged")
    func siteSwitchDuringHistorySyncLeavesNewSiteUnchanged() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        harness.api.holdHistory = true
        let pending = Task { await harness.coordinator.loadTimingDetailAppeared() }
        try await eventually { harness.api.forecastHistoryFetches.count == 1 }
        harness.coordinator.selectSite("site-b")
        harness.api.historyError = PWUsageAPIError.invalidResponse
        harness.api.resumeHistory()
        await pending.value
        #expect(harness.coordinator.solar.historyEnabled)
        #expect(harness.coordinator.solar.layoutStatus == nil)
    }

    @Test("Superseded lookup operation does not consume layout invalidation flag")
    func supersededLookupDoesNotConsumeInvalidationFlag() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        harness.coordinator.solar.invalidateLayout()
        let staleResponse = await harness.coordinator.solar.lookupLayout(
            siteID: "site-1",
            operation: harness.coordinator.solar.generation - 1
        )
        #expect(staleResponse == nil)
        #expect(harness.coordinator.solar.layoutInvalidated)
    }

    @Test("Restoring history availability picks up the layout the server found")
    func restoringHistoryAvailabilityReadsServerLayout() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        try await harness.serveSetup(pending: true)
        let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
        // A phone upgrading from the old route may still have a saved beta denial.
        try await harness.historyStore.seedLegacyDenial(scope: scope, at: harness.api.now)
        harness.api.historyError = URLError(.notConnectedToInternet)

        await harness.coordinator.refreshSolarForecast(manual: false)
        #expect(harness.coordinator.solar.layoutStatus == .disabled)
        #expect(!harness.coordinator.solar.historyEnabled)

        try await harness.serveSetup()
        harness.api.historyError = nil
        harness.coordinator.solar.invalidateLayout()
        await harness.coordinator.refreshSolarForecast(manual: true)

        try await eventually {
            guard case .enabled(_, let layout?, _) = harness.coordinator.solar.layoutStatus else { return false }
            return !layout.planes.isEmpty && harness.coordinator.solar.source == .openMeteo
        }
    }

    @Test("The automatic forecast from a nine-day Open-Meteo response publishes through day seven")
    func automaticForecastPublishesWeek() async throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = .gmt
        let body = try OpenMeteoFixture.body(start: utc.startOfDay(for: now), hours: 9 * 24)
        let harness = await AutomaticForecastHarness(openMeteoBody: body)

        await harness.coordinator.loadTimingDetailAppeared()

        #expect(harness.coordinator.solar.state == .enhanced)
        #expect(harness.coordinator.solar.source == .openMeteo)
        let intervals = try #require(harness.coordinator.solar.intervals)
        let daySevenStart = try #require(utc.date(byAdding: .day, value: 7, to: utc.startOfDay(for: now)))
        let lastEnd = try #require(intervals.map(\.periodEnd).max())
        #expect(lastEnd >= daySevenStart)
    }
}

extension SolarHistoryStore {
    func seedLegacyDenial(scope: SolarForecastSiteScope, at date: Date) throws {
        var legacy = SolarHistoryPersisted()
        legacy.isEnabled = false
        legacy.syncedAt = date
        try archive.save(&legacy, scope: scope)
    }
}

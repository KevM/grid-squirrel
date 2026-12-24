import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension EvCalendarLocationTests {
    @Test("A rejected location save keeps the current plan")
    func rejectedLocation() async {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.failLocationSave(PWUsageAPIError.requestRejected(statusCode: 400, message: nil))
        let coordinator = makeCoordinator(harness)
        await coordinator.applyEvCalendarForecast(api.forecast)
        #expect(await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") == .failed)
        #expect(!coordinator.awaitingLocationForecast)
        #expect(coordinator.loadedEvForecast == api.forecast)
    }

    @Test("A lost reply after sign-out cannot recreate a location marker")
    func lostLocationAfterSignOut() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.pauseLocationSave()
        await harness.setupAPI.failLocationSave(URLError(.timedOut))
        let coordinator = makeCoordinator(harness)
        let scope = try #require(coordinator.solarScope)
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventuallyAsync { await harness.setupAPI.count("saveLocation") == 1 }
        coordinator.authenticationInvalidated()
        await harness.setupAPI.resumeLocationSave()
        #expect(await save.value == .cancelled)
        #expect(!coordinator.evPlanStore.needsLocationForecast(for: scope))
    }

    @Test("A superseded location refresh cannot report failure during the next save")
    func overlappingLocationSyncs() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.holdForecast = true
        defer { api.releaseForecast() }
        let first = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventually { api.forecastIsPending }
        let token = coordinator.evCalendarRequestToken
        let second = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventually { coordinator.evCalendarRequestToken != token }
        api.releaseForecast()
        try await eventually { api.forcedSyncCount == 2 && api.forecastIsPending }
        #expect(!coordinator.evForecastRefreshFailed)
        if case .failed = coordinator.evForecastState { Issue.record("The newer save is still waiting") }
        api.releaseForecast()
        _ = await first.value
        #expect(await second.value == .shared)
        #expect(coordinator.loadedEvForecast == api.forecast)
    }

    @Test("Returning before a location save completes refreshes the current home")
    func returnDuringLocationSave() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        await harness.setupAPI.pauseLocationSave()
        let coordinator = makeCoordinator(harness)
        let scope = try #require(coordinator.solarScope)
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventuallyAsync { await harness.setupAPI.count("saveLocation") == 1 }
        coordinator.selectSite("site-b")
        coordinator.selectSite("site-a")
        await harness.setupAPI.resumeLocationSave()
        #expect(await save.value == .cancelled)
        #expect(api.forcedSyncCount == 1)
        #expect(coordinator.evCalendarForecast == api.forecast)
        #expect(!coordinator.evPlanStore.needsLocationForecast(for: scope))
        #expect(!coordinator.awaitingLocationForecast)
    }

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
        let page = Task { await coordinator.refreshEvTripsIfNeeded(force: false) }
        try await staysTrue { api.tripsFetchCount == 1 }
        api.tripsFailure = URLError(.timedOut)
        api.holdForecast = false
        api.releaseForecast()
        #expect(await save.value == .shared)
        await page.value
        #expect(coordinator.evForecastRefreshFailed)
        #expect(coordinator.evTrips.isEmpty)
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.trips.isEmpty == true)
        #expect(coordinator.evLocationSyncRevision == 1)
        api.tripsFailure = nil
        #expect(await coordinator.syncLinkedCalendars())
        #expect(coordinator.evTripsAreKnown)
        #expect(!coordinator.evForecastRefreshFailed)
    }

    @Test("A trip mutation during the location trip read still refreshes its own snapshot",
          arguments: [true, false])
    func mutationDuringLocationTrips(newForecast: Bool) async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.trips = [EvPlanFixtures.trip("before")]
        api.holdTrips = true
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        defer { api.releaseTrips() }
        try await eventually { api.tripsArePending }
        api.trips = [EvPlanFixtures.trip("after")]
        if newForecast {
            let newer = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T03:00:00Z")
            await coordinator.applyEvCalendarForecast(newer)
        }
        let mutation = Task { await coordinator.refreshEvTripsIfNeeded(force: !newForecast) }
        try await staysTrue { api.tripsFetchCount == 1 }
        api.holdTrips = false
        api.releaseTrips()
        _ = await save.value
        await mutation.value
        let scope = try #require(coordinator.solarScope)
        #expect(api.tripsFetchCount == 2)
        #expect(!coordinator.evForecastRefreshFailed)
        #expect(coordinator.evTrips.map(\.stableKey) == ["after:car-1"])
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.trips.map(\.stableKey) == ["after:car-1"])
    }

    @Test("Location status waits for trips and never reloads a different home")
    func locationStatusWaitsForTrips() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.holdTrips = true
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventually { api.tripsArePending }
        #expect(coordinator.evLocationSyncRevision == 0)
        let queued = Task { await coordinator.refreshEvTripsIfNeeded(force: true) }
        defer { api.releaseTrips() }
        try await staysTrue { api.tripsFetchCount == 1 }
        coordinator.selectSite("site-b")
        api.holdTrips = false
        api.releaseTrips()
        await queued.value
        #expect(api.tripsFetchCount == 1)
        let result = await save.value
        #expect(result == .cancelled)
        #expect(coordinator.evLocationSyncRevision == 0)
    }

    @Test("Rechecking the same home after network loss still requires fresh distances", arguments: [true, false])
    func reconnectAfterMove(hasOwnFeed: Bool) async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.trips = [EvPlanFixtures.trip("previous")]
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvTripsIfNeeded(force: false)
        let scope = try #require(coordinator.solarScope)
        let previous = try #require(coordinator.evPlanStore.snapshot(for: scope))
        api.failure = URLError(.notConnectedToInternet)
        #expect(await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") == .shared)
        coordinator.launchSiteCheckFailed()

        api.failure = nil
        api.forecast = EvPlanFixtures.forecast(
            siteID: "site-a", syncStatus: hasOwnFeed ? "ok" : nil, hasStaleTripEstimates: true)
        let before = api.fetchCount
        coordinator.authenticationRestored()
        try await eventually { api.fetchCount > before && coordinator.evCalendarTask == nil }
        #expect(coordinator.loadedEvForecast == nil)
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.trips == previous.trips)
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", hasStaleTripEstimates: false)
        #expect(await coordinator.refreshEvCalendarForecast())
        #expect(coordinator.loadedEvForecast == api.forecast)
        #expect(!coordinator.awaitingLocationForecast)
    }

    @Test("A pending location check belongs only to the current session and home", arguments: [true, false])
    func endLocationCheck(signOut: Bool) async {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        coordinator.awaitingLocationForecast = true
        if signOut { coordinator.authenticationInvalidated() } else { coordinator.selectSite("site-b") }
        #expect(!coordinator.awaitingLocationForecast)
    }

    @Test("A location save before adding a car keeps the calendar setup guidance")
    func locationBeforeCar() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", vehicles: [], syncStatus: "no_cars")
        #expect(await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") == .shared)
        #expect(coordinator.loadedEvForecast?.syncStatus == "no_cars")
        #expect(!coordinator.awaitingLocationForecast)
    }

    @Test("A failed location forecast cannot pair new trips with the previous forecast",
          arguments: [false, true], [false, true])
    func failedLocationForecast(force: Bool, cancelled: Bool) async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.trips = [EvPlanFixtures.trip("previous")]
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvTripsIfNeeded(force: false)
        let scope = try #require(coordinator.solarScope)
        let previous = try #require(coordinator.evPlanStore.snapshot(for: scope))
        api.trips = [EvPlanFixtures.trip("new")]
        api.holdForecast = true
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        defer { api.releaseForecast() }
        try await eventually { api.forecastIsPending }
        let queued = Task { await coordinator.refreshEvTripsIfNeeded(force: force) }
        try await staysTrue { api.tripsFetchCount == 1 }
        // An edit started before the move finishes while the new forecast is suspended.
        await coordinator.applyEvCalendarForecast(previous.forecast)
        #expect(coordinator.loadedEvForecast == nil)
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.trips == previous.trips)
        api.failure = cancelled ? CancellationError() : URLError(.timedOut)
        api.holdForecast = false
        api.releaseForecast()
        _ = await save.value
        await queued.value
        await coordinator.refreshEvTripsIfNeeded(force: true)
        #expect(api.tripsFetchCount == 1)
        #expect(!coordinator.evTripsAreKnown)
        #expect(coordinator.evTrips.isEmpty)
        #expect(coordinator.evForecastRefreshFailed)
        #expect(coordinator.loadedEvForecast == nil)
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.trips == previous.trips)
        await coordinator.applyEvCalendarForecast(previous.forecast)
        #expect(coordinator.loadedEvForecast == nil)
        api.failure = nil
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", syncStatus: "fetch_failed")
        await coordinator.refreshEvCalendarForecast()
        #expect(coordinator.loadedEvForecast == nil)
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.trips == previous.trips)
        api.forecast = EvPlanFixtures.forecast(
            siteID: "site-a", syncStatus: force ? "ok" : nil, hasStaleTripEstimates: true)
        await coordinator.refreshEvCalendarForecast()
        #expect(coordinator.loadedEvForecast == nil)
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.trips == previous.trips)
        try await checkPartialRecovery(coordinator)
    }

    @Test("A broken personal feed allows a verified household plan", arguments: ["http_error", "fetch_failed"])
    func recoverSharedPlan(status: String) async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let scope = try #require(coordinator.solarScope)
        coordinator.requireFreshEvDistances()
        let failed = EvCalendarSubscription(
            id: "failed", siteId: "site-a", label: "Work", urlHost: "example.org",
            taggedOnly: false, maxRoundTripMiles: 300, lastStatus: "http_error")
        api.forecast = EvPlanFixtures.forecast(
            siteID: "site-a", syncStatus: status, hasStaleTripEstimates: false, subscriptions: [failed])
        await coordinator.refreshEvCalendarForecast()
        #expect(coordinator.loadedEvForecast != nil)
        #expect(!coordinator.evPlanStore.needsLocationForecast(for: scope))
    }

    private func checkPartialRecovery(_ coordinator: DashboardCoordinator) async throws {
        let scope = try #require(coordinator.solarScope)
        let healthy = EvCalendarSubscription(
            id: "healthy", siteId: "site-a", label: "Trips", urlHost: "example.org",
            taggedOnly: false, maxRoundTripMiles: 300, lastParsedAt: "2026-12-10T01:00:00Z")
        let failed = EvCalendarSubscription(
            id: "failed", siteId: "site-a", label: "Work", urlHost: "example.org",
            taggedOnly: false, maxRoundTripMiles: 300, lastStatus: "http_error")
        for status in ["sync_failed", "no_home_location"] {
            api.forecast = EvPlanFixtures.forecast(
                siteID: "site-a", syncStatus: status, hasStaleTripEstimates: false, subscriptions: [failed])
            await coordinator.refreshEvCalendarForecast()
            #expect(coordinator.loadedEvForecast == nil)
        }
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", syncStatus: "http_error", subscriptions: [failed])
        await coordinator.refreshEvCalendarForecast()
        #expect(coordinator.loadedEvForecast == nil)
        api.forecast = EvPlanFixtures.forecast(
            siteID: "site-a", syncStatus: "http_error", hasStaleTripEstimates: false, subscriptions: [healthy, failed])
        #expect(await coordinator.refreshEvCalendarForecast())
        await coordinator.refreshEvTripsIfNeeded(force: false)
        #expect(coordinator.evTrips.map(\.stableKey) == ["new:car-1"])
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.trips.map(\.stableKey) == ["new:car-1"])
        #expect(!coordinator.evForecastRefreshFailed)
    }

    @Test("Relaunch after a failed move sync still requires fresh estimates", arguments: [true, false])
    func relaunchAfterMove(savedPlan: Bool) async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        if savedPlan { await coordinator.refreshEvCalendarForecast() }
        api.failure = URLError(.notConnectedToInternet)
        #expect(await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") == .shared)

        let reopened = makeCoordinator(harness)
        reopened.evPlanStore = coordinator.evPlanStore
        reopened.restoreLaunchCache(nil)
        #expect(reopened.awaitingLocationForecast)
        #expect(reopened.evCalendarForecast == nil)
        await reopened.refreshEvCalendarForecast()
        api.failure = nil
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", syncStatus: "ok", hasStaleTripEstimates: true)
        await reopened.refreshEvCalendarForecast()
        #expect(reopened.loadedEvForecast == nil)
        #expect(reopened.awaitingLocationForecast)
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", hasStaleTripEstimates: false)
        await reopened.refreshEvCalendarForecast()
        #expect(reopened.loadedEvForecast == api.forecast)

        let verified = makeCoordinator(harness)
        verified.evPlanStore = coordinator.evPlanStore
        verified.restoreLaunchCache(nil)
        #expect(!verified.awaitingLocationForecast)
        #expect(verified.evCalendarForecast == api.forecast)
    }
}

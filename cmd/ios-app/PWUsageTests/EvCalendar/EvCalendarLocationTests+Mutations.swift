import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension EvCalendarLocationTests {
    @Test("An older forecast cannot replace an ignored place change")
    func ignoredPlaceSupersedesForecast() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let scope = try #require(coordinator.solarScope)
        api.holdForecast = true
        let read = Task { await coordinator.evCalendar.refreshForecast() }
        defer { api.releaseForecast() }
        try await eventually { api.forecastIsPending }
        api.holdForecast = false
        api.ignoredPlaceTrips = [EvPlanFixtures.trip("remaining")]
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T05:00:00Z")
        api.settings.ignored = [.init(id: 1, label: "Office", createdAt: "2026-12-01T00:00:00Z")]
        let screen = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
        let model = screen.makeModel(generation: coordinator.siteGeneration)
        await model.load()
        await model.removeIgnoredPlace(1)
        api.releaseForecast()
        #expect(await read.value == false)
        #expect(coordinator.evCalendar.forecast.live == api.forecast)
        let saved = try #require(coordinator.evCalendar.store.snapshot(for: scope))
        #expect(saved.forecast == api.forecast)
        #expect(saved.trips.map(\.stableKey) == ["remaining:car-1"])
    }

    @Test("A single lost reply refreshes the editor, dashboard and saved plan without resending")
    func singleLostTripEdit() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let scope = try #require(coordinator.solarScope)
        api.trips = [EvPlanFixtures.trip("before")]
        await coordinator.evCalendar.applyForecast(api.forecast)
        await coordinator.evCalendar.refreshTripsIfNeeded(force: true)
        let editor = TripsAPIStub()
        editor.trips = api.trips
        let model = EvTripsPresentation(
            calendar: coordinator.evCalendar, siteID: "site-a", jobID: "car-1", api: editor).model
        await model.reload()
        editor.holdMutations = true
        defer { editor.releaseMutations() }
        model.ignorePlace(try #require(model.trips.first))
        try await eventually { editor.heldCount == 1 }
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T05:00:00Z")
        api.trips = [EvPlanFixtures.trip("after")]
        editor.trips = api.trips
        editor.mutationFailure = URLError(.networkConnectionLost)
        editor.releaseMutations()
        await model.waitUntilIdle()
        try await eventually { coordinator.evCalendar.forecast.live == self.api.forecast }
        #expect(editor.calls.count == 1)
        #expect(model.trips.map(\.stableKey) == ["after:car-1"])
        #expect(coordinator.evCalendar.trips.map(\.stableKey) == ["after:car-1"])
        #expect(coordinator.evCalendar.store.snapshot(for: scope)?.trips.map(\.stableKey) == ["after:car-1"])
    }

    @Test("The Trips editor saves matching trips even when a later read fails")
    func tripsEditorSnapshot() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let scope = try #require(coordinator.solarScope)
        api.trips = [EvPlanFixtures.trip("before")]
        await coordinator.evCalendar.applyForecast(api.forecast)
        await coordinator.evCalendar.refreshTripsIfNeeded(force: true)
        let model = EvTripsPresentation(
            calendar: coordinator.evCalendar, siteID: "site-a", jobID: "car-1", api: api).model
        await model.reload()
        let trip = try #require(model.trips.first)
        api.trips = [EvPlanFixtures.trip("after")]
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T05:00:00Z")
        api.tripsFailure = URLError(.notConnectedToInternet)
        model.ignorePlace(trip)
        await model.waitUntilIdle()
        try await eventually { coordinator.evCalendar.forecast.live == self.api.forecast }
        await coordinator.evCalendar.refreshTripsIfNeeded(force: true)
        #expect(coordinator.evCalendar.trips.map(\.stableKey) == ["after:car-1"])
        #expect(coordinator.evCalendar.store.snapshot(for: scope)?.trips.map(\.stableKey) == ["after:car-1"])
    }

    @Test("Ignoring a place saves the returned trips with the forecast and supersedes an older read")
    func ignoredPlaceSnapshot() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let scope = try #require(coordinator.solarScope)
        api.trips = [EvPlanFixtures.trip("before")]
        await coordinator.evCalendar.applyForecast(api.forecast)
        await coordinator.evCalendar.refreshTripsIfNeeded(force: true)
        #expect(coordinator.evCalendar.store.snapshot(for: scope)?.trips.count == 1)
        api.holdTrips = true
        let pending = Task { await coordinator.evCalendar.refreshTripsIfNeeded(force: true) }
        defer { api.releaseTrips() }
        try await eventually { api.tripsArePending }
        api.settings.ignored = [.init(id: 1, label: "Office", createdAt: "2026-12-01T00:00:00Z")]
        let screen = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
        let model = screen.makeModel(generation: coordinator.siteGeneration)
        await model.load()
        await model.removeIgnoredPlace(1)
        api.releaseTrips()
        await pending.value
        #expect(coordinator.evCalendar.trips.isEmpty)
        #expect(coordinator.evCalendar.store.snapshot(for: scope)?.trips.isEmpty == true)
    }

    @Test("A dismissal sent before moving cannot replace the new plan or its saved copy")
    func delayedDismissal() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.holdDismissal = true
        let dismissal = Task { await coordinator.evCalendar.dismissCharge(chargeEndedAt: "2026-12-10T00:00:00Z") }
        try await eventually { api.pendingDismissal != nil }
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T03:00:00Z")
        let result = await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a")
        api.pendingDismissal?.resume()
        await dismissal.value
        #expect(result == .shared)
        let scope = try #require(coordinator.solarScope)
        #expect(coordinator.evCalendar.forecast.live == api.forecast)
        #expect(coordinator.evCalendar.store.snapshot(for: scope)?.forecast == api.forecast)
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
                await coordinator.evCalendar.confirmCharge(vehicleJobID: "car-1", socPct: 75, chargeEndedAt: ended)
            } else {
                await coordinator.evCalendar.dismissCharge(chargeEndedAt: ended)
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
        #expect(coordinator.evCalendar.forecast.live == api.forecast)
        #expect(coordinator.evCalendar.store.snapshot(for: scope)?.forecast == api.forecast)
    }

    @Test("A trip editor kept open across a move reloads the committed change")
    func editorAfterMove() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        let revision = coordinator.evCalendar.locationRevision
        let original = api.forecast
        #expect(await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") == .shared)
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T04:00:00Z")
        await coordinator.evCalendar.applyMutationForecast(
            original, generation: coordinator.siteGeneration, revision: revision)
        #expect(coordinator.evCalendar.forecast.live == api.forecast)
    }

    @Test("A move retires the editor but still reconciles a lost write",
          arguments: [true, false], [true, false])
    func lostEditAcrossMove(previousSuccess: Bool, duringReload: Bool) async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        coordinator.evCalendar.restorePlan()
        let scope = try #require(coordinator.solarScope)
        let editor = TripsAPIStub()
        editor.trips = ["first", "second", "queued"].map { EvPlanFixtures.trip($0) }
        let model = EvTripsPresentation(
            calendar: coordinator.evCalendar, siteID: "site-a", jobID: "car-1", api: editor).model
        await model.reload()
        try #require(model.trips.count == 3)
        editor.holdMutations = true
        defer {
            editor.releaseMutations()
            editor.releaseFetches()
        }
        if previousSuccess { model.ignorePlace(model.trips[0]) }
        model.ignorePlace(model.trips[1])
        model.ignorePlace(model.trips[2])
        try await eventually { editor.heldCount == 1 }
        if previousSuccess {
            editor.releaseMutations()
            try await eventually { editor.calls.count == 2 && editor.heldCount == 1 }
        }
        editor.mutationFailure = URLError(.networkConnectionLost)
        if duringReload {
            editor.holdFetch = true
            editor.releaseMutations()
            try await eventually { editor.heldFetchCount == 1 }
        }
        await coordinator.evCalendar.applyForecast(
            EvPlanFixtures.forecast(siteID: "site-a", hasStaleTripEstimates: true))
        #expect(await coordinator.evCalendar.refreshForecast(bypassCooldown: true))
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T07:00:00Z")
        api.trips = [EvPlanFixtures.trip("committed")]
        editor.releaseMutations()
        editor.releaseFetches()
        await model.waitUntilIdle()
        #expect(!model.isCurrent())
        try #require(model.trips.isEmpty)
        #expect(editor.calls.count == (previousSuccess ? 2 : 1))
        try await eventually { coordinator.evCalendar.forecast.live == self.api.forecast }
        #expect(coordinator.evCalendar.trips.map(\.stableKey) == ["committed:car-1"])
        #expect(coordinator.evCalendar.store.snapshot(for: scope)?.trips.map(\.stableKey) == ["committed:car-1"])
    }

    @Test("A stale trip mutation retires the open editor and rejects its delayed reload")
    func staleEditorMutation() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        await coordinator.evCalendar.applyForecast(api.forecast)
        api.trips = [EvPlanFixtures.trip("old"), EvPlanFixtures.trip("queued")]
        let sheet = EvTripsPresentation(calendar: coordinator.evCalendar, siteID: "site-a", jobID: "car-1", api: api)
        let model = sheet.model
        await model.reload()
        api.holdTrips = true
        defer { api.releaseTrips() }
        let delayed = Task { await model.reload() }
        try await eventually { api.tripsArePending }
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", hasStaleTripEstimates: true)
        model.ignorePlace(model.trips[0])
        model.ignorePlace(model.trips[1])
        await model.waitUntilIdle()
        #expect(api.ignoreTripCount == 1)
        #expect(model.trips.isEmpty)
        api.releaseTrips()
        await delayed.value
        #expect(model.trips.isEmpty)
        #expect(!model.isCurrent())
        try await eventually { coordinator.evCalendar.awaitingLocationForecast }
        sheet.resumeIfVerified()
        #expect(sheet.model === model)
    }

    @Test("An open editor cannot reuse distances after another device moves home")
    func editorAcrossMove() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        api.trips = [EvPlanFixtures.trip("old")]
        let sheet = EvTripsPresentation(calendar: coordinator.evCalendar, siteID: "site-a", jobID: "car-1", api: api)
        let model = sheet.model
        await model.reload()
        let trip = try #require(model.trips.first)
        await coordinator.evCalendar.applyForecast(
            EvPlanFixtures.forecast(siteID: "site-a", hasStaleTripEstimates: true))
        #expect(!model.isCurrent())
        model.ignorePlace(trip)
        await model.waitUntilIdle()
        #expect(api.ignoreTripCount == 0)
        api.trips = [EvPlanFixtures.trip("new")]
        await coordinator.evCalendar.refreshForecast(bypassCooldown: true)
        #expect(!model.isCurrent())
        let fresh = EvTripsPresentation(calendar: coordinator.evCalendar, siteID: "site-a", jobID: "car-1", api: api)
        await fresh.model.reload()
        #expect(fresh.model.trips.map(\.stableKey) == ["new:car-1"])
    }

    @Test("A stale snapshot saved by an earlier version stays hidden on launch")
    func staleSavedPlan() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let scope = try #require(coordinator.solarScope)
        let stale = EvPlanFixtures.forecast(siteID: "site-a", hasStaleTripEstimates: true)
        try coordinator.evCalendar.store.save(
            EvPlanSnapshot(forecast: stale, trips: [], savedAt: Date()), for: scope)
        coordinator.restoreLaunchCache(nil)
        #expect(coordinator.evCalendar.displayedForecast == nil)
        #expect(coordinator.evCalendar.awaitingLocationForecast)
    }

    @Test("A second phone withholds stale household plans until a fresh read", arguments: [true, false])
    func staleSharedPlan(mutation: Bool) async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        let coordinator = makeCoordinator(harness)
        let scope = try #require(coordinator.solarScope)
        await coordinator.evCalendar.refreshForecast()
        let previous = try #require(coordinator.evCalendar.store.snapshot(for: scope))
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", hasStaleTripEstimates: true)
        if mutation {
            await coordinator.evCalendar.dismissCharge(chargeEndedAt: "2026-12-10T00:00:00Z")
        } else {
            await coordinator.evCalendar.refreshForecast(bypassCooldown: true)
        }
        #expect(coordinator.evCalendar.displayedForecast == nil)
        #expect(coordinator.evCalendar.forecast.refreshFailed)
        #expect(coordinator.evCalendar.store.snapshot(for: scope) == previous)
        let reopened = makeCoordinator(harness)
        reopened.evCalendar.store = coordinator.evCalendar.store
        reopened.restoreLaunchCache(nil)
        #expect(reopened.evCalendar.displayedForecast == nil)
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", hasStaleTripEstimates: false)
        await reopened.evCalendar.refreshForecast()
        #expect(reopened.evCalendar.forecast.live == api.forecast)
        #expect(!reopened.evCalendar.store.needsLocationForecast(for: scope))
    }

    @Test("A charge committed during a failed move’s retry supersedes the pending read", arguments: [true, false])
    func chargeDuringRetry(confirm: Bool) async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.failure = URLError(.notConnectedToInternet)
        #expect(await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") == .shared)
        api.failure = nil
        api.holdForecast = true
        let retry = Task { await coordinator.evCalendar.refreshForecast() }
        try await eventually { api.forecastIsPending }
        api.holdForecast = false
        api.forecast = EvPlanFixtures.forecast(siteID: "site-a", generatedAt: "2026-12-10T05:00:00Z")
        let ended = "2026-12-10T00:00:00Z"
        if confirm {
            await coordinator.evCalendar.confirmCharge(vehicleJobID: "car-1", socPct: 75, chargeEndedAt: ended)
        } else {
            await coordinator.evCalendar.dismissCharge(chargeEndedAt: ended)
        }
        api.releaseForecast()
        _ = await retry.value
        let scope = try #require(coordinator.solarScope)
        #expect(coordinator.evCalendar.forecast.live == api.forecast)
        #expect(coordinator.evCalendar.store.snapshot(for: scope)?.forecast == api.forecast)
    }
}

extension EvMapStopsCoordinatorTests {
    @Test("Missing mutation forecasts keep the last complete plan while refreshing", arguments: [true, false])
    func missingEditorForecast(fail: Bool) async throws {
        let (coordinator, api) = await makeReady()
        await coordinator.evCalendar.refreshMapStopsIfNeeded(force: false)
        let scope = try #require(coordinator.solarScope)
        let saved = try #require(coordinator.evCalendar.store.snapshot(for: scope))
        api.forecast = EvPlanFixtures.forecast(generatedAt: "2026-12-10T02:01:00Z")
        api.trips = [EvPlanFixtures.trip("b")]
        api.holdTrips = true
        defer { api.releaseTrips() }
        let refresh = Task { await coordinator.evCalendar.refreshAfterTripEdit() }
        try await eventually { api.tripsArePending }
        #expect(coordinator.evCalendar.mapStops != nil)
        #expect(coordinator.evCalendar.trips.count == 2)
        #expect(coordinator.evCalendar.store.snapshot(for: scope)?.forecast == saved.forecast)
        if fail { api.tripsFailure = URLError(.networkConnectionLost) }
        api.releaseTrips()
        await refresh.value
        #expect(coordinator.evCalendar.mapStops != nil)
        #expect(coordinator.evCalendar.forecast.refreshFailed == fail)
        let updated = try #require(coordinator.evCalendar.store.snapshot(for: scope))
        #expect(updated.forecast == (fail ? saved.forecast : api.forecast))
        #expect(updated.trips.map(\.stableKey) == (fail ? ["a:car-1", "b:car-1"] : ["b:car-1"]))
    }
}

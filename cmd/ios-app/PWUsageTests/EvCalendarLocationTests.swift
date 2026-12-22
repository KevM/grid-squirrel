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

    @Test("An offline opening waits for verification before loading and syncing")
    func openedOffline() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        coordinator.sessionVerified = false
        let screen = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
        #expect(screen.verifiedGeneration == nil)
        coordinator.authenticationRestored()
        let generation = try #require(screen.verifiedGeneration)
        let model = screen.makeModel(generation: generation)
        await model.load()
        #expect(model.phase == .loaded)
        await model.syncNow()
        #expect(api.forcedSyncCount == 1)
    }

    @Test("Reverification replaces stale settings and accepts edits for the same home")
    func sameHomeRecovery() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let screen = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
        let generation = try #require(screen.verifiedGeneration)
        api.settings.subscriptions = [EvCalendarSettingsAPIStub.subscription()]
        let old = screen.makeModel(generation: generation)
        await old.load()
        api.holdForecast = true
        let sync = Task { await old.syncNow() }
        try await eventually { api.forecastIsPending }
        coordinator.launchSiteCheckFailed()
        #expect(screen.verifiedGeneration == nil)
        api.holdForecast = false
        api.releaseForecast()
        coordinator.authenticationRestored()
        await sync.value
        #expect(!old.canSync)
        #expect(api.settingsFetchCount == 1)
        let restored = try #require(screen.verifiedGeneration)
        #expect(restored != generation)
        let fresh = screen.makeModel(generation: restored)
        await fresh.load()
        #expect(fresh.canSync)
        #expect(await old.delete("sub-1") == false)
        await fresh.update("sub-1", to: EvCalendarFields(label: "Work"))
        #expect(fresh.subscriptions.first?.label == "Work")
        await fresh.syncNow()
        #expect(api.forcedSyncCount == 2)
        #expect(api.settingsFetchCount == 3)
    }

    @Test("Leaving a wider distance filter reloads trips even when the forecast timestamp stays the same")
    func distanceFilterRefreshesTrips() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let screen = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
        let model = screen.makeModel(generation: coordinator.siteGeneration)
        let subscription = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [subscription]
        await model.load()
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvTripsIfNeeded(force: false)
        #expect(coordinator.evTrips.isEmpty)
        #expect(api.tripsFetchCount == 1)

        var edit = EvCalendarFields(subscription)
        edit.maxRoundTripMiles += 50
        api.trips = [EvPlanFixtures.trip("newly-included")]
        api.holdTrips = true
        defer { api.releaseTrips() }
        let save = Task { await model.finishEditing(subscription.id, fields: edit) }
        try await eventually { api.tripsArePending }
        #expect(coordinator.isUpdatingTrips)
        api.holdTrips = false
        api.releaseTrips()
        let error = await save.value
        #expect(error == nil)
        #expect(!coordinator.isUpdatingTrips)
        #expect(api.settings.subscriptions.first?.maxRoundTripMiles == edit.maxRoundTripMiles)
        // Switching tabs after the stepper already saved must not trigger another refresh.
        await model.finishEditing(subscription.id, fields: edit)

        #expect(coordinator.evTrips.count == 1)
        #expect(api.tripsFetchCount == 2)
        #expect(api.forcedSyncCount == 0)
    }

    @Test("A distance reversal waits for the previous write even when the original value is still displayed")
    func reverseDistanceDuringSave() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let model = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
            .makeModel(generation: coordinator.siteGeneration)
        let sub = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [sub]
        await model.load()
        api.settings.holdsNextUpdate = true
        defer { api.settings.releaseHeldUpdate() }
        var edit = EvCalendarFields(sub)
        edit.maxRoundTripMiles += 10
        let first = Task { await model.finishEditing(sub.id, fields: edit) }
        try await eventually { api.settings.heldUpdate != nil }
        var draftRead = false
        let undo = Task {
            await model.saveDistanceAfterPause(sub.id, miles: 400) {
                draftRead = true
                return EvCalendarFields(sub)
            }
        }
        try await eventually { draftRead }
        api.settings.releaseHeldUpdate()
        _ = await first.value
        _ = await undo.value
        #expect(api.settings.subscriptions.first?.maxRoundTripMiles == 400)
        #expect(coordinator.evTripsAreKnown)
    }

    @Test("Distance changes during Sync Now preserve later tag edits", arguments: [false, true])
    func distanceDuringSync(changeTag: Bool) async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let model = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
            .makeModel(generation: coordinator.siteGeneration)
        let sub = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [sub]
        await model.load()
        api.holdTrips = true
        defer { api.releaseTrips() }
        let sync = Task { await model.syncNow() }
        try await eventually { api.tripsArePending }
        var edit = EvCalendarFields(sub)
        edit.maxRoundTripMiles += 10
        let save = Task { await model.saveDistanceAfterPause(sub.id, miles: 410) { edit } }
        try await eventually { coordinator.isUpdatingTrips }
        var submitted = false
        let later = Task {
            var newest = edit
            newest.taggedOnly = true
            submitted = true
            if changeTag { await model.update(sub.id, to: newest) }
        }
        try await eventually { submitted }
        api.holdTrips = false
        api.releaseTrips()
        await sync.value
        _ = await save.value
        await later.value
        #expect(api.settings.subscriptions.first?.taggedOnly == changeTag)
        #expect(api.settings.subscriptions.first?.maxRoundTripMiles == 410)
        #expect(api.tripsFetchCount == 2)
        #expect(model.errorMessage == nil)
    }

    @Test("A trip reload failure after narrowing the filter clears obsolete trips until retry",
          arguments: [false, true])
    func failedTripReloadAfterEdit(manual: Bool) async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let model = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
            .makeModel(generation: coordinator.siteGeneration)
        let sub = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [sub]
        await model.load()
        api.trips = [EvPlanFixtures.trip("excluded")]
        await coordinator.refreshEvCalendarForecast()
        await coordinator.refreshEvTripsIfNeeded(force: false)
        #expect(coordinator.evTrips.count == 1)
        api.tripsFailure = URLError(.notConnectedToInternet)
        var edit = EvCalendarFields(sub)
        edit.maxRoundTripMiles -= 10
        if manual {
            await model.syncNow(saving: (sub.id, edit))
        } else {
            await model.finishEditing(sub.id, fields: edit)
        }
        let scope = try #require(coordinator.solarScope)
        #expect(coordinator.evPlanStore.snapshot(for: scope)?.trips.isEmpty == true)
        #expect(coordinator.evTrips.isEmpty)
        #expect(coordinator.evForecastRefreshFailed)
        #expect(!coordinator.isUpdatingTrips)
        api.tripsFailure = nil
        api.trips = []
        await model.syncNow()
        #expect(coordinator.evTripsAreKnown)
        #expect(!coordinator.evForecastRefreshFailed)
    }

    @Test("A failed forecast after a filter change cannot attach new trips to an old plan")
    func failedForecastAfterEdit() async {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let model = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
            .makeModel(generation: coordinator.siteGeneration)
        let sub = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [sub]
        await model.load()
        await coordinator.refreshEvCalendarForecast()
        api.failure = URLError(.notConnectedToInternet)
        var edit = EvCalendarFields(sub)
        edit.maxRoundTripMiles -= 10
        await model.finishEditing(sub.id, fields: edit)
        #expect(coordinator.evForecastRefreshFailed)
        #expect(api.tripsFetchCount == 0)
        #expect(!coordinator.evTripsAreKnown)
        #expect(!coordinator.isUpdatingTrips)
    }

    @Test("Leaving during a pending tag reversal shows progress until refreshed")
    func pendingTagReversal() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let model = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
            .makeModel(generation: coordinator.siteGeneration)
        let sub = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [sub]
        await model.load()
        api.settings.holdsNextUpdate = true
        defer { api.settings.releaseHeldUpdate() }
        var edit = EvCalendarFields(sub)
        edit.taggedOnly = true
        let first = Task { await model.update(sub.id, to: edit) }
        try await eventually { api.settings.heldUpdate != nil }
        let leave = Task { await model.finishEditing(sub.id, fields: EvCalendarFields(sub)) }
        try await eventually { coordinator.isUpdatingTrips }
        api.settings.releaseHeldUpdate()
        _ = await first.value
        _ = await leave.value
        #expect(api.settings.subscriptions.first?.taggedOnly == false)
        #expect(!coordinator.isUpdatingTrips)
        #expect(coordinator.evTripsAreKnown)
    }

    @Test("A failed filter save clears the shared trip progress")
    func failedFilterSaveClearsProgress() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let screen = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
        let model = screen.makeModel(generation: coordinator.siteGeneration)
        let subscription = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [subscription]
        await model.load()
        api.settings.failure = URLError(.notConnectedToInternet)
        var edit = EvCalendarFields(subscription)
        edit.maxRoundTripMiles += 10
        let error = await model.finishEditing(subscription.id, fields: edit)
        #expect(error != nil)
        #expect(!coordinator.isUpdatingTrips)
    }

    @Test("Sync Now requests the saved filter even when Smart Shift is already syncing")
    func syncAfterFilterEdit() async throws {
        let coordinator = makeCoordinator(await AutomaticForecastHarness(seedDetected: false))
        let screen = EvCalendarSettingsView(coordinator: coordinator, siteID: "site-a")
        let model = screen.makeModel(generation: coordinator.siteGeneration)
        let subscription = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [subscription]
        await model.load()
        api.holdForecast = true
        let earlier = Task { await coordinator.refreshEvCalendarForecast(forceSync: true) }
        defer { api.releaseForecast() }
        try await eventually { api.forecastIsPending }
        api.holdForecast = false

        var edit = EvCalendarFields(subscription)
        edit.taggedOnly = true
        let sync = Task { await model.syncNow(saving: (subscription.id, edit)) }
        try await eventually { api.forcedSyncCount == 2 }
        await sync.value
        api.releaseForecast()
        let acceptedEarlier = await earlier.value
        #expect(!acceptedEarlier)
        #expect(api.taggedOnlyAtSync == [false, true])
        #expect(model.errorMessage == nil)
        #expect(api.tripsFetchCount == 1)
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

    @Test("Location status waits for trips and never reloads a different home")
    func locationStatusWaitsForTrips() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.holdTrips = true
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventually { api.tripsArePending }
        #expect(coordinator.evLocationSyncRevision == 0)
        coordinator.selectSite("site-b")
        api.releaseTrips()
        let result = await save.value
        #expect(result == .cancelled)
        #expect(coordinator.evLocationSyncRevision == 0)
    }

    @Test("Dismissing during trips still reloads the saved location status for this home")
    func cancelDuringTrips() async throws {
        let harness = await AutomaticForecastHarness(seedDetected: false)
        await harness.setupAPI.setWriteNext(try SolarSetupFixture.fetch())
        let coordinator = makeCoordinator(harness)
        api.holdTrips = true
        let save = Task { await coordinator.saveHomeLocation(location, confirmedSiteID: "site-a") }
        try await eventually { api.tripsArePending }
        save.cancel()
        api.releaseTrips()
        _ = await save.value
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

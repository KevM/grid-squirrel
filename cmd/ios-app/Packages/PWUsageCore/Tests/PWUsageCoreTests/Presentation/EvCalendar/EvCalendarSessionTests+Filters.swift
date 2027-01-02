import Foundation
import PWUsageCore
@testable import PWUsageHistory
@testable import PWUsagePresentation
import Testing

extension EvCalendarSessionTests {
    @Test("Leaving a wider distance filter reloads trips even when the forecast timestamp stays the same")
    func distanceFilterRefreshesTrips() async throws {
        let calendar = EvPlanFixtures.calendar(api, now: Date.init)
        let model = calendar.makeSettingsModel(siteID: "site-1", generation: calendar.siteGeneration)
        let subscription = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [subscription]
        await model.load()
        await calendar.refreshForecast()
        await calendar.refreshTripsIfNeeded(force: false)
        #expect(calendar.trips.isEmpty)
        #expect(api.tripsFetchCount == 1)

        var edit = EvCalendarFields(subscription)
        edit.maxRoundTripMiles += 50
        api.trips = [EvPlanFixtures.trip("newly-included")]
        api.holdTrips = true
        defer { api.releaseTrips() }
        let save = Task { await model.finishEditing(subscription.id, fields: edit) }
        try await eventually { api.tripsArePending }
        #expect(calendar.isUpdatingTrips)
        api.holdTrips = false
        api.releaseTrips()
        let error = await save.value
        #expect(error == nil)
        #expect(!calendar.isUpdatingTrips)
        #expect(api.settings.subscriptions.first?.maxRoundTripMiles == edit.maxRoundTripMiles)
        // Switching tabs after the stepper already saved must not trigger another refresh.
        await model.finishEditing(subscription.id, fields: edit)

        #expect(calendar.trips.count == 1)
        #expect(api.tripsFetchCount == 2)
        #expect(api.forcedSyncCount == 0)
    }

    @Test("A distance reversal waits for the previous write even when the original value is still displayed")
    func reverseDistanceDuringSave() async throws {
        let calendar = EvPlanFixtures.calendar(api, now: Date.init)
        let model = calendar.makeSettingsModel(siteID: "site-1", generation: calendar.siteGeneration)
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
        #expect(calendar.tripsAreKnown)
    }

    @Test("Distance changes during Sync Now preserve later tag edits", arguments: [false, true])
    func distanceDuringSync(changeTag: Bool) async throws {
        let calendar = EvPlanFixtures.calendar(api, now: Date.init)
        let model = calendar.makeSettingsModel(siteID: "site-1", generation: calendar.siteGeneration)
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
        try await eventually { calendar.isUpdatingTrips }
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
        let calendar = EvPlanFixtures.calendar(api, now: Date.init)
        let model = calendar.makeSettingsModel(siteID: "site-1", generation: calendar.siteGeneration)
        let sub = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [sub]
        await model.load()
        api.trips = [EvPlanFixtures.trip("excluded")]
        await calendar.refreshForecast()
        await calendar.refreshTripsIfNeeded(force: false)
        #expect(calendar.trips.count == 1)
        api.tripsFailure = URLError(.notConnectedToInternet)
        var edit = EvCalendarFields(sub)
        edit.maxRoundTripMiles -= 10
        if manual {
            await model.syncNow(saving: (sub.id, edit))
        } else {
            await model.finishEditing(sub.id, fields: edit)
        }
        let scope = try #require(calendar.scope)
        #expect(calendar.store.snapshot(for: scope)?.trips.isEmpty == true)
        #expect(calendar.trips.isEmpty)
        #expect(calendar.forecast.refreshFailed)
        #expect(!calendar.isUpdatingTrips)
        api.tripsFailure = nil
        api.trips = []
        await model.syncNow()
        #expect(calendar.tripsAreKnown)
        #expect(!calendar.forecast.refreshFailed)
    }

    @Test("A failed forecast after a filter change cannot attach new trips to an old plan")
    func failedForecastAfterEdit() async {
        let calendar = EvPlanFixtures.calendar(api, now: Date.init)
        let model = calendar.makeSettingsModel(siteID: "site-1", generation: calendar.siteGeneration)
        let sub = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [sub]
        await model.load()
        await calendar.refreshForecast()
        api.failure = URLError(.notConnectedToInternet)
        var edit = EvCalendarFields(sub)
        edit.maxRoundTripMiles -= 10
        await model.finishEditing(sub.id, fields: edit)
        #expect(calendar.forecast.refreshFailed)
        #expect(api.tripsFetchCount == 0)
        #expect(!calendar.tripsAreKnown)
        #expect(!calendar.isUpdatingTrips)
    }

    @Test("Leaving during a pending tag reversal shows progress until refreshed")
    func pendingTagReversal() async throws {
        let calendar = EvPlanFixtures.calendar(api, now: Date.init)
        let model = calendar.makeSettingsModel(siteID: "site-1", generation: calendar.siteGeneration)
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
        try await eventually { calendar.isUpdatingTrips }
        api.settings.releaseHeldUpdate()
        _ = await first.value
        _ = await leave.value
        #expect(api.settings.subscriptions.first?.taggedOnly == false)
        #expect(!calendar.isUpdatingTrips)
        #expect(calendar.tripsAreKnown)
    }

    @Test("A failed filter save clears the shared trip progress")
    func failedFilterSaveClearsProgress() async throws {
        let calendar = EvPlanFixtures.calendar(api, now: Date.init)
        let model = calendar.makeSettingsModel(siteID: "site-1", generation: calendar.siteGeneration)
        let subscription = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [subscription]
        await model.load()
        api.settings.failure = URLError(.notConnectedToInternet)
        var edit = EvCalendarFields(subscription)
        edit.maxRoundTripMiles += 10
        let error = await model.finishEditing(subscription.id, fields: edit)
        #expect(error != nil)
        #expect(!calendar.isUpdatingTrips)
    }

    @Test("Sync Now requests the saved filter even when Smart Shift is already syncing")
    func syncAfterFilterEdit() async throws {
        let calendar = EvPlanFixtures.calendar(api, now: Date.init)
        let model = calendar.makeSettingsModel(siteID: "site-1", generation: calendar.siteGeneration)
        let subscription = EvCalendarSettingsAPIStub.subscription()
        api.settings.subscriptions = [subscription]
        await model.load()
        api.holdForecast = true
        let earlier = Task { await calendar.refreshForecast(forceSync: true) }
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
}

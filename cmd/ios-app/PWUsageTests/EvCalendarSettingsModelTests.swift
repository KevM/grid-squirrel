import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("EV calendar settings model")
struct EvCalendarSettingsModelTests {
    private final class Counters {
        var refreshes = 0
        var syncs = 0
        var isCurrent = true
        var applied: [EvCalendarForecast] = []
    }

    private let api = EvCalendarSettingsAPIStub()
    private let counters = Counters()

    private func makeModel(api: (any EvCalendarSettingsAPI)? = nil) -> EvCalendarSettingsModel {
        let counters = counters
        return EvCalendarSettingsModel(
            siteID: "site-1", api: api ?? self.api,
            refreshForecast: { counters.refreshes += 1 },
            syncForecast: { _ in
                counters.syncs += 1
                return true
            },
            applyForecast: { counters.applied.append($0) }
        )
    }

    private func loadedModel(with subs: [EvCalendarSubscription]) async -> EvCalendarSettingsModel {
        api.subscriptions = subs
        let model = makeModel()
        await model.load()
        return model
    }

    @Test("Loading lists the calendars and ignored places")
    func loadsListAndPlaces() async {
        api.ignored = [EvIgnoredLocation(id: 1, label: "Office", createdAt: "2026-12-01T00:00:00Z")]
        let model = await loadedModel(with: [EvCalendarSettingsAPIStub.subscription()])
        #expect(model.phase == .loaded)
        #expect(model.subscriptions == api.subscriptions)
        #expect(model.ignoredLocations == api.ignored)
    }

    @Test("A failed load shows the error, not the empty state")
    func loadFailureShowsErrorNotEmptyState() async {
        api.failure = URLError(.notConnectedToInternet)
        let model = makeModel()
        await model.load()
        guard case .failed = model.phase else {
            Issue.record("expected failed, got \(model.phase)")
            return
        }
        #expect(!model.showsEmptyState)
    }

    @Test("The empty state shows only once loaded with no calendars")
    func emptyStateOnlyWhenLoadedEmpty() async {
        let model = makeModel()
        #expect(model.phase == .loading)
        #expect(!model.showsEmptyState)
        await model.load()
        #expect(model.showsEmptyState)
    }

    @Test("Adding trims the link and label, lists the answer and refreshes once")
    func addSucceedsAndRefreshes() async {
        let model = await loadedModel(with: [])
        let error = await model.add(url: " https://x/a.ics ", fields: EvCalendarFields(label: " Work "))
        #expect(error == nil)
        #expect(api.calls.last == .create(
            url: "https://x/a.ics", .init(label: "Work", taggedOnly: false, maxRoundTripMiles: 400)))
        #expect(model.subscriptions == api.subscriptions)
        #expect(counters.refreshes == 1)
    }

    @Test("A rejected add returns the message and changes nothing")
    func addFailureReturnsMessage() async {
        let model = await loadedModel(with: [])
        api.failure = PWUsageAPIError.requestRejected(statusCode: 400, message: "Calendar link must use https")
        let error = await model.add(url: "https://x/a.ics", fields: EvCalendarFields())
        #expect(error != nil)
        #expect(model.subscriptions.isEmpty)
        #expect(counters.refreshes == 0)
    }

    @Test("An unchanged update sends nothing and leaving refreshes nothing")
    func updateSkipsUnchanged() async {
        let sub = EvCalendarSettingsAPIStub.subscription()
        let model = await loadedModel(with: [sub])
        await model.update(sub.id, to: EvCalendarFields(sub))
        await model.update(sub.id, to: EvCalendarFields(label: " Personal ", taggedOnly: false, maxRoundTripMiles: 400))
        await model.endEditing()
        #expect(api.calls == [.fetch])
        #expect(counters.refreshes == 0)
    }

    @Test("Each change saves all fields; the forecast refreshes once on leaving")
    func updatesThenRefreshesOnceOnLeave() async {
        let sub = EvCalendarSettingsAPIStub.subscription()
        let model = await loadedModel(with: [sub])
        await model.update(sub.id, to: EvCalendarFields(label: "Personal", taggedOnly: true, maxRoundTripMiles: 400))
        await model.update(sub.id, to: EvCalendarFields(label: "Personal", taggedOnly: true, maxRoundTripMiles: 300))
        #expect(api.calls.dropFirst() == [
            .update(id: sub.id, .init(label: "Personal", taggedOnly: true, maxRoundTripMiles: 400)),
            .update(id: sub.id, .init(label: "Personal", taggedOnly: true, maxRoundTripMiles: 300))
        ])
        #expect(model.subscriptions.first?.maxRoundTripMiles == 300)
        #expect(counters.refreshes == 0)
        await model.endEditing()
        #expect(counters.refreshes == 1)
        await model.endEditing()
        #expect(counters.refreshes == 1)
    }

    @Test("Quick edits save in order, so the last one wins, and leaving waits for them")
    func quickEditsSaveInOrder() async throws {
        let sub = EvCalendarSettingsAPIStub.subscription()
        let model = await loadedModel(with: [sub])
        api.holdsNextUpdate = true
        let tagOn = EvCalendarFields(label: "Personal", taggedOnly: true, maxRoundTripMiles: 400)
        let tagOff = EvCalendarFields(label: "Personal", taggedOnly: false, maxRoundTripMiles: 400)
        let first = Task { await model.update(sub.id, to: tagOn) }
        try await eventually { api.heldUpdate != nil }
        let leaving = Task {
            await model.update(sub.id, to: tagOff)
            await model.endEditing()
        }
        await Task.yield()
        await Task.yield()
        api.releaseHeldUpdate()
        _ = await first.value
        await leaving.value
        #expect(api.calls.dropFirst() == [
            .update(id: sub.id, .init(label: "Personal", taggedOnly: true, maxRoundTripMiles: 400)),
            .update(id: sub.id, .init(label: "Personal", taggedOnly: false, maxRoundTripMiles: 400))
        ])
        #expect(model.subscriptions.first?.taggedOnly == false)
        #expect(counters.refreshes == 1)
    }

    @Test("A failed update keeps the server's values and says so")
    func failedUpdateKeepsServerValues() async {
        let sub = EvCalendarSettingsAPIStub.subscription()
        let model = await loadedModel(with: [sub])
        api.failure = URLError(.timedOut)
        await model.update(sub.id, to: EvCalendarFields(label: "Work", taggedOnly: false, maxRoundTripMiles: 400))
        #expect(model.subscriptions == [sub])
        #expect(model.errorMessage != nil)
        await model.endEditing()
        #expect(counters.refreshes == 0)
    }

    @Test("Deletion waits for an outstanding edit or sync and refreshes once", arguments: [true, false])
    func deleteDuringEdit(sync: Bool) async throws {
        let sub = EvCalendarSettingsAPIStub.subscription()
        let model = await loadedModel(with: [sub])
        api.holdsNextUpdate = true
        let fields = EvCalendarFields(label: "Work", taggedOnly: true, maxRoundTripMiles: 400)
        let edit = Task {
            if sync {
                await model.syncNow(saving: (sub.id, fields))
            } else {
                await model.update(sub.id, to: fields)
            }
        }
        try await eventually { api.heldUpdate != nil }
        let deletion = Task { await model.delete(sub.id) }
        do {
            defer { api.releaseHeldUpdate() }
            try await staysTrue { !api.calls.contains(.delete(id: sub.id)) }
        }
        let removed = await deletion.value
        await edit.value
        await model.finishEditing(sub.id, fields: fields)
        #expect(removed)
        #expect(model.subscriptions.isEmpty)
        #expect(api.calls.last == .delete(id: sub.id))
        #expect(counters.refreshes == 1)
    }

    @Test("A stale reload cannot restore a removed row and repeated confirmation deletes only once")
    func staleLoadAfterDelete() async throws {
        let sub = EvCalendarSettingsAPIStub.subscription()
        let model = await loadedModel(with: [sub])
        api.holdFetch = true
        let load = Task { await model.load() }
        try await eventually { api.heldFetch != nil }
        #expect(await model.delete(sub.id))
        api.releaseFetch()
        await load.value
        #expect(model.subscriptions.isEmpty)
        // Only the first caller should dismiss the editor.
        #expect(await model.delete(sub.id) == false)
        #expect(model.errorMessage == nil)
        #expect(api.calls.filter { $0 == .delete(id: sub.id) }.count == 1)
        #expect(counters.refreshes == 1)
    }

    @Test("An addition waits for Sync Now to finish reloading the list")
    func addDuringSync() async throws {
        let model = await loadedModel(with: [])
        api.holdFetch = true
        let sync = Task { await model.syncNow() }
        try await eventually { api.heldFetch != nil }
        let add = Task { await model.add(url: "https://example.org/calendar", fields: .init(label: "Work")) }
        do {
            defer { api.releaseFetch() }
            try await staysTrue { api.calls == [.fetch, .fetch] }
        }
        await sync.value
        let error = await add.value
        #expect(error == nil)
        #expect(model.subscriptions.map(\.label) == ["Work"])
    }

    @Test("Deleting removes the calendar and refreshes")
    func deleteRemovesAndRefreshes() async {
        let sub = EvCalendarSettingsAPIStub.subscription()
        let model = await loadedModel(with: [sub])
        await model.delete(sub.id)
        #expect(model.subscriptions.isEmpty)
        #expect(counters.refreshes == 1)
    }

    @Test("Adding an ignored place trims it and applies the returned forecast")
    func ignoredPlaceAddAppliesForecast() async {
        api.forecastOnPlaceChange = EvPlanFixtures.forecast()
        let model = await loadedModel(with: [])
        #expect(await model.addIgnoredPlace("   ") == false)
        #expect(await model.addIgnoredPlace("  Office ") == true)
        #expect(api.calls.last == .addPlace("Office"))
        #expect(model.ignoredLocations.map(\.label) == ["Office"])
        #expect(counters.applied.count == 1)
        await model.removeIgnoredPlace(1)
        #expect(model.ignoredLocations.isEmpty)
        #expect(counters.applied.count == 2)
    }

    @Test("Sync now forces a sync and reloads")
    func syncNowSyncsAndReloads() async {
        let model = await loadedModel(with: [])
        await model.syncNow()
        #expect(counters.syncs == 1)
        #expect(api.calls == [.fetch, .fetch])
        #expect(!model.isSyncing)
    }

    @Test("A failed update returns its message for the edit screen")
    func updateReturnsFailureMessage() async {
        let sub = EvCalendarSettingsAPIStub.subscription()
        let model = await loadedModel(with: [sub])
        api.failure = URLError(.notConnectedToInternet)
        let failed = await model.update(sub.id, to: EvCalendarFields(label: "Work"))
        #expect(failed != nil)
        api.failure = nil
        let saved = await model.update(sub.id, to: EvCalendarFields(label: "Work"))
        #expect(saved == nil)
    }

    @Test("Delete reports whether it worked")
    func deleteReportsResult() async {
        let sub = EvCalendarSettingsAPIStub.subscription()
        let model = await loadedModel(with: [sub])
        api.failure = URLError(.timedOut)
        #expect(await model.delete(sub.id) == false)
        #expect(model.subscriptions == [sub])
        api.failure = nil
        #expect(await model.delete(sub.id) == true)
    }

    @Test("A later success clears the screen's error")
    func successClearsError() async {
        let model = await loadedModel(with: [])
        api.failure = URLError(.timedOut)
        _ = await model.addIgnoredPlace("Office")
        #expect(model.errorMessage != nil)
        api.failure = nil
        _ = await model.addIgnoredPlace("Office")
        #expect(model.errorMessage == nil)
    }

    @Test("Sync Now saves pending edits once and ignores a second tap while saving")
    func syncPendingEdit() async throws {
        let sub = EvCalendarSettingsAPIStub.subscription()
        let model = await loadedModel(with: [sub])
        api.holdsNextUpdate = true
        let sync = Task { await model.syncNow(saving: (sub.id, EvCalendarFields(label: "New"))) }
        try await eventually { api.heldUpdate != nil }
        #expect(model.isSyncing)
        await model.syncNow()
        #expect(counters.syncs == 0)
        api.releaseHeldUpdate()
        await sync.value
        await model.endEditing()
        #expect(!model.isSyncing)
        #expect(counters.syncs == 1)
        #expect(counters.refreshes == 0)
    }

    @Test("A successful status reload preserves a sync failure and a stale session cannot retry")
    func syncFailure() async {
        let counters = counters
        let model = EvCalendarSettingsModel(
            siteID: "site-1", api: api, refreshForecast: {},
            syncForecast: { _ in
                counters.syncs += 1
                return false
            },
            isCurrent: { counters.isCurrent },
            applyForecast: { _ in })
        await model.syncNow()
        #expect(model.errorMessage != nil)
        #expect(!model.isSyncing)
        counters.isCurrent = false
        await model.syncNow()
        #expect(counters.syncs == 1)
        #expect(api.calls.count == 1)
    }

    @Test("Only affected calendars offer Home Location and the action clears after reloading")
    func homeLocationWarning() async {
        let missing = EvCalendarSubscription(
            id: "sub-1", siteId: "site-1", label: "Trips", urlHost: "example.invalid",
            taggedOnly: false, maxRoundTripMiles: 400, lastStatus: "no_home_location")
        let model = await loadedModel(with: [missing, EvCalendarSettingsAPIStub.subscription(id: "sub-2")])
        #expect(model.needsHomeLocation())
        #expect(model.needsHomeLocation(for: "sub-1"))
        #expect(!model.needsHomeLocation(for: "sub-2"))
        api.subscriptions = [EvCalendarSettingsAPIStub.subscription()]
        await model.load()
        #expect(!model.needsHomeLocation())
        #expect(!model.needsHomeLocation(for: "sub-1"))
    }

    @Test("Initial load still supplies independent fields after a subscription was added")
    func addDuringLoad() async throws {
        api.ignored = [.init(id: 1, label: "Work", createdAt: "2026-12-01T00:00:00Z")]
        let json = #"{"members":["Sam"],"integrations":[],"trips":[]}"#
        api.shared = try JSONDecoder().decode(SharedHomeSummary.self, from: Data(json.utf8))
        let model = makeModel()
        api.holdFetch = true
        let load = Task { await model.load() }
        defer { api.releaseFetch() }
        try await eventually { api.heldFetch != nil }
        _ = await model.add(url: "https://example.org/cal", fields: EvCalendarFields(label: "Work"))
        api.releaseFetch()
        await load.value
        #expect(model.subscriptions.count == 1)
        #expect(model.shared?.members == ["Sam"])
        #expect(model.ignoredLocations == api.ignored)
    }

    @Test("A stale load cannot overwrite an ignored place or lose unrelated subscriptions")
    func ignoreDuringLoad() async throws {
        api.subscriptions = [EvCalendarSettingsAPIStub.subscription()]
        let model = makeModel()
        api.holdFetch = true
        let load = Task { await model.load() }
        defer { api.releaseFetch() }
        try await eventually { api.heldFetch != nil }
        #expect(await model.addIgnoredPlace("Work"))
        api.releaseFetch()
        await load.value
        #expect(model.ignoredLocations == api.ignored)
        #expect(model.subscriptions == api.subscriptions)
    }

    @Test("An ignored place removal waits for the preceding addition to publish")
    func orderedPlaceChanges() async throws {
        let model = await loadedModel(with: [])
        api.holdPlace = true
        let add = Task { await model.addIgnoredPlace("Work") }
        defer { api.heldPlace?.resume() }
        try await eventually { api.heldPlace != nil }
        let remove = Task { await model.removeIgnoredPlace(1) }
        try await staysTrue { !api.calls.contains(.removePlace(1)) }
        api.heldPlace?.resume()
        api.heldPlace = nil
        _ = await add.value
        await remove.value
        #expect(model.ignoredLocations.isEmpty)
    }
}

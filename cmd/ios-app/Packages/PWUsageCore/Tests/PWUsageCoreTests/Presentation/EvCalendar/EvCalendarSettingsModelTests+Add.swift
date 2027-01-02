import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

extension EvCalendarSettingsModelTests {
    @Test("Add shows sync progress until the server responds, then refreshes trips")
    func addProgress() async throws {
        let api = EvCalendarSettingsAPIStub()
        var refresh: CheckedContinuation<Void, Never>?
        let model = EvCalendarSettingsModel(
            siteID: "site-1", api: api,
            refreshForecast: {
                await withCheckedContinuation { refresh = $0 }
            },
            syncForecast: { _ in true }, applyPlaceResult: { _ in }
        )
        let add = Task { await model.add(url: "https://example.org/calendar", fields: .init()) }
        do {
            defer { refresh?.resume() }
            try await eventually { refresh != nil }
            #expect(model.addProgress == .refreshingTrips)
            #expect(model.subscriptions.count == 1)
        }
        #expect(await add.value == nil)
        #expect(model.addProgress == nil)
    }

    @Test("An addition waits for Sync Now to finish reloading the list")
    func addDuringSync() async throws {
        let api = EvCalendarSettingsAPIStub()
        let model = makeModel(api: api)
        await model.load()
        api.holdFetch = true
        let sync = Task { await model.syncNow() }
        try await eventually { api.heldFetch != nil }
        let add = Task { await model.add(url: "https://example.org/calendar", fields: .init(label: "Work")) }
        do {
            defer { api.releaseFetch() }
            try await eventually { model.addProgress == .syncing }
            try await staysTrue { api.calls == [.fetch, .fetch] }
        }
        await sync.value
        let error = await add.value
        #expect(error == nil)
        #expect(model.subscriptions.map(\.label) == ["Work"])
    }
}

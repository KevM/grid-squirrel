import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Calendar rows follow the newest sync")
struct EvCalendarSyncStatusTests {
    @Test("A forecast's newer sync status replaces the loaded one, and an older one doesn't", arguments: [
        ("network", "ok"), ("ok", "network"), ("no_home_location", "ok")
    ])
    func adoptsNewerSyncStatus(loaded: String, synced: String) async {
        let early = "2026-12-12T15:30:00.000Z", late = "2026-12-12T15:31:00.000Z"
        let model = await makeModel([calendar(status: loaded, fetchedAt: early)])

        model.adoptSyncStatus(from: [calendar(label: "Old name", status: synced, fetchedAt: late)])
        #expect(model.subscriptions == [calendar(status: synced, fetchedAt: late)])
        #expect(model.needsHomeLocation() == false)

        model.adoptSyncStatus(from: [calendar(status: loaded, fetchedAt: early)])
        #expect(model.subscriptions == [calendar(status: synced, fetchedAt: late)])
    }

    @Test("A first sync fills in a pending calendar, and calendars the list doesn't have stay out")
    func adoptsFirstSync() async {
        let synced = calendar(status: "ok", fetchedAt: "2026-12-12T15:31:00.000Z")
        let model = await makeModel([calendar(status: nil, fetchedAt: nil)])
        model.adoptSyncStatus(from: [synced, EvCalendarSettingsAPIStub.subscription(id: "sub-2")])
        #expect(model.subscriptions == [synced])
    }

    private func calendar(label: String = "Family", status: String?, fetchedAt: String?) -> EvCalendarSubscription {
        EvCalendarSubscription(
            id: "sub-1", siteId: "site-1", label: label, urlHost: "p1-caldav.icloud.com",
            taggedOnly: false, maxRoundTripMiles: 400, lastFetchedAt: fetchedAt, lastStatus: status)
    }

    private func makeModel(_ subscriptions: [EvCalendarSubscription]) async -> EvCalendarSettingsModel {
        let api = EvCalendarSettingsAPIStub()
        api.subscriptions = subscriptions
        let model = EvCalendarSettingsModel(
            siteID: "site-1", api: api, refreshForecast: {}, syncForecast: { _ in true }, applyPlaceResult: { _ in })
        await model.load()
        return model
    }
}

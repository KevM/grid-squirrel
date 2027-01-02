import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct EvCalendarListTests {
    private final class Forecast: EvCalendarListForecast {
        var isCurrent = true
        var syncedSubscriptions: [EvCalendarSubscription] = []
        var requests: [[String]] = []

        func loadForecast(covering subscriptions: [EvCalendarSubscription]) async {
            requests.append(subscriptions.map(\.id))
        }
    }

    @Test func pullLoadsThenSyncsOnceThereAreSubscriptions() async {
        let api = EvCalendarSettingsAPIStub()
        api.subscriptions = [.init(id: "one", siteId: "site-1", label: "Family", urlHost: "example.com",
                                   taggedOnly: false, maxRoundTripMiles: 100)]
        var syncs = 0
        let model = EvCalendarSettingsModel(siteID: "site-1", api: api, refreshForecast: {}, syncForecast: { _ in
            syncs += 1
            return true
        }, applyPlaceResult: { _ in })
        let forecast = Forecast()
        await model.refreshList(using: forecast)
        #expect(syncs == 0)
        #expect(forecast.requests == [["one"]])
        await model.refreshList(using: forecast)
        #expect(syncs == 1)
        #expect(api.calls == [.fetch, .fetch])
        #expect(forecast.requests == [["one"]])
    }

    @Test func switchingHomesDuringLoadSkipsTheForecastRequest() async throws {
        let api = EvCalendarSettingsAPIStub()
        api.holdFetch = true
        let forecast = Forecast()
        let model = EvCalendarSettingsModel(
            siteID: "site-1", api: api, refreshForecast: {}, syncForecast: { _ in true },
            isCurrent: { forecast.isCurrent }, applyPlaceResult: { _ in })
        let task = Task { await model.loadList(using: forecast) }
        try await eventually { api.heldFetch != nil }
        forecast.isCurrent = false
        api.releaseFetch()
        await task.value
        #expect(forecast.requests.isEmpty)
    }
}

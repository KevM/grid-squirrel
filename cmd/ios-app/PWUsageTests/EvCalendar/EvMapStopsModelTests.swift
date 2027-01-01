import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("EV map stop requests")
struct EvMapStopsModelTests {
    @Test("A late response cannot overwrite a new plan even for the same home and trip keys")
    func resetDuringFetch() async throws {
        let model = EvMapStopsModel(now: Date.init)
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.holdMapStops = true
        let first = Task {
            await model.refresh(force: false, siteID: "site-1", api: api, isCurrent: { true }, plannedKeys: { ["a"] })
        }
        try await eventually { api.mapStopsArePending }
        model.reset()
        api.holdMapStops = false
        api.mapStops = .init(home: .init(latitude: 37, longitude: -122), stops: [])
        await model.refresh(force: false, siteID: "site-1", api: api, isCurrent: { true }, plannedKeys: { ["a"] })
        api.releaseMapStops()
        await first.value
        #expect(model.stops?.home == api.mapStops.home)
        #expect(api.mapStopsFetchCount == 2)
    }
}

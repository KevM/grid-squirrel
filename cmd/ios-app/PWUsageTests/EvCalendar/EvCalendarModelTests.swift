import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
struct EvCalendarModelTests {
    let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())

    @Test("A retained calendar cannot request data once its dashboard is gone")
    func detachedCalendar() async throws {
        var dashboard: DashboardCoordinator? = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        let calendar = try #require(dashboard?.evCalendar)
        weak let owner = dashboard
        dashboard = nil
        // Launch-cache reads can hold the dashboard until their first response.
        try await eventually { owner == nil }
        #expect(await calendar.refreshForecast() == false)
        #expect(api.fetchCount == 0)
    }
}

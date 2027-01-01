import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("EV Calendar session integration")
struct EvCalendarModelTests {
    let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())

    private func makeCalendar() -> EvCalendarModel {
        let calendar = EvCalendarModel(
            siteID: "site-1", accountScopeID: "account", generation: 0, api: api,
            now: Date.init, hasAccess: { true })
        calendar.reminders.scheduler = nil
        calendar.store = EvPlanFixtures.makeStore()
        calendar.restorePlan()
        return calendar
    }

    @Test("A new home can load its calendars before the previous home's sync responds")
    func switchDuringReload() async throws {
        let calendar = makeCalendar()
        api.holdForecast = true
        let old = Task { await calendar.syncLinkedCalendars() }
        defer { api.releaseForecast() }
        try await eventually { api.forecastIsPending }

        calendar.sessionChanged(siteID: "site-2", generation: 1)
        api.holdForecast = false
        let subscription = EvCalendarSettingsAPIStub.subscription()
        api.forecast = EvPlanFixtures.forecast(siteID: "site-2", subscriptions: [subscription])
        let current = Task { await calendar.loadForecast(covering: [subscription]) }
        try await eventually { calendar.covers(subscriptionID: subscription.id) }
        api.releaseForecast()
        await current.value
        #expect(await old.value == false)
        #expect(calendar.forecast.live?.siteId == "site-2")
        #expect(api.tripsFetchCount == 0)
    }

    @Test("Returning to the same home preserves the offline plan but invalidates the old editor")
    func renewedSession() async {
        let calendar = makeCalendar()
        let editor = calendar.makeSettingsModel(siteID: "site-1", generation: 0)
        await calendar.refreshForecast()
        calendar.sessionChanged(siteID: "site-1", generation: 1)
        #expect(calendar.displayedForecast == api.forecast)
        #expect(!editor.canSync)
        await editor.syncNow()
        #expect(api.forcedSyncCount == 0)
        #expect(calendar.makeSettingsModel(siteID: "site-1", generation: 1).canSync)
    }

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

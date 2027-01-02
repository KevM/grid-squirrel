import Foundation
import PWUsageCore
@testable import PWUsageHistory
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("EV Calendar session integration")
struct EvCalendarSessionTests {
    let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())

    private func makeCalendar() -> CalendarUnderTest {
        EvPlanFixtures.calendar(api, now: Date.init)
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

    @Test func settingsRequireVerifiedAccessToTheSelectedHome() {
        let calendar = makeCalendar()
        #expect(calendar.verifiedGeneration(for: "site-1") == 0)
        #expect(calendar.verifiedGeneration(for: "site-2") == nil)
        calendar.sessionChanged(siteID: "site-1", generation: 2)
        #expect(calendar.verifiedGeneration(for: "site-1") == 2)
        let offline = EvPlanFixtures.calendar(api, now: Date.init, hasAccess: { false })
        #expect(offline.verifiedGeneration(for: "site-1") == nil)
    }

    @Test func staleDistancesClearRemindersAndPreventOfflineRestore() async {
        let calendar = makeCalendar()
        await calendar.refreshForecast()
        #expect(calendar.reminders.synced == ["site-1"])
        await calendar.applyForecast(EvPlanFixtures.forecast(hasStaleTripEstimates: true))
        #expect(calendar.reminders.cleared == ["site-1"])
        let reopened = EvPlanFixtures.calendar(api, store: calendar.store, now: Date.init)
        #expect(reopened.awaitingLocationForecast)
        #expect(reopened.displayedForecast == nil)
        #expect(reopened.reminders.cleared == ["site-1"])
        reopened.signOut()
        #expect(reopened.reminders.signedOut)
    }
}

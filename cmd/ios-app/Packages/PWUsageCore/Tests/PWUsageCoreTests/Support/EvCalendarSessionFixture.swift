import Foundation
import PWUsageCore
@testable import PWUsageHistory
@testable import PWUsagePresentation
import Testing

extension EvPlanStore: ChargeReminderStorage {}

@MainActor
final class CalendarReminderSpy: EvCalendarReminders {
    var cleared: [String] = []
    var synced: [String] = []
    var signedOut = false

    func enable() async {}
    func sync(siteID: String, state _: EvForecastState, scope _: SolarForecastSiteScope?,
              store _: EvPlanStore, now _: Date) async {
        synced.append(siteID)
    }
    func clearPending(for siteID: String) -> Task<Void, Never>? {
        cleared.append(siteID)
        return nil
    }
    func signOut() { signedOut = true }
}

typealias CalendarUnderTest = EvCalendarSession<CalendarReminderSpy>

extension EvPlanFixtures {
    @MainActor
    static func calendar(_ api: (any EvCalendarAPI)?, store: EvPlanStore = makeStore(),
                         now: @escaping () -> Date, hasAccess: @escaping @MainActor () -> Bool = { true })
        -> CalendarUnderTest {
        let calendar = CalendarUnderTest(
            siteID: "site-1", accountScopeID: "account", generation: 0, api: api,
            store: store, reminders: CalendarReminderSpy(), now: now, hasAccess: hasAccess)
        calendar.restorePlan()
        return calendar
    }
}

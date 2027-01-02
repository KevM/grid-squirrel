import Foundation
@testable import PWUsage
import Testing

@MainActor
@Suite("The session a trips screen opened under")
struct EvTripsSessionTests {
    @Test("Current until sign-out, a home switch or a new sign-in")
    func current() {
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: NoCalendarAPI(), accountScopeID: "account", now: { Date() }, timerInterval: nil)
        let generation = coordinator.siteGeneration
        #expect(coordinator.evCalendar.isCurrent(siteID: "site-1", generation: generation))
        #expect(!coordinator.evCalendar.isCurrent(siteID: "site-2", generation: generation))
        #expect(!coordinator.evCalendar.isCurrent(siteID: "site-1", generation: generation + 1))
        coordinator.requiresSignIn = true
        #expect(!coordinator.evCalendar.isCurrent(siteID: "site-1", generation: generation))
    }
}

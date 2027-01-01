import Foundation
@testable import PWUsage
import PWUsageCore
import Testing
import UserNotifications

@MainActor
@Suite("Charging notification permission on returning to the app")
struct ChargingNotificationForegroundTests {
    @Test("The Smart Shift bell notices a permission changed in iOS Settings")
    func permissionChangedElsewhere() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(siteID: "site-a"))
        let coordinator = DashboardCoordinator(siteID: "site-a", api: api, timerInterval: nil)
        let center = SpyNotificationCenter()
        coordinator.evCalendar.reminders.scheduler = EvChargeNotificationScheduler(center: center)
        await coordinator.evCalendar.syncReminders()
        #expect(coordinator.evCalendar.reminders.status == .authorized)

        defer { coordinator.scenePhaseChanged(isActive: false) }
        // Each return must see a different status, so a late answer from the one before can't pass for it.
        for status in [UNAuthorizationStatus.denied, .authorized] {
            center.status = status
            coordinator.scenePhaseChanged(isActive: true)
            try await eventually { coordinator.evCalendar.reminders.status == status }
            coordinator.scenePhaseChanged(isActive: false)
        }
    }
}

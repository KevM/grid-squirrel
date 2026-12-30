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
        coordinator.evChargeNotificationScheduler = EvChargeNotificationScheduler(center: center)
        await coordinator.syncEvNotificationsIfNeeded()
        #expect(coordinator.evNotificationStatus == .authorized)

        coordinator.scenePhaseChanged(isActive: true)
        coordinator.scenePhaseChanged(isActive: false)
        try await eventually { coordinator.evNotificationStatus == .authorized }
        center.status = .denied
        coordinator.scenePhaseChanged(isActive: true)
        defer { coordinator.scenePhaseChanged(isActive: false) }
        try await eventually { coordinator.evNotificationStatus == .denied }
    }
}

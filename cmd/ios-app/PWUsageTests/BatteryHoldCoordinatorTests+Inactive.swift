import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension BatteryHoldCoordinatorTests {
    @Test("Leaving the app keeps the sheet's rows in place", arguments: [true, false])
    func inactiveKeepsPresentation(active: Bool) async throws {
        let api = BatteryHoldAPISpy()
        if active { api.response = .init(hold: try Self.hold(), notice: nil) }
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.refreshBatteryHold()
        coordinator.scenePhaseChanged(isActive: false)
        #expect(coordinator.batteryHold.statusIsCurrent(at: .now))
        #expect(BatteryHoldPresentation.controlsAvailable(state: coordinator.batteryHold, at: .now))
        #expect(!BatteryHoldPresentation.needsRetry(coordinator.batteryHold, charge: 55, at: .now))
    }

    @Test("Returning rechecks recent status before any command is sent")
    func returnRechecksStatus() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.refreshBatteryHold()
        coordinator.scenePhaseChanged(isActive: false)

        var notices = 0
        await coordinator.sendBatteryHoldCommand(.restore(expectedHoldID: 1)) { notices += 1 }
        #expect(notices == 1)
        #expect(api.commands.isEmpty)

        await coordinator.refreshBatteryHold(force: false)
        #expect(api.readCount == 2)
        await coordinator.refreshBatteryHold(force: false)
        #expect(api.readCount == 2)
        await coordinator.sendBatteryHoldCommand(.restore(expectedHoldID: 1)) { notices += 1 }
        #expect(notices == 1)
        #expect(api.commands == [.restore(expectedHoldID: 1)])
    }

    @Test("Leaving while access is being verified stops the command")
    func inactiveDuringVerification() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.refreshBatteryHold()
        coordinator.verifyCommandAccess = { _ in coordinator.scenePhaseChanged(isActive: false) }
        await coordinator.sendBatteryHoldCommand(.restore(expectedHoldID: 1))
        #expect(api.commands.isEmpty)
        #expect(!coordinator.batteryHold.isSubmitting)
    }

    @Test("A failed recheck on return shows the status as unconfirmed")
    func failedReturnCheck() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.refreshBatteryHold()
        coordinator.scenePhaseChanged(isActive: false)
        api.error = URLError(.notConnectedToInternet)
        await coordinator.refreshBatteryHold(force: false)
        #expect(!coordinator.batteryHold.statusIsCurrent(at: .now))
        #expect(BatteryHoldPresentation.needsRetry(coordinator.batteryHold, charge: 55, at: .now))
    }
}

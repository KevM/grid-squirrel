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
        await coordinator.batteryHoldModel.refresh()
        coordinator.scenePhaseChanged(isActive: false)
        #expect(coordinator.batteryHold.statusIsCurrent(at: .now))
        #expect(BatteryHoldPresentation.controlsAvailable(state: coordinator.batteryHold, at: .now))
        #expect(!BatteryHoldPresentation.needsRetry(coordinator.batteryHold, charge: 55, at: .now))
    }

    @Test("A queued recheck does not follow a switch to another home")
    func recheckStaysWithItsSite() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        coordinator.verifyCommandAccess = { _ in
            coordinator.scenePhaseChanged(isActive: false)
            coordinator.scenePhaseChanged(isActive: true)
        }
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1))
        coordinator.selectSite("site-2")
        try await staysTrue { api.readCount == 1 }
        #expect(coordinator.batteryHold.response == nil)
    }
}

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

    @Test("Returning rechecks recent status before any command is sent")
    func returnRechecksStatus() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        coordinator.scenePhaseChanged(isActive: false)

        var notices = 0
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1)) { notices += 1 }
        #expect(notices == 1)
        #expect(api.commands.isEmpty)
        // The blocked tap runs the check it reports, even if nothing else is polling this window.
        #expect(api.readCount == 2)
        #expect(!coordinator.batteryHold.needsRecheck)

        await coordinator.batteryHoldModel.refresh(force: false)
        #expect(api.readCount == 2)
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1)) { notices += 1 }
        #expect(notices == 1)
        #expect(api.commands == [.restore(expectedHoldID: 1)])
    }

    @Test("A command interrupted during verification says so, then rechecks right away")
    func inactiveDuringVerification() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        coordinator.verifyCommandAccess = { _ in
            coordinator.scenePhaseChanged(isActive: false)
            coordinator.scenePhaseChanged(isActive: true)
            // The sheet's own check on return is skipped while the command is pending.
            await coordinator.batteryHoldModel.refresh()
        }
        var notices = 0
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1)) { notices += 1 }
        #expect(notices == 1)
        #expect(api.commands.isEmpty)
        try await eventually { !coordinator.batteryHold.needsRecheck }
        #expect(api.readCount == 2)
        #expect(BatteryHoldPresentation.canControl(state: coordinator.batteryHold, at: .now))
    }

    @Test("Leaving during a rejected command keeps the reason on screen")
    func inactiveKeepsCommandFailure() async throws {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.pauseCommand = true
        let command = Task { await coordinator.batteryHoldModel.send(.park(.init(mode: .auto))) }
        await api.waitForCommand()
        coordinator.scenePhaseChanged(isActive: false)
        coordinator.scenePhaseChanged(isActive: true)
        api.error = PWUsageAPIError.requestRejected(statusCode: 503, message: "battery_saver_starts_paused")
        // Any read this triggers waits, then succeeds, which would clear the reason.
        api.pauseRead = true
        api.resume()
        await command.value
        try await staysTrue { api.readCount == 1 }
        api.error = nil
        api.pauseRead = false
        api.resume()
        try await staysTrue { coordinator.batteryHold.failure == .startsPaused }
        #expect(coordinator.batteryHold.needsRecheck)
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

    @Test("A read from before leaving cannot confirm status on return", arguments: [true, false])
    func earlierReadDoesNotConfirm(returnsFirst: Bool) async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.batteryHoldModel.refresh()
        api.pauseRead = true
        let earlier = Task { await coordinator.batteryHoldModel.refresh() }
        await api.waitForCommand()
        coordinator.scenePhaseChanged(isActive: false)
        if returnsFirst { coordinator.scenePhaseChanged(isActive: true) }
        api.resume()
        await earlier.value
        // Hold the recheck open, so only the earlier read has finished.
        if returnsFirst { await api.waitForCommand() }
        #expect(coordinator.batteryHold.needsRecheck)
        #expect(!BatteryHoldPresentation.isConfirmed(coordinator.batteryHold, at: .now))
        api.pauseRead = false
        if returnsFirst {
            var notices = 0
            await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1)) { notices += 1 }
            #expect(notices == 1)
            #expect(api.commands.isEmpty)
            api.resume()
            try await eventually { !coordinator.batteryHold.needsRecheck }
        } else {
            try await staysTrue { api.readCount == 2 }
            await coordinator.batteryHoldModel.refresh(force: false)
        }
        #expect(api.readCount == 3)
        #expect(BatteryHoldPresentation.isConfirmed(coordinator.batteryHold, at: .now))
    }

    @Test("The read after a command cannot confirm status if the app was left during it")
    func reconciliationDoesNotConfirm() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.scenePhaseChanged(isActive: true)
        await coordinator.batteryHoldModel.refresh()
        api.pauseRead = true
        let command = Task { await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1)) }
        await api.waitForCommand()
        #expect(api.commands.count == 1)
        coordinator.scenePhaseChanged(isActive: false)
        coordinator.scenePhaseChanged(isActive: true)
        api.resume()
        await command.value
        await api.waitForCommand()
        #expect(coordinator.batteryHold.needsRecheck)
        api.pauseRead = false
        api.resume()
        try await eventually { !coordinator.batteryHold.needsRecheck }
        #expect(api.readCount == 3)
        #expect(api.commands.count == 1)
    }

    @Test("A failed recheck on return shows the status as unconfirmed")
    func failedReturnCheck() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try Self.hold(), notice: nil)
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        coordinator.scenePhaseChanged(isActive: false)
        api.error = URLError(.notConnectedToInternet)
        await coordinator.batteryHoldModel.refresh(force: false)
        #expect(!coordinator.batteryHold.statusIsCurrent(at: .now))
        #expect(BatteryHoldPresentation.needsRetry(coordinator.batteryHold, charge: 55, at: .now))
        var notices = 0
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1)) { notices += 1 }
        #expect(notices == 0)
        #expect(api.commands.isEmpty)
    }
}

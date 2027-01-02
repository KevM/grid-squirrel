import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension BatteryHoldCoordinatorTests {
    @Test("A failed interrupted send and failed recovery read allow a status retry only", arguments: [true, false])
    func interruptedFailure(reconnectFirst: Bool) async throws {
        let api = BatteryHoldAPISpy()
        let observer = ConfirmationRecorder()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.batteryHoldActivityObserver = observer
        await coordinator.batteryHoldModel.refresh()
        api.pauseCommand = true
        let pending = Task { await coordinator.batteryHoldModel.send(.park(.init(mode: .auto))) }
        await api.waitForCommand()
        coordinator.launchSiteCheckFailed()
        #expect(coordinator.batteryHold.awaitingInterruptedCommand)
        #expect(!coordinator.batteryHold.canReadSetupReserve)
        if reconnectFirst {
            coordinator.authenticationRestored()
            await coordinator.batteryHoldModel.refresh()
            #expect(api.readCount == 1)
            #expect(!coordinator.batteryHold.isCurrent)
        }
        api.error = URLError(.networkConnectionLost)
        api.resume()
        await pending.value
        if !reconnectFirst { coordinator.authenticationRestored() }
        try await eventually { api.readCount == 2 && !coordinator.batteryHold.isRefreshing }
        #expect(!coordinator.batteryHold.isCurrent)
        #expect(coordinator.batteryHold.recovery == .refresh)
        #expect(!coordinator.batteryHold.awaitingInterruptedCommand)
        #expect(!coordinator.batteryHold.canReadSetupReserve)
        #expect(observer.events == ["refreshed:nil"])
        api.error = nil
        api.pauseCommand = false
        await coordinator.batteryHoldModel.send(.park(.init(mode: .auto)))
        await coordinator.batteryHoldModel.refresh()
        #expect(coordinator.batteryHold.isCurrent)
        #expect(coordinator.batteryHold.recovery == nil)
        #expect(observer.events == ["refreshed:nil", "refreshed:nil"])
        #expect(api.commands.count == 1)
    }

    @Test("Only a confirmed restore reports a manual stop", arguments: [true, false], [true, false])
    func interruptedRestore(reconnectFirst: Bool, restored: Bool) async throws {
        let api = BatteryHoldAPISpy()
        let observer = ConfirmationRecorder()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.batteryHoldActivityObserver = observer
        let hold = try Self.hold()
        api.response = .init(hold: hold, notice: nil)
        await coordinator.batteryHoldModel.refresh()
        api.pauseCommand = true
        api.commandResult = .init(
            status: restored ? .succeeded : .reserveChanged, hold: nil, current: restored ? nil : 45
        )
        let pending = Task { await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1)) }
        await api.waitForCommand()
        coordinator.launchSiteCheckFailed()
        if reconnectFirst { coordinator.authenticationRestored() }
        api.response = .init(hold: nil, notice: nil)
        api.resume()
        await pending.value
        if !reconnectFirst { coordinator.authenticationRestored() }
        try await eventually { coordinator.batteryHold.isCurrent }
        let stops = restored ? ["stopped:\(hold.id)"] : []
        #expect(observer.events == ["refreshed:\(hold.id)"] + stops + ["refreshed:nil"])
        #expect(api.commands == [.restore(expectedHoldID: 1)])
    }

    @Test("Path loss during the follow-up read refreshes status without repeating the stop")
    func interruptedStatusRead() async throws {
        let api = BatteryHoldAPISpy()
        let observer = ConfirmationRecorder()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        coordinator.batteryHoldActivityObserver = observer
        let hold = try Self.hold()
        api.response = .init(hold: hold, notice: nil)
        await coordinator.batteryHoldModel.refresh()
        api.pauseRead = true
        api.response = .init(hold: nil, notice: nil)
        let pending = Task { await coordinator.batteryHoldModel.send(.restore(expectedHoldID: 1)) }
        await api.waitForCommand()
        coordinator.launchSiteCheckFailed()
        api.pauseRead = false
        api.resume()
        await pending.value
        #expect(!coordinator.batteryHold.isCurrent)
        coordinator.authenticationRestored()
        try await eventually { coordinator.batteryHold.isCurrent }
        #expect(observer.events == ["refreshed:\(hold.id)", "stopped:\(hold.id)", "refreshed:nil"])
        #expect(api.commands == [.restore(expectedHoldID: 1)])
        #expect(api.readCount == 3)
    }
}

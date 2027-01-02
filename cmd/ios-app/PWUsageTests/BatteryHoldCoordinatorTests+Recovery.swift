import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension BatteryHoldCoordinatorTests {
    private static func replacementHold() throws -> BatteryHold {
        let json = BatteryHoldFixture.holdJSON.replacingOccurrences(of: #""id":1"#, with: #""id":2"#)
        return try MobileContractDecoder.make().decode(BatteryHold.self, from: Data(json.utf8))
    }

    @Test("A rejected restore needs fresh status and never retries against another hold", arguments: [true, false])
    func restoreConflict(replaced: Bool) async throws {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        let hold = try Self.hold()
        api.response = .init(hold: hold, notice: nil)
        await coordinator.batteryHoldModel.refresh()
        api.error = PWUsageAPIError.requestRejected(statusCode: 409, message: "no_active_hold")
        let command = BatteryHoldCommand.restore(expectedHoldID: hold.id)
        await coordinator.batteryHoldModel.send(command)
        #expect(!coordinator.batteryHold.isCurrent)
        #expect(coordinator.batteryHold.failure?.message == "Refresh to see whether Battery Saver is on or off.")
        api.error = nil
        let replacement = try Self.replacementHold()
        api.response = .init(hold: replaced ? replacement : nil, notice: nil)
        await coordinator.batteryHoldModel.refresh()
        #expect(coordinator.batteryHold.isCurrent)
        #expect(coordinator.batteryHold.failure == nil)
        #expect(coordinator.batteryHold.response?.hold?.id == (replaced ? 2 : nil))
        #expect(api.commands == [command])
    }

    @Test("A replacement hold invalidates confirmation before or during access verification", arguments: [true, false])
    func replacedHold(beforeVerification: Bool) async throws {
        let api = BatteryHoldAPISpy()
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        let hold = try Self.hold()
        api.response = .init(hold: hold, notice: nil)
        await coordinator.batteryHoldModel.refresh()
        let replacement = try Self.replacementHold()
        let updated = BatteryHoldResponse(hold: replacement, notice: nil)
        if beforeVerification {
            coordinator.batteryHoldModel.state.response = updated
        } else {
            coordinator.verifyCommandAccess = { _ in coordinator.batteryHoldModel.state.response = updated }
        }
        await coordinator.batteryHoldModel.send(.restore(expectedHoldID: hold.id))
        #expect(api.commands.isEmpty)
        #expect(coordinator.batteryHold.response?.hold?.id == 2)
        #expect(!coordinator.batteryHold.isBusy)
    }

    @Test("Taps during a status check give feedback without queuing a command", arguments: [true, false])
    func commandDuringRefresh(restoring: Bool) async throws {
        let api = BatteryHoldAPISpy()
        if restoring { api.response = .init(hold: try Self.hold(), notice: nil) }
        let coordinator = DashboardCoordinator(siteID: "site-1", api: api, timerInterval: nil)
        await coordinator.batteryHoldModel.refresh()
        api.pauseRead = true
        let pending = Task { await coordinator.batteryHoldModel.refresh() }
        await api.waitForCommand()
        let command: BatteryHoldCommand = restoring ? .restore(expectedHoldID: 1) : .park(.init(mode: .auto))
        var notices = 0
        await coordinator.batteryHoldModel.send(command) { notices += 1 }
        #expect(notices == 1)
        #expect(api.commands.isEmpty)
        api.pauseRead = false
        api.resume()
        await pending.value
        #expect(api.commands.isEmpty)
        let hold = restoring ? nil : try Self.hold()
        api.commandResult = .init(status: .succeeded, hold: hold, current: nil)
        api.response = .init(hold: hold, notice: nil)
        await coordinator.batteryHoldModel.send(command) { notices += 1 }
        #expect(api.commands == [command])
        #expect(notices == 1)
    }

    @Test("Recovery hides setup until confirmation and offers retry only after the read", arguments: [nil, 55.0])
    func recoveryPresentation(charge: Double?) {
        var state = BatteryHoldState()
        state.response = .init(hold: nil, notice: nil)
        state.recovery = .sending(generation: 1)
        #expect(state.awaitingInterruptedCommand)
        #expect(!BatteryHoldPresentation.showsSetup(state))
        #expect(!BatteryHoldPresentation.needsRetry(state, charge: charge, at: .now))
        for recovery in [BatteryHoldState.Recovery.started(1), .stopped(1), .refresh] {
            state.recovery = recovery
            state.isRefreshing = true
            #expect(!state.canReadSetupReserve)
            #expect(!BatteryHoldPresentation.showsSetup(state))
            #expect(BatteryHoldPresentation.showsProgress(state))
            #expect(!BatteryHoldPresentation.needsRetry(state, charge: charge, at: .now))
            state.isRefreshing = false
            #expect(BatteryHoldPresentation.needsRetry(state, charge: charge, at: .now))
        }
        state.recovery = nil
        state.isCurrent = true
        state.fetchedAt = .now
        #expect(state.canReadSetupReserve)
        #expect(BatteryHoldPresentation.showsSetup(state))
        #expect(BatteryHoldPresentation.needsRetry(state, charge: charge, at: .now) == (charge == nil))
    }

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

import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

extension BatteryHoldModelTests {
    @Test("Returning rechecks recent status before any command is sent")
    func returnRechecksStatus() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        let session = Session(api: api)
        await session.model.refresh()
        session.leave()

        var notices = 0
        await session.model.send(.restore(expectedHoldID: 1)) { notices += 1 }
        #expect(notices == 1)
        #expect(api.commands.isEmpty)
        // The blocked tap runs the check it reports, even if nothing else is polling this window.
        #expect(api.readCount == 2)
        #expect(!session.model.state.needsRecheck)

        await session.model.refresh(force: false)
        #expect(api.readCount == 2)
        await session.model.send(.restore(expectedHoldID: 1)) { notices += 1 }
        #expect(notices == 1)
        #expect(api.commands == [.restore(expectedHoldID: 1)])
    }

    @Test("A command interrupted during verification says so, then rechecks right away")
    func inactiveDuringVerification() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        let session = Session(api: api)
        await session.model.refresh()
        session.verifyCommandAccess = { [unowned session] _ in
            session.leave()
            session.sceneIsActive = true
            // The sheet's own check on return is skipped while the command is pending.
            await session.model.refresh()
        }
        var notices = 0
        await session.model.send(.restore(expectedHoldID: 1)) { notices += 1 }
        #expect(notices == 1)
        #expect(api.commands.isEmpty)
        try await eventually { !session.model.state.needsRecheck }
        #expect(api.readCount == 2)
        #expect(BatteryHoldPresentation.canControl(state: session.model.state, at: .now))
    }

    @Test("Leaving during a rejected command keeps the reason on screen")
    func inactiveKeepsCommandFailure() async throws {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        await session.model.refresh()
        api.pauseCommand = true
        let command = Task { await session.model.send(.park(.init(mode: .auto))) }
        await api.waitForCommand()
        session.leave()
        session.sceneIsActive = true
        api.error = PWUsageAPIError.requestRejected(statusCode: 503, message: "battery_saver_starts_paused")
        // Any read this triggers waits, then succeeds, which would clear the reason.
        api.pauseRead = true
        api.resume()
        await command.value
        try await staysTrue { api.readCount == 1 }
        api.error = nil
        api.pauseRead = false
        api.resume()
        try await staysTrue { session.model.state.failure == .startsPaused }
        #expect(session.model.state.needsRecheck)
    }

    @Test("A read from before leaving cannot confirm status on return", arguments: [true, false])
    func earlierReadDoesNotConfirm(returnsFirst: Bool) async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        let session = Session(api: api)
        session.sceneIsActive = true
        await session.model.refresh()
        api.pauseRead = true
        let earlier = Task { await session.model.refresh() }
        await api.waitForCommand()
        session.leave()
        if returnsFirst { session.sceneIsActive = true }
        api.resume()
        await earlier.value
        // Hold the recheck open, so only the earlier read has finished.
        if returnsFirst { await api.waitForCommand() }
        #expect(session.model.state.needsRecheck)
        #expect(!BatteryHoldPresentation.isConfirmed(session.model.state, at: .now))
        api.pauseRead = false
        if returnsFirst {
            var notices = 0
            await session.model.send(.restore(expectedHoldID: 1)) { notices += 1 }
            #expect(notices == 1)
            #expect(api.commands.isEmpty)
            api.resume()
            try await eventually { !session.model.state.needsRecheck }
        } else {
            try await staysTrue { api.readCount == 2 }
            await session.model.refresh(force: false)
        }
        #expect(api.readCount == 3)
        #expect(BatteryHoldPresentation.isConfirmed(session.model.state, at: .now))
    }

    @Test("The read after a command cannot confirm status if the app was left during it")
    func reconciliationDoesNotConfirm() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        let session = Session(api: api)
        session.sceneIsActive = true
        await session.model.refresh()
        api.pauseRead = true
        let command = Task { await session.model.send(.restore(expectedHoldID: 1)) }
        await api.waitForCommand()
        #expect(api.commands.count == 1)
        session.leave()
        session.sceneIsActive = true
        api.resume()
        await command.value
        await api.waitForCommand()
        #expect(session.model.state.needsRecheck)
        api.pauseRead = false
        api.resume()
        try await eventually { !session.model.state.needsRecheck }
        #expect(api.readCount == 3)
        #expect(api.commands.count == 1)
    }

    @Test("A failed recheck on return shows the status as unconfirmed")
    func failedReturnCheck() async throws {
        let api = BatteryHoldAPISpy()
        api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil)
        let session = Session(api: api)
        await session.model.refresh()
        session.leave()
        api.error = URLError(.notConnectedToInternet)
        await session.model.refresh(force: false)
        #expect(!session.model.state.statusIsCurrent(at: .now))
        #expect(BatteryHoldPresentation.needsRetry(session.model.state, charge: 55, at: .now))
        var notices = 0
        await session.model.send(.restore(expectedHoldID: 1)) { notices += 1 }
        #expect(notices == 0)
        #expect(api.commands.isEmpty)
    }
}

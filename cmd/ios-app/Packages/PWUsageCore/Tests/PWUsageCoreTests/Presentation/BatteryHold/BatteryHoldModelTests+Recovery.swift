import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

extension BatteryHoldModelTests {
    private static func replacementHold() throws -> BatteryHold {
        let json = BatteryHoldFixture.holdJSON.replacingOccurrences(of: #""id":1"#, with: #""id":2"#)
        return try MobileContractDecoder.make().decode(BatteryHold.self, from: Data(json.utf8))
    }

    @Test("A rejected restore needs fresh status and never retries against another hold", arguments: [true, false])
    func restoreConflict(replaced: Bool) async throws {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        let hold = try BatteryHoldFixture.hold()
        api.response = .init(hold: hold, notice: nil)
        await session.model.refresh()
        api.error = PWUsageAPIError.requestRejected(statusCode: 409, message: "no_active_hold")
        let command = BatteryHoldCommand.restore(expectedHoldID: hold.id)
        await session.model.send(command)
        #expect(!session.model.state.isCurrent)
        #expect(session.model.state.failure?.message == "Refresh to see whether Battery Saver is on or off.")
        api.error = nil
        let replacement = try Self.replacementHold()
        api.response = .init(hold: replaced ? replacement : nil, notice: nil)
        await session.model.refresh()
        #expect(session.model.state.isCurrent)
        #expect(session.model.state.failure == nil)
        #expect(session.model.state.response?.hold?.id == (replaced ? 2 : nil))
        #expect(api.commands == [command])
    }

    @Test("A replacement hold invalidates confirmation before or during access verification", arguments: [true, false])
    func replacedHold(beforeVerification: Bool) async throws {
        let api = BatteryHoldAPISpy()
        let session = Session(api: api)
        let hold = try BatteryHoldFixture.hold()
        api.response = .init(hold: hold, notice: nil)
        await session.model.refresh()
        let replacement = try Self.replacementHold()
        let updated = BatteryHoldResponse(hold: replacement, notice: nil)
        if beforeVerification {
            session.model.state.response = updated
        } else {
            session.verifyCommandAccess = { [weak session] _ in session?.model.state.response = updated }
        }
        await session.model.send(.restore(expectedHoldID: hold.id))
        #expect(api.commands.isEmpty)
        #expect(session.model.state.response?.hold?.id == 2)
        #expect(!session.model.state.isBusy)
    }

    @Test("Taps during a status check give feedback without queuing a command", arguments: [true, false])
    func commandDuringRefresh(restoring: Bool) async throws {
        let api = BatteryHoldAPISpy()
        if restoring { api.response = .init(hold: try BatteryHoldFixture.hold(), notice: nil) }
        let session = Session(api: api)
        await session.model.refresh()
        api.pauseRead = true
        let pending = Task { await session.model.refresh() }
        await api.waitForCommand()
        let command: BatteryHoldCommand = restoring ? .restore(expectedHoldID: 1) : .park(.init(mode: .auto))
        var notices = 0
        await session.model.send(command) { notices += 1 }
        #expect(notices == 1)
        #expect(api.commands.isEmpty)
        api.pauseRead = false
        api.resume()
        await pending.value
        #expect(api.commands.isEmpty)
        let hold = restoring ? nil : try BatteryHoldFixture.hold()
        api.commandResult = .init(status: .succeeded, hold: hold, current: nil)
        api.response = .init(hold: hold, notice: nil)
        await session.model.send(command) { notices += 1 }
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
}

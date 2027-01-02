import Foundation
import PWUsageCore
import Testing
#if SWIFT_PACKAGE
    @testable import PWUsagePresentation
#else
    @testable import PWUsage
#endif

@MainActor
final class BatteryHoldAPISpy: MobileBatteryHoldDataAPI, BatteryReserveReadingAPI {
    var reserveReads = 0

    func fetchBatteryReserve(siteID: String) async throws -> BatteryReserveReading {
        reserveReads += 1
        if pauseRead { await pause() }
        if let error { throw error }
        return .init(siteID: siteID, reserve: 20, checkedAt: .now)
    }

    var response = BatteryHoldResponse(hold: nil, notice: nil)
    var commandResult = BatteryHoldCommandResult(status: .succeeded, hold: nil, current: nil)
    var error: (any Error)?
    var commands: [BatteryHoldCommand] = []
    var readCount = 0
    var pauseCommand = false
    var pauseRead = false
    private var continuation: CheckedContinuation<Void, Never>?
    private var started: CheckedContinuation<Void, Never>?

    func fetchBatteryHold(siteID: String) async throws -> BatteryHoldResponse {
        readCount += 1
        if pauseRead { await pause() }
        if let error { throw error }
        return response
    }
    func sendBatteryHoldCommand(siteID: String, command: BatteryHoldCommand) async throws -> BatteryHoldCommandResult {
        commands.append(command)
        if pauseCommand { await pause() }
        if let error { throw error }
        return commandResult
    }
    private func pause() async {
        await withCheckedContinuation { continuation in
            self.continuation = continuation
            started?.resume()
            started = nil
        }
    }
    func waitForCommand() async {
        guard continuation == nil else { return }
        await withCheckedContinuation { started = $0 }
    }
    func resume() { continuation?.resume(); continuation = nil }
}

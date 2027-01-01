import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Battery Saver command transitions")
struct BatteryHoldTransitionTests {
    @Test("Restore requires the original hold and a current snapshot")
    func restore() throws {
        let hold = try BatteryHoldCoordinatorTests.hold()
        var state = BatteryHoldState()
        let now = Date()
        state.confirm(.init(hold: hold, notice: nil), asOf: 0, at: now)
        let command = BatteryHoldCommand.restore(expectedHoldID: hold.id)
        #expect(state.permits(command, at: now.addingTimeInterval(120)))
        #expect(!state.permits(command, at: now.addingTimeInterval(121)))
        #expect(!state.permits(.restore(expectedHoldID: hold.id + 1), at: now))
        let event = state.accept(.init(status: .reserveChanged, hold: nil, current: 45),
                                 command: command, previousHoldID: hold.id)
        #expect(event == nil)
        #expect(!state.isCurrent)
        #expect(state.response?.hold == nil)
    }

    @Test("Only a matching interrupted start produces a single confirmation", arguments: [true, false])
    func interrupted(matches: Bool) throws {
        let hold = try BatteryHoldCoordinatorTests.hold()
        var state = BatteryHoldState()
        state.recovery = .started(matches ? hold.id : hold.id + 1)
        state.requiresReserveChoice = true
        let response = BatteryHoldResponse(hold: hold, notice: nil)
        let event = state.reconcile(response)
        if case .started(let active) = event {
            #expect(matches && active.id == hold.id)
        } else {
            #expect(!matches)
        }
        #expect(state.requiresReserveChoice == !matches)
        #expect(state.reconcile(response) == nil)
    }

    @Test("Reads preserve permission and choice failures", arguments: ["needs_reauth", "needs_choice"])
    func rejection(reason: String) {
        var state = BatteryHoldState()
        let action = state.reject(PWUsageAPIError.requestRejected(statusCode: 403, message: reason))
        #expect(action == (reason == "needs_reauth" ? .reconnect(commandPermission: true) : nil))
        _ = state.reconcile(.init(hold: nil, notice: nil))
        #expect(state.failure == (reason == "needs_reauth" ? .needsReauthentication : .needsChoice))
    }
}

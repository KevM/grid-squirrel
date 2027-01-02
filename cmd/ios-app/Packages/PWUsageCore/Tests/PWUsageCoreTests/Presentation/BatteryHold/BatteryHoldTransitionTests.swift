import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Battery Saver command transitions")
struct BatteryHoldTransitionTests {
    @Test("Reads preserve permission and choice failures", arguments: ["needs_reauth", "needs_choice"])
    func rejection(reason: String) {
        var state = BatteryHoldState()
        let action = state.reject(PWUsageAPIError.requestRejected(statusCode: 403, message: reason))
        #expect(action == (reason == "needs_reauth" ? .reconnect(commandPermission: true) : nil))
        _ = state.reconcile(.init(hold: nil, notice: nil))
        #expect(state.failure == (reason == "needs_reauth" ? .needsReauthentication : .needsChoice))
    }
}

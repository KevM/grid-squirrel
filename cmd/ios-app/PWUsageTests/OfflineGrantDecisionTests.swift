import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

struct OfflineGrantDecisionTests {
    private let grant = OfflineAccess(scope: "account", siteIDs: ["home"], verifiedAt: Date())

    @Test("A grant locks at the exact deadline and a clock rollback cannot unlock it")
    func expiry() {
        let start = grant.verifiedAt
        #expect(OfflineGrantDecision.evaluate(grant, scope: "account", now: start, locked: false) == .allow)
        #expect(OfflineGrantDecision.evaluate(grant, scope: "account", now: grant.expiresAt, locked: false) == .lock)
        #expect(OfflineGrantDecision.evaluate(grant, scope: "account", now: start, locked: true) == .lock)
    }

    @Test("An expired or locked grant still requires valid account and verification time")
    func invalidGrant() {
        let before = grant.verifiedAt.addingTimeInterval(-1)
        #expect(OfflineGrantDecision.evaluate(grant, scope: "account", now: before, locked: true) == .discard)
        #expect(OfflineGrantDecision.evaluate(grant, scope: "other", now: grant.expiresAt, locked: true) == .discard)
    }
}

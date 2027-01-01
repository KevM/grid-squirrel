@testable import PWUsageCore
import Testing

struct HomeNetworkPathTests {
    @Test("Initial and duplicate offline hints do not invalidate verified access")
    func initialOffline() {
        var path = HomeNetworkPath()
        #expect(path.record(available: false, generation: 1) == .initialOffline)
        #expect(path.record(available: false, generation: 1) == .none)
        #expect(!path.invalidatesVerification(generation: 1))
        #expect(path.record(available: true, generation: 1) == .restored)
        #expect(path.record(available: true, generation: 1) == .none)
    }

    @Test("Only a real loss during the same site check can invalidate its response")
    func verificationBoundary() {
        var path = HomeNetworkPath()
        #expect(path.record(available: true, generation: 1) == .none)
        #expect(path.record(available: false, generation: 2) == .lost)
        #expect(path.invalidatesVerification(generation: 2))
        #expect(path.record(available: false, generation: 3) == .none)
        #expect(!path.invalidatesVerification(generation: 3))
        #expect(path.record(available: true, generation: 3) == .restored)
        #expect(!path.invalidatesVerification(generation: 2))
    }
}

import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension EvPlanFixtures {
    static func makeStore() -> EvPlanStore {
        EvPlanStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    }
}

struct EvPlanCleanupTests {
    private let savedAt = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func plansRequireUnlockedDevice() {
        #expect(EvPlanStore.writeOptions.contains(.completeFileProtection))
        #expect(EvPlanStore.writeOptions.contains(.atomic))
    }

    @MainActor @Test func sessionCleanupRemovesTheDirectory() async throws {
        let store = EvPlanFixtures.makeStore()
        try store.save(
            EvPlanSnapshot(forecast: EvPlanFixtures.forecast(), trips: [], savedAt: savedAt), for: EvPlanFixtures.scope
        )
        let cleanup = SolarSessionCleanup(evPlanStore: store)
        try await cleanup.signOut()
        #expect(store.snapshot(for: EvPlanFixtures.scope) == nil)
    }
}

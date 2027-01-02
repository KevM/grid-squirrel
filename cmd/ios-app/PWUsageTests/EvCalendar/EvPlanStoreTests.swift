import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension EvPlanFixtures {
    static func makeStore() -> EvPlanStore {
        EvPlanStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    }
}

@Suite("Saved charging plan store")
struct EvPlanStoreTests {
    private let savedAt = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func roundTripsSnapshotForTheSameScopeOnly() throws {
        let store = EvPlanFixtures.makeStore()
        let snapshot = EvPlanSnapshot(
            forecast: EvPlanFixtures.forecast(), trips: [EvSavedTrip(EvPlanFixtures.trip("a"))], savedAt: savedAt
        )
        try store.save(snapshot, for: EvPlanFixtures.scope)
        #expect(store.snapshot(for: EvPlanFixtures.scope) == snapshot)
        #expect(store.snapshot(for: SolarForecastSiteScope(accountScopeID: "other", siteID: "site-1")) == nil)
        #expect(store.snapshot(for: SolarForecastSiteScope(accountScopeID: "account", siteID: "site-2")) == nil)
    }

    @Test func fileHoldsNoDistancesKwhOrCoordinatesPerTripAndNoDetectedCharge() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = EvPlanStore(directory: directory)
        let snapshot = EvPlanSnapshot(
            forecast: EvPlanFixtures.forecast(withDetectedCharge: true),
            trips: [EvSavedTrip(EvPlanFixtures.trip("a"))], savedAt: savedAt
        )
        try store.save(snapshot, for: EvPlanFixtures.scope)
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        let text = try String(contentsOf: #require(files.first), encoding: .utf8)
        for forbidden in ["distanceMiles", "estimatedWallKwh", "latitude", "lat\"", "detectedCharge\":{"] {
            #expect(!text.contains(forbidden), "\(forbidden)")
        }
        #expect(store.snapshot(for: EvPlanFixtures.scope)?.forecast.detectedCharge == nil)
    }

    @Test func fileIsExcludedFromBackup() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = EvPlanStore(directory: directory)
        try store.save(
            EvPlanSnapshot(forecast: EvPlanFixtures.forecast(), trips: [], savedAt: savedAt), for: EvPlanFixtures.scope
        )
        #expect(try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    }

    @Test func pendingLocationIsScopedAndClearedWithThePlan() throws {
        let store = EvPlanFixtures.makeStore()
        let scope = SolarForecastSiteScope(accountScopeID: "first", siteID: "site-1")
        let other = SolarForecastSiteScope(accountScopeID: "first", siteID: "site-2")
        try store.markLocationPending(for: scope)
        #expect(store.needsLocationForecast(for: scope))
        #expect(!store.needsLocationForecast(for: other))
        #expect(!store.needsLocationForecast(for: SolarForecastSiteScope(accountScopeID: "second", siteID: "site-1")))
        try store.markLocationPending(for: other)
        try store.remove(for: scope)
        #expect(!store.needsLocationForecast(for: scope))
        #expect(store.needsLocationForecast(for: other))
        try store.removeAll()
        #expect(!store.needsLocationForecast(for: other))
    }

    @Test func removeAndRemoveAllDeleteSavedPlans() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = EvPlanStore(directory: directory)
        let snapshot = EvPlanSnapshot(forecast: EvPlanFixtures.forecast(), trips: [], savedAt: savedAt)
        try store.save(snapshot, for: EvPlanFixtures.scope)
        try store.remove(for: EvPlanFixtures.scope)
        #expect(store.snapshot(for: EvPlanFixtures.scope) == nil)
        try store.save(snapshot, for: EvPlanFixtures.scope)
        try store.removeAll()
        #expect(!FileManager.default.fileExists(atPath: directory.path))
        try store.removeAll()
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

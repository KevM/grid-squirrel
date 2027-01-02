import Foundation
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing
import WidgetKit

@Suite("Today's Energy Widget")
struct TodayEnergyWidgetTests {
    let now = Date(timeIntervalSince1970: 1_792_008_000)
    func snapshot() -> TodayEnergySnapshot {
        TodayEnergySnapshot(siteID: "home", siteName: "Home", timezone: "America/Chicago", fetchedAt: now,
                            energy: TodayEnergy(
                                localDate: TodayEnergySnapshot.localDate(now, timezone: "America/Chicago"),
                                homeKwh: 12, solarKwh: 18, gridNetKwh: -4,
                                batteryNetKwh: -2, energyDataThrough: now))
    }
    @Test func widgetSessionHasBoundedTimeouts() {
        let session = TodayEnergyWidgetRefresh.makeSession()
        defer { session.invalidateAndCancel() }
        #expect(session.configuration.timeoutIntervalForRequest == 8)
        #expect(session.configuration.timeoutIntervalForResource == 12)
        #expect(session.configuration.urlCache == nil)
    }

    @Test func freshAppSnapshotAvoidsNetwork() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        try store.save(snapshot())
        let session = URLSession(configuration: .ephemeral)
        session.invalidateAndCancel()
        let refresh = TodayEnergyWidgetRefresh(origin: URL(string: "https://example.invalid")!,
                                               session: session, store: store)
        #expect(await refresh.load(at: now) == snapshot())
        #expect(!FileManager.default.fileExists(atPath: store.refreshFileURL.path))
    }

    @Test func atomicCacheRoundTripCorruptionAndClear() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        try store.save(snapshot())
        #expect(store.load() == snapshot())
        try Data("invalid".utf8).write(to: store.fileURL)
        #expect(store.load() == nil)
        try store.save(snapshot())
        store.clear()
        #expect(store.load() == nil)
    }

    @Test func canvasSmallFamilyUsesSingleMetricInsteadOfFourMetricLayout() {
        #expect(TodayEnergyWidgetLayout(family: .systemSmall) == .singleMetric(.home))
        #expect(TodayEnergyWidgetLayout(family: .systemSmall, metric: .battery) == .singleMetric(.battery))
        #expect(TodayEnergyWidgetLayout(family: .systemMedium) == .medium)
        #expect(TodayEnergyWidgetLayout(family: .systemLarge) == .large)
    }

    @MainActor
    @Test func emptyAuthorizationClearsOrphanedWidgetAfterPrivateCacheEviction() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("widget.json"))
        let previousReading = TodayEnergyPreviewFixtures.snapshot()
        try store.save(previousReading)
        #expect(previousReading.availability(at: TodayEnergyPreviewFixtures.date) == .current)

        // The App Group file survives, but the site store is missing at cold launch.
        let missingSiteStore = directory.appendingPathComponent("evicted-site-store.json")
        #expect(!FileManager.default.fileExists(atPath: missingSiteStore.path))
        let siteStore = SiteStore(fileURL: missingSiteStore, widgetStore: store, reloadTimelines: { _ in })
        #expect(siteStore.metadata(siteID: previousReading.siteID) == nil)
        #expect(store.load() != nil)
        siteStore.storeSites([])
        #expect(store.load() == nil)
        #expect(TodayEnergySnapshotStore(fileURL: store.fileURL).load() == nil)
    }
}

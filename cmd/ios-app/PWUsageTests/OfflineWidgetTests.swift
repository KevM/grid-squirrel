import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite
struct OfflineWidgetTests {
    @Test
    func savedTimeSurvivesRelaunchAndCleanupRemovesBothWidgetFiles() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("sites")
        let widget = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("selection"))
        let start = Date(timeIntervalSince1970: 1700000000)
        var reloads: [String] = []
        let store = SiteStore(fileURL: file, widgetStore: widget, reloadTimelines: { reloads.append($0) })
        store.storeSites([MobileSite(id: "home", name: "Home", utility: "Utility", billingDay: 1)])
        store.selectWidgetSite("home")
        store.storeToday(.init(
            timeZoneIdentifier: "UTC", localDate: "2023-11-14", status: .current,
            day: nil, etag: nil, savedAt: start, checkedAt: start.addingTimeInterval(300)
        ), for: "home")
        try Data("{}".utf8).write(to: widget.refreshFileURL)
        let reopened = SiteStore(fileURL: file, widgetStore: widget, reloadTimelines: { reloads.append($0) })
        #expect(reopened.latestSavedReading(siteID: "home") == start)
        #expect(reopened.latestSavedReading(siteID: "other") == nil)
        #expect(widget.load() != nil)
        #expect(reopened.hasSavedFiles)
        reloads = []
        reopened.clear()
        #expect(!reopened.hasSavedFiles)
        #expect(reopened.latestSavedReading(siteID: "home") == nil)
        #expect(reloads == [TodayEnergySnapshot.widgetKind, TodayEnergySnapshot.metricWidgetKind])
    }

    @Test("After offline relaunch and cleanup, a late reading cannot republish a removed home")
    func lateReadingAfterCleanup() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("sites")
        let widget = TodayEnergySnapshotStore(fileURL: directory.appendingPathComponent("selection"))
        let removed = MobileSite(id: "removed", name: "Former home", utility: "Utility", billingDay: 1)
        let retained = MobileSite(id: "retained", name: "Current home", utility: "Utility", billingDay: 1)
        let start = Date(timeIntervalSince1970: 1700000000)
        let reading = SiteStoreSnapshot.TodayRecord(
            timeZoneIdentifier: "UTC", localDate: "2023-11-14", status: .current,
            day: nil, etag: nil, savedAt: start, checkedAt: start
        )
        let original = SiteStore(fileURL: file, widgetStore: widget, reloadTimelines: { _ in })
        original.storeSites([removed, retained])
        original.selectWidgetSite(removed.id)
        original.storeToday(reading, for: removed.id)
        try Data("{}".utf8).write(to: widget.refreshFileURL)

        let reopened = SiteStore(fileURL: file, widgetStore: widget, reloadTimelines: { _ in })
        #expect(widget.load()?.siteName == removed.name)
        #expect(reopened.latestSavedReading(siteID: removed.id) == start)
        reopened.clear()
        reopened.storeSites([retained])
        reopened.selectWidgetSite(retained.id)
        reopened.storeToday(reading, for: removed.id)
        #expect(widget.load() == nil)
        #expect(!FileManager.default.fileExists(atPath: widget.refreshFileURL.path))

        reopened.storeToday(reading, for: retained.id)
        let nextLaunch = SiteStore(fileURL: file, widgetStore: widget, reloadTimelines: { _ in })
        #expect(nextLaunch.snapshot.entries[removed.id] == nil)
        #expect(nextLaunch.latestSavedReading(siteID: retained.id) == start)
        #expect(widget.load()?.siteName == retained.name)
    }
}

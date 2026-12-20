import Foundation
import PWUsageCore

extension OfflineAccessFile {
    static var shared: Self? {
        guard let configuration = try? AppConfiguration.fromBundle() else { return nil }
        return SiteStoreFile.persistent(apiOrigin: configuration.apiOrigin).accessFile
    }

    static func visibleSnapshot() -> TodayEnergySnapshot? {
        guard let snapshot = TodayEnergySnapshotStore.shared()?.load(),
              shared?.read()?.permits(snapshot.siteID, at: Date()) == true else { return nil }
        return snapshot
    }

    static func entries(for snapshot: TodayEnergySnapshot?, at now: Date) -> [(Date, TodayEnergySnapshot?)] {
        guard let snapshot, let access = shared?.read(), access.permits(snapshot.siteID, at: now) else {
            return [(now, nil)]
        }
        return access.timeline(TodayEnergySnapshot.timelineDates(for: snapshot, at: now)).map {
            ($0, access.permits(snapshot.siteID, at: $0) ? snapshot : nil)
        }
    }
}

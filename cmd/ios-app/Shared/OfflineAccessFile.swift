import Foundation
import PWUsageCore

/// Only the app grants access. A late extension denial can revoke only the check it observed.
struct OfflineAccessFile: Sendable {
    let url: URL

    static var shared: Self? {
        guard let configuration = try? AppConfiguration.fromBundle() else { return nil }
        return SiteStoreFile.persistent(apiOrigin: configuration.apiOrigin).accessFile
    }

    private func denial(for access: OfflineAccess) -> URL {
        url.appendingPathExtension(access.id.uuidString)
    }

    func read() -> OfflineAccess? {
        guard let data = try? Data(contentsOf: url),
              let access = try? JSONDecoder().decode(OfflineAccess.self, from: data),
              !FileManager.default.fileExists(atPath: denial(for: access).path) else { return nil }
        return access
    }

    func revoke(_ access: OfflineAccess) {
        try? Data().write(to: denial(for: access), options: .atomic)
    }

    func save(_ access: OfflineAccess) {
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(),
                                                    withIntermediateDirectories: true)
            try JSONEncoder().encode(access).write(to: url, options: [
                .atomic, .completeFileProtectionUntilFirstUserAuthentication
            ])
        } catch { clear() }
    }

    func clear() {
        if let access = read() { revoke(access) }
        try? Data().write(to: url, options: .atomic)
        try? FileManager.default.removeItem(at: url)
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

extension SiteStoreFile {
    var accessFile: OfflineAccessFile { OfflineAccessFile(url: fileURL.appendingPathExtension("access")) }
}

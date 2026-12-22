import Foundation
import PWUsageCore

/// Only the app grants access. A late extension denial can revoke only the check it observed.
struct OfflineAccessFile: Sendable {
    let url: URL

    private func denial(for access: OfflineAccess) -> URL {
        url.appendingPathExtension(access.id.uuidString)
    }

    func read() -> OfflineAccess? {
        guard let data = try? Data(contentsOf: url),
              let access = try? JSONDecoder().decode(OfflineAccess.self, from: data),
              !FileManager.default.fileExists(atPath: denial(for: access).path) else { return nil }
        return access
    }

    // Keep the original ID so a late denial still applies. Extensions only decode active grants.
    private struct Locked: Codable {
        let previous: OfflineAccess
    }

    func readLocked() -> OfflineAccess? {
        guard let data = try? Data(contentsOf: url),
              let access = try? JSONDecoder().decode(Locked.self, from: data).previous,
              !FileManager.default.fileExists(atPath: denial(for: access).path) else { return nil }
        return access
    }

    func lock(_ access: OfflineAccess) {
        write(Locked(previous: access))
    }

    func revoke(_ access: OfflineAccess) {
        try? Data().write(to: denial(for: access), options: .atomic)
    }

    func save(_ access: OfflineAccess) {
        write(access)
    }

    private func write(_ access: some Encodable) {
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(),
                                                    withIntermediateDirectories: true)
            try JSONEncoder().encode(access).write(to: url, options: [
                .atomic, .completeFileProtectionUntilFirstUserAuthentication
            ])
        } catch { clear() }
    }

    func clear() {
        if let access = read() ?? readLocked() { revoke(access) }
        try? Data().write(to: url, options: .atomic)
        try? FileManager.default.removeItem(at: url)
    }
}

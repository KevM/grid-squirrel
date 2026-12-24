import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite
struct OfflineAccessFileTests {
    @Test
    func delayedDenialCannotRevokeAnotherCheckOrUndoRevocation() {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = OfflineAccessFile(url: directory.appendingPathComponent("access"))
        let start = Date(timeIntervalSince1970: 1700000000)
        let first = OfflineAccess(scope: "a", siteIDs: ["home"], verifiedAt: start)
        let next = OfflineAccess(scope: "b", siteIDs: ["home"], verifiedAt: start)
        file.save(first)
        file.save(next)
        file.revoke(first)
        #expect(file.read()?.id == next.id)
        file.revoke(next)
        file.revoke(first)
        #expect(file.read() == nil)
        file.clear()
        #expect(file.read() == nil)
    }

    @Test("Restoring stale cache bytes after cleanup cannot reopen a revoked home",
          arguments: [false, true])
    func cleanupAndRecovery(locked: Bool) throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("access")
        let file = OfflineAccessFile(url: url)
        let start = Date(timeIntervalSince1970: 1700000000)
        let old = OfflineAccess(scope: "first", siteIDs: ["shared", "private"], verifiedAt: start)
        file.save(old)
        if locked {
            file.lock(old)
            #expect(file.read() == nil)
            #expect(file.readLocked() == old)
        }
        let cached = try Data(contentsOf: url)
        file.clear()
        try cached.write(to: url, options: .atomic)

        let relaunched = OfflineAccessFile(url: url)
        #expect(relaunched.read() == nil)
        #expect(relaunched.readLocked() == nil)
        let now = start.addingTimeInterval(60)
        relaunched.save(OfflineAccess(scope: "second", siteIDs: ["shared"], verifiedAt: now))
        file.revoke(old)
        #expect(file.read()?.permits("shared", at: now) == true)
        #expect(file.read()?.permits("private", at: now) == false)
    }
}

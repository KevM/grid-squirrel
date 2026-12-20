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
}

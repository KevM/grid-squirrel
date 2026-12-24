import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite
struct CommandAccessTests {
    @Test
    func offlineCommandsAreNeverQueuedAndReconnectionNeedsANewRequest() async throws {
        var online = false
        var checks = 0
        var commands = 0
        func submit() async throws {
            try await CommandAccess.verify(
                siteID: "home", isCurrent: { online },
                fetchSites: {
                    checks += 1
                    if checks == 1 { throw URLError(.notConnectedToInternet) }
                    return ["home"]
                },
                previouslyAuthorized: ["home"], revoked: { Issue.record("No denial received") }
            )
            commands += 1
        }
        do { try await submit() } catch is CancellationError {}
        #expect(checks == 0)
        online = true
        do { try await submit() } catch is URLError {}
        #expect(commands == 0)
        try await submit()
        #expect(commands == 1)
        #expect(checks == 2)
    }

    @Test(arguments: [true, false])
    func switchOrPartialRevocationDuringCheck(switched: Bool) async throws {
        var current = true
        var cleared = false
        do {
            try await CommandAccess.verify(
                siteID: "shared", isCurrent: { current },
                fetchSites: {
                    current = !switched
                    return ["shared"]
                },
                previouslyAuthorized: ["shared", "private"], revoked: { cleared = true }
            )
            Issue.record("A stale or reduced grant cannot issue a command")
        } catch is CancellationError {}
        #expect(cleared == !switched)
    }

    @Test
    func liveActivityCannotFollowASharedHomeToAnotherAccount() {
        let start = Date(timeIntervalSince1970: 1700000000)
        let access = OfflineAccess(scope: "first", siteIDs: ["shared"], verifiedAt: start)
        #expect(access.permitsActivity(siteID: "shared", scope: "first", at: start))
        #expect(!access.permitsActivity(siteID: "shared", scope: "second", at: start))
        #expect(!access.permitsActivity(siteID: "shared", scope: nil, at: start))
        #expect(!access.permitsActivity(siteID: "shared", scope: "first", at: access.expiresAt))
    }
}

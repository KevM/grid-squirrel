import Foundation
import PWUsageCore
import Testing

@Suite
struct OfflineAccessTests {
    let start = Date(timeIntervalSince1970: 1700000000)

    @Test
    func exactBoundaryAndRollback() {
        let access = OfflineAccess(scope: "first", siteIDs: ["home"], verifiedAt: start)
        #expect(access.permits("home", at: start))
        #expect(access.permits("home", at: start.addingTimeInterval(604799)))
        #expect(!access.permits("home", at: start.addingTimeInterval(604800)))
        #expect(!access.permits("other", at: start))
        #expect(!access.permits("home", at: start.addingTimeInterval(-1)))
    }

    @Test
    func widgetStopsAtExpiry() {
        let access = OfflineAccess(scope: "first", siteIDs: ["home"], verifiedAt: start)
        let end = start.addingTimeInterval(604800)
        let dates = access.timeline([start, end, end.addingTimeInterval(60)])
        #expect(dates == [start, end])
        #expect(!access.permits("home", at: end))
    }

    @Test
    func repeatedReadsCannotRenew() throws {
        let access = OfflineAccess(scope: "first", siteIDs: ["home"], verifiedAt: start)
        let data = try JSONEncoder().encode(access)
        for day in 1 ... 8 {
            let saved = try JSONDecoder().decode(OfflineAccess.self, from: data)
            #expect(saved.permits("home", at: start.addingTimeInterval(Double(day * 86400))) == (day < 7))
        }
    }

    @Test(arguments: [true, false])
    func rejectedSessionEndsViewingInBothModes(accounts: Bool) {
        let rejected = AuthGate.from(statusCode: 401, body: nil, accountsSignIn: accounts)
        #expect(rejected?.endsSession(accountsSignIn: accounts) == true)
        #expect(AuthGate.from(statusCode: 204, body: nil, accountsSignIn: accounts) == .ready)
        #expect(AuthGate.from(statusCode: 503, body: nil, accountsSignIn: accounts) == nil)
    }

    @Test
    func relaunchRequiresExactlyTheAuthorizedHomesAndScope() {
        let access = OfflineAccess(scope: "a", siteIDs: ["shared"], verifiedAt: start)
        #expect(access.canRestore(scope: "a", cachedSites: ["shared"], at: start))
        #expect(!access.canRestore(scope: "b", cachedSites: ["shared"], at: start))
        #expect(!access.canRestore(scope: "a", cachedSites: ["shared", "removed"], at: start))
        #expect(!access.canRestore(scope: "a", cachedSites: ["shared"], at: access.expiresAt))
        let invalid = OfflineAccess(scope: "", siteIDs: ["shared"], verifiedAt: start)
        #expect(!invalid.canRestore(scope: "", cachedSites: ["shared"], at: start))
        #expect(access.timeline([start.addingTimeInterval(-1), start]) == [start, access.expiresAt])
    }
}

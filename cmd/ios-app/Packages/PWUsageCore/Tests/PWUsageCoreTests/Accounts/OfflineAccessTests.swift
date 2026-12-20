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
}

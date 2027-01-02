import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Today history refresh")
struct TodayHistoryRefreshTests {
    @Test("Same-day unchanged responses retain the validator when the server omits it")
    func sameDay() {
        let date = Date(timeIntervalSince1970: 0)
        let prior = SiteTodayState(timeZone: .gmt, localDate: "1970-01-01", status: .pending,
                                   day: nil, etag: "same", checkedAt: date)
        let reply = SiteTodayRefreshResponse(timeZone: .gmt, status: .current, unchanged: true, day: nil, etag: nil)
        let update = TodayHistoryUpdate(response: reply, previous: prior, bill: nil, at: date)
        #expect(update.snapshot.etag == "same")
        #expect(!update.advancesHistory)
        #expect(TodayHistoryRefresh().request(mode: .automatic, previous: update.state, at: date)
            == .automatic(knownEtag: "same"))
    }

    @Test("Pending imports and stale foreground history use the shorter cadence")
    func intervals() {
        let refresh = TodayHistoryRefresh()
        let now = Date.now
        func interval(_ status: MobileHistoryRefreshStatus, age: TimeInterval?, revalidating: Bool) -> Duration {
            refresh.interval(status: status, through: age.map { now.addingTimeInterval(-$0) },
                             revalidating: revalidating, at: now)
        }
        #expect(interval(.pending, age: 0, revalidating: false) == .seconds(300))
        #expect(interval(.current, age: 3600, revalidating: true) == .seconds(1800))
        #expect(interval(.current, age: 3601, revalidating: true) == .seconds(300))
        #expect(interval(.current, age: nil, revalidating: true) == .seconds(300))
        #expect(interval(.current, age: nil, revalidating: false) == .seconds(1800))
    }
}

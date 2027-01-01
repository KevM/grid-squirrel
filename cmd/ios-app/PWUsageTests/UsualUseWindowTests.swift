import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Household use window")
struct UsualUseWindowTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "a", siteID: "home")

    @Test("The window ends on the previous local day across both clock changes",
          arguments: [("2026-03-09T06:00:00Z", 23), ("2026-11-02T07:00:00Z", 25)])
    func daylightSaving(instant: String, hours: Int) throws {
        let zone = try #require(TimeZone(identifier: "America/Chicago"))
        let now = try #require(ISO8601DateFormatter().date(from: instant))
        let window = UsualUseWindow(scope: scope, timeZone: zone, now: now)
        #expect(window.today.timeIntervalSince(window.lastDay) == Double(hours * 3600))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        #expect(calendar.dateComponents([.day], from: window.firstDay, to: window.today).day == 28)
    }

    @Test("Results expire at midnight or when the home time zone changes")
    func staleWindow() {
        let now = Date(timeIntervalSince1970: 0)
        let window = UsualUseWindow(scope: scope, timeZone: .gmt, now: now)
        #expect(window.isCurrent(at: now.addingTimeInterval(86399), timeZone: .gmt))
        #expect(!window.isCurrent(at: now.addingTimeInterval(86400), timeZone: .gmt))
        #expect(!window.isCurrent(at: now, timeZone: TimeZone(secondsFromGMT: 3600)))
        #expect(!window.isCurrent(at: now, timeZone: nil))
    }
}

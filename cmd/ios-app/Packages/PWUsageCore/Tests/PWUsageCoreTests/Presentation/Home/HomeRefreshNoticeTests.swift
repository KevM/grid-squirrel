import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Home refresh notices")
struct HomeRefreshNoticeTests {
    private let now = Date(timeIntervalSince1970: 0)

    private func notice(
        _ status: MobileHistoryRefreshStatus? = nil, through: Date? = nil,
        power: MobileLivePowerResponse.Sources? = nil, unavailable: Bool = false
    ) -> HomeRefreshNotice {
        var today = DashboardEndpointState<SiteTodayState>()
        if let status {
            today.response = SiteTodayState(
                timeZone: .gmt, localDate: "1970-01-01", status: status, day: nil, etag: nil, checkedAt: now
            )
        }
        return HomeRefreshNotice(
            power: power, powerUnavailable: unavailable, today: today, todayThrough: through,
            timing: nil, bill: .init(), status: status, now: now
        )
    }

    @Test("Loading endpoints are silent but unavailable endpoints and unknown live timestamps are stale")
    func loading() {
        #expect(notice().banner == nil)
        #expect(notice(unavailable: true).banner != nil)
        #expect(notice(power: .init(liveStatusAt: now, stateOfChargeAt: nil)).banner != nil)
        #expect(notice(power: .init(liveStatusAt: now, stateOfChargeAt: now)).banner == nil)
    }

    @Test("A pending history import explains missing totals before a general warning")
    func historyPriority() {
        let pending = notice(.pending, unavailable: true)
        #expect(pending.banner == "Today’s energy is still updating.")
        #expect(pending.missingEnergy == pending.banner)
        #expect(notice(.pending, through: now).banner == nil)
    }

    @Test("Awaiting the first sample excuses only missing energy timestamps")
    func awaitingData() {
        #expect(notice(.awaitingData).banner == nil)
        #expect(notice(.awaitingData, through: now.addingTimeInterval(-3601)).banner != nil)
        #expect(notice(.awaitingData, unavailable: true).banner != nil)
    }
}

@testable import PWUsageCore
import Testing

struct BillingDayRefreshTests {
    private static func unconfirmedSite(_ id: String) -> MobileSite {
        MobileSite(id: id, name: "Home \(id)", utility: "Utility", billingDay: 1, billingDayConfirmed: false)
    }

    @Test("Billing updates retain current metadata and ignore homes added after the fetch started")
    func billingMergeKeepsInstalledHomes() {
        let refresh = BillingDayRefresh(sites: [Self.unconfirmedSite("a"), Self.unconfirmedSite("removed")])
        var renamed = MobileSite(id: "a", name: "New name", utility: "Local", billingDayConfirmed: false)
        renamed.homeAdminNoticeKey = "notice"
        let added = Self.unconfirmedSite("added")
        let fetched = [
            Self.unconfirmedSite("a").settingBillingDay(10), Self.unconfirmedSite("removed"),
            added.settingBillingDay(3)
        ]
        #expect(refresh.merging(fetched, into: [renamed, added]) == [renamed.settingBillingDay(10), added])
    }
}

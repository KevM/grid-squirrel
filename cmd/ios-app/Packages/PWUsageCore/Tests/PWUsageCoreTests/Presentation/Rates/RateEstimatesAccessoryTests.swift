import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Rate estimates accessory dismissals")
struct RateEstimatesAccessoryDismissalsTests {
    private static func makeDefaults() throws -> (UserDefaults, String) {
        let suite = "RateEstimatesAccessoryDismissalsTests.\(UUID().uuidString)"
        return (try #require(UserDefaults(suiteName: suite)), suite)
    }

    @Test func startsUndismissed() throws {
        let (defaults, suite) = try Self.makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        let dismissals = RateEstimatesAccessoryDismissals(defaults: defaults)
        #expect(dismissals.isDismissed(siteID: "site-a") == false)
    }

    @Test func dismissalAppliesOnlyToItsSite() throws {
        let (defaults, suite) = try Self.makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        let dismissals = RateEstimatesAccessoryDismissals(defaults: defaults)
        dismissals.dismiss(siteID: "site-a")
        #expect(dismissals.isDismissed(siteID: "site-a"))
        #expect(dismissals.isDismissed(siteID: "site-b") == false)
    }

    @Test func dismissalPersistsAcrossStores() throws {
        let (defaults, suite) = try Self.makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        RateEstimatesAccessoryDismissals(defaults: defaults).dismiss(siteID: "site-a")
        let reloaded = RateEstimatesAccessoryDismissals(defaults: defaults)
        #expect(reloaded.isDismissed(siteID: "site-a"))
    }

    @Test func dismissingTwiceKeepsOneRecord() throws {
        let (defaults, suite) = try Self.makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        let dismissals = RateEstimatesAccessoryDismissals(defaults: defaults)
        dismissals.dismiss(siteID: "site-a")
        dismissals.dismiss(siteID: "site-a")
        #expect(RateEstimatesAccessoryDismissals(defaults: defaults).dismissedSiteIDs == ["site-a"])
    }

    @Test func historyOfferDismissalsUseTheirOwnKey() throws {
        let (defaults, suite) = try Self.makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        let offer = RateEstimatesAccessoryDismissals.historyOffer(defaults: defaults)
        offer.dismiss(siteID: "site-a")
        #expect(defaults.stringArray(forKey: "rateHistory.offerDismissedSiteIDs") == ["site-a"])
        #expect(defaults.stringArray(forKey: RateEstimatesAccessoryDismissals.defaultsKey) == nil)
        #expect(RateEstimatesAccessoryDismissals.historyOffer(defaults: defaults).isDismissed(siteID: "site-a"))
        #expect(RateEstimatesAccessoryDismissals(defaults: defaults).isDismissed(siteID: "site-a") == false)
    }
}

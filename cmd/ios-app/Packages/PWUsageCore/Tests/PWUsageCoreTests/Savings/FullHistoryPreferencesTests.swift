import Foundation
import PWUsageCore
import Testing

struct FullHistoryPreferencesTests {
    @Test func signOutClearsBothSitePreferencesAndKeepsOtherSettings() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(true, forKey: "otherSetting")
        let prefs = FullHistoryPreferences(defaults: defaults)
        let date = Date(timeIntervalSince1970: 100)
        prefs.dismissOffer(siteID: "one")
        prefs.markSeen(date, siteID: "two")
        #expect(prefs.isOfferDismissed(siteID: "one"))
        #expect(!prefs.isOfferDismissed(siteID: "two"))
        #expect(prefs.lastSeen(siteID: "one") == nil)
        #expect(prefs.lastSeen(siteID: "two") == date)
        prefs.clear()
        #expect(!prefs.isOfferDismissed(siteID: "one"))
        #expect(prefs.lastSeen(siteID: "two") == nil)
        #expect(defaults.bool(forKey: "otherSetting"))
    }
}

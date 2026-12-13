import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("EV calendar settings presentation")
struct EvCalendarSettingsPresentationTests {
    private let locale = Locale(identifier: "en_US")

    @Test("Last checked reads server timestamps with or without fractions")
    func lastChecked() {
        let plain = EvCalendarSyncStatusPresentation.lastChecked("2026-12-12T15:30:00Z", locale: locale)
        let fractional = EvCalendarSyncStatusPresentation.lastChecked("2026-12-12T15:30:00.123Z", locale: locale)
        #expect(plain != nil)
        #expect(plain == fractional)
        #expect(EvCalendarSyncStatusPresentation.lastChecked("yesterday", locale: locale) == nil)
    }

    @Test("A calendar without a label is named by its host")
    func displayName() {
        let labeled = EvCalendarSettingsAPIStub.subscription(label: "Family")
        let unlabeled = EvCalendarSettingsAPIStub.subscription(label: "")
        #expect(EvCalendarSettingsView.displayName(labeled) == "Family")
        #expect(EvCalendarSettingsView.displayName(unlabeled) == "p1-caldav.icloud.com")
    }
}

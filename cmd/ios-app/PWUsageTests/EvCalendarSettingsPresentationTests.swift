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

    @Test("A calendar without a label is named by its provider, or its host when we don't know it")
    func displayName() {
        #expect(EvCalendarSettingsView.displayName(calendar(label: "Family")) == "Family")
        #expect(EvCalendarSettingsView.displayName(calendar(label: "")) == "iCloud")
        #expect(EvCalendarSettingsView.displayName(calendar(label: "", host: "example.org")) == "example.org")
    }

    @Test("Feed hosts map to the provider people know", arguments: [
        ("p107-caldav.icloud.com", "iCloud"), ("calendar.google.com", "Google Calendar"),
        ("outlook.live.com", "Outlook"), ("outlook.office365.com", "Outlook"), ("user.fm", "Fastmail"),
        ("Calendar.Google.com", "Google Calendar"), ("noticloud.com", "noticloud.com"),
        ("icloud.com.example.org", "icloud.com.example.org")
    ])
    func providers(host: String, name: String) {
        #expect(CalendarProviderGuide.name(forHost: host) == name)
    }

    @Test("A healthy row says where the calendar is from and how many trips it brought")
    func healthyRow() {
        let family = calendar(label: "Family")
        #expect(EvCalendarRow(family, tripCount: 3).subtitle == "iCloud · 3 upcoming trips")
        #expect(EvCalendarRow(family, tripCount: 1).subtitle == "iCloud · 1 upcoming trip")
        #expect(EvCalendarRow(family, tripCount: 0).subtitle == "iCloud · No upcoming trips")
        #expect(EvCalendarRow(family, tripCount: nil).subtitle == "iCloud")
        #expect(EvCalendarRow(family, tripCount: 3).problem == nil)
        #expect(EvCalendarRow(calendar(label: ""), tripCount: 3).subtitle == "3 upcoming trips")
        #expect(EvCalendarRow(calendar(label: ""), tripCount: nil).subtitle == nil)
    }

    @Test("A calendar that hasn't synced or has a problem doesn't claim a trip count")
    func unsyncedRow() {
        for status in [nil, "pending"] {
            let pending = EvCalendarRow(calendar(label: "Family", status: status), tripCount: 0)
            #expect(pending.subtitle == "iCloud · Pending sync")
            #expect(pending.problem == nil)
        }
        let failed = EvCalendarRow(calendar(label: "Family", status: "not_calendar"), tripCount: 0)
        #expect(failed.subtitle == "iCloud")
        #expect(failed.problem?.label == "Not an .ics feed")
    }

    private func calendar(
        label: String, host: String = "p1-caldav.icloud.com", status: String? = "ok"
    ) -> EvCalendarSubscription {
        EvCalendarSubscription(
            id: "sub-1", siteId: "site-1", label: label, urlHost: host,
            taggedOnly: false, maxRoundTripMiles: 400, lastStatus: status)
    }
}

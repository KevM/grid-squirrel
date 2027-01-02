import Foundation
@testable import PWUsagePresentation
import Testing

@Suite("Calendar provider guide")
struct CalendarProviderGuideTests {
    @Test("Lists the four providers in order")
    func providers() {
        #expect(CalendarProviderGuide.all.map(\.id) == ["icloud", "google", "outlook", "fastmail"])
        #expect(CalendarProviderGuide.all.map(\.name) == ["iCloud", "Google Calendar", "Outlook", "Fastmail"])
    }

    @Test("Every provider has short steps, a privacy note and an https help page")
    func everyProviderIsComplete() {
        for guide in CalendarProviderGuide.all {
            #expect((3 ... 4).contains(guide.steps.count), "\(guide.id)")
            #expect(guide.steps.allSatisfy { !$0.isEmpty }, "\(guide.id)")
            #expect(!guide.privacyNote.isEmpty, "\(guide.id)")
            #expect(guide.helpURL.scheme == "https", "\(guide.id)")
        }
    }

    @Test("Only iCloud opens an app on the phone: the Calendar app")
    func onlyICloudOpensAnApp() {
        let apps = CalendarProviderGuide.all.compactMap { guide in guide.app.map { (guide.id, $0) } }
        #expect(apps.map(\.0) == ["icloud"])
        #expect(apps.first?.1.title == "Open Calendar")
        #expect(apps.first?.1.url.scheme == "calshow")
    }
}

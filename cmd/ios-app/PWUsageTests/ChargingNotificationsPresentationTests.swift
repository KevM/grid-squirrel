import Foundation
@testable import PWUsage
import Testing
import UserNotifications

@Suite("Charging notifications presentation")
struct ChargingNotificationsPresentationTests {
    @Test("Each permission maps to offer, on or off")
    func states() {
        #expect(ChargingNotificationsPresentation.state(for: .notDetermined) == .offer)
        #expect(ChargingNotificationsPresentation.state(for: .authorized) == .enabled)
        #expect(ChargingNotificationsPresentation.state(for: .provisional) == .enabled)
        #expect(ChargingNotificationsPresentation.state(for: .ephemeral) == .enabled)
        #expect(ChargingNotificationsPresentation.state(for: .denied) == .disabled)
    }

    @Test("Symbols and labels match the Smart Shift bell")
    func symbolsAndLabels() {
        typealias Presentation = ChargingNotificationsPresentation
        #expect(Presentation.symbol(for: .offer) == "bell")
        #expect(Presentation.symbol(for: .enabled) == "bell.fill")
        #expect(Presentation.symbol(for: .disabled) == "bell.slash")
        #expect(Presentation.label(for: .offer) == "Notify me when to plug in")
        #expect(Presentation.label(for: .enabled) == "Charging notifications on")
        #expect(Presentation.label(for: .disabled) == "Charging notifications off")
        #expect(Presentation.offerButtonTitle == "Notify Me When to Plug In")
        #expect(Presentation.openSettingsTitle == "Open Settings")
    }

    /// The time formatter puts a narrow no-break space before AM/PM.
    @Test("The footer says when alerts come, from the planner's own numbers")
    func footer() {
        #expect(ChargingNotificationsPresentation.footer(locale: Locale(identifier: "en_US"))
            == "One alert per charge when a drive on your calendar is within 48 hours, "
            + "timed to avoid 10\u{202F}PM\u{2013}7\u{202F}AM.")
    }
}

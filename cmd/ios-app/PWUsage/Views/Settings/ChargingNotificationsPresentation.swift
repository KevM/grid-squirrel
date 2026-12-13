import Foundation
import PWUsageCore
import UserNotifications

/// The words and symbols for EV charging notifications, shared by the Smart Shift toolbar bell and
/// Settings › EV Calendars so the two never drift apart.
enum ChargingNotificationsPresentation {
    enum State: Equatable {
        case offer
        case enabled
        case disabled
    }

    static let offerButtonTitle = "Notify Me When to Plug In"
    static let openSettingsTitle = "Open Settings"

    static func state(for status: UNAuthorizationStatus) -> State {
        switch status {
        case .authorized, .provisional, .ephemeral: .enabled
        case .denied: .disabled
        case .notDetermined: .offer
        @unknown default: .offer
        }
    }

    static func symbol(for state: State) -> String {
        switch state {
        case .offer: "bell"
        case .enabled: "bell.fill"
        case .disabled: "bell.slash"
        }
    }

    static func label(for state: State) -> String {
        switch state {
        case .offer: "Notify me when to plug in"
        case .enabled: "Charging notifications on"
        case .disabled: "Charging notifications off"
        }
    }

    /// When alerts come, from the planner's own window and quiet hours.
    static func footer(locale: Locale) -> String {
        let hours = Int(EvChargeNotificationPlanner.deadlineHorizonSeconds / 3600)
        let start = hourText(EvChargeNotificationPlanner.defaultQuietStartHour, locale: locale)
        let end = hourText(EvChargeNotificationPlanner.defaultQuietEndHour, locale: locale)
        return "One alert per charge when a drive on your calendar is within \(hours) hours, "
            + "timed to avoid \(start)\u{2013}\(end)."
    }

    private static func hourText(_ hour: Int, locale: Locale) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let date = calendar.date(from: DateComponents(year: 2026, month: 1, day: 1, hour: hour)) ?? .now
        var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: .gmt)
        style = style.hour(.defaultDigits(amPM: .abbreviated))
        return date.formatted(style)
    }
}

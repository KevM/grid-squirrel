import Foundation
import PWUsageCore

/// Which day the day screen shows and how its arrows move. `nil` is today, which shows live readings;
/// any other value is a site-local midnight up to a week ahead.
enum DayEnergyNavigation {
    static let maxDaysAhead = 7

    /// Whole site-local days from today: 0 for today (and for any earlier day).
    static func dayOffset(of date: Date?, now: Date, timeZone: TimeZone) -> Int {
        guard let date else { return 0 }
        let zone = SiteTimeZone(timeZone)
        return max(0, (0 ... maxDaysAhead + 1).count { zone.startOfDay(addingDays: $0, to: now) <= date } - 1)
    }

    /// The date to show: a date that has become today (the screen stayed open past local midnight) is
    /// `nil`, so live readings return instead of today drawing as a forecast.
    static func resolved(_ date: Date?, now: Date, timeZone: TimeZone) -> Date? {
        dayOffset(of: date, now: now, timeZone: timeZone) == 0 ? nil : date
    }

    static func canStepForward(from date: Date?, now: Date, timeZone: TimeZone) -> Bool {
        dayOffset(of: date, now: now, timeZone: timeZone) < maxDaysAhead
    }

    /// The previous arrow walks back toward today and never past it.
    static func canStepBack(from date: Date?, now: Date, timeZone: TimeZone) -> Bool {
        dayOffset(of: date, now: now, timeZone: timeZone) > 0
    }

    /// The date `days` away, clamped from today to a week ahead; today comes back as `nil`.
    static func stepped(_ date: Date?, by days: Int, now: Date, timeZone: TimeZone) -> Date? {
        let offset = min(max(dayOffset(of: date, now: now, timeZone: timeZone) + days, 0), maxDaysAhead)
        return offset == 0 ? nil : SiteTimeZone(timeZone).startOfDay(addingDays: offset, to: now)
    }

    /// "Today", or the weekday of a future day.
    static func title(for date: Date?, timeZone: TimeZone, locale: Locale = .current) -> String {
        guard let date else { return "Today" }
        return date.formatted(Date.FormatStyle(locale: locale, timeZone: timeZone).weekday(.wide))
    }
}

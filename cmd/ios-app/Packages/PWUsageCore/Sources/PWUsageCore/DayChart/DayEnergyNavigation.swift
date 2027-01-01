import Foundation

/// Which day the day screen shows and how it moves. `nil` is today, which shows live readings; any
/// other value is a site-local midnight, in the past or up to `maxDaysAhead` days ahead.
public enum DayEnergyNavigation {
    /// The single forward limit: stepping, swipes and the calendar picker all stop here.
    public static let maxDaysAhead = 7

    /// Whole site-local days from today: negative for the past, 0 for today (and for `nil`).
    public static func dayOffset(of date: Date?, now: Date, timeZone: TimeZone) -> Int {
        guard let date else { return 0 }
        let calendar = siteCalendar(timeZone)
        let days = calendar.dateComponents(
            [.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)
        ).day
        return days ?? 0
    }

    /// The date to show: a date that has become today (a "tomorrow" left open past local midnight) is
    /// `nil`, so live readings return. Past days stay past.
    public static func resolved(_ date: Date?, now: Date, timeZone: TimeZone) -> Date? {
        dayOffset(of: date, now: now, timeZone: timeZone) == 0 ? nil : date
    }

    public static func canStepForward(from date: Date?, now: Date, timeZone: TimeZone) -> Bool {
        dayOffset(of: date, now: now, timeZone: timeZone) < maxDaysAhead
    }

    /// The date `days` away, held to `maxDaysAhead`; today comes back as `nil`.
    public static func stepped(_ date: Date?, by days: Int, now: Date, timeZone: TimeZone) -> Date? {
        clamped(offset: dayOffset(of: date, now: now, timeZone: timeZone) + days, now: now, timeZone: timeZone)
    }

    /// The date a picker or Today jump chose, held to `maxDaysAhead`; today comes back as `nil`.
    public static func clamped(_ date: Date, now: Date, timeZone: TimeZone) -> Date? {
        clamped(offset: dayOffset(of: date, now: now, timeZone: timeZone), now: now, timeZone: timeZone)
    }

    /// Midnight of the last day the screen allows, for the calendar picker's range.
    public static func latestDay(now: Date, timeZone: TimeZone) -> Date {
        let calendar = siteCalendar(timeZone)
        return calendar.date(byAdding: .day, value: maxDaysAhead, to: calendar.startOfDay(for: now)) ?? now
    }

    private static func clamped(offset: Int, now: Date, timeZone: TimeZone) -> Date? {
        let capped = min(offset, maxDaysAhead)
        guard capped != 0 else { return nil }
        let calendar = siteCalendar(timeZone)
        return calendar.date(byAdding: .day, value: capped, to: calendar.startOfDay(for: now))
    }

    private static func siteCalendar(_ timeZone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar
    }
}

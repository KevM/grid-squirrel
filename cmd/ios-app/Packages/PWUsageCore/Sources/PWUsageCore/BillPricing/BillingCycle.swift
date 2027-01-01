#if os(WASI)
    import FoundationEssentials
#else
    import Foundation
#endif

public enum BillingCycle {
    /// Returns the `[start, end)` UTC instants of the site-local billing cycle containing `now`.
    /// Clamps `billingDay` to each month's length (e.g. 31 -> Feb 28/29) and re-anchors on the next month.
    public static func current(billingDay: Int, now: Date, timeZone: SiteZone) -> (start: Date, end: Date) {
        let calendar = SiteCalendar(siteZone: timeZone)

        let comps = calendar.dateComponents([.year, .month, .day], from: now)
        let daysInMonth = calendar.range(of: .day, in: .month, for: now)?.count ?? 28
        let offset = BillingAnchor.monthOffset(billingDay, today: comps.day ?? 1, daysInMonth: daysInMonth)
        let cycleYear = comps.year ?? 1970
        let cycleMonth = (comps.month ?? 1) + offset
        // Use day one for month arithmetic so February never moves a March anchor.
        let start = siteLocalMidnight(
            year: cycleMonth == 0 ? cycleYear - 1 : cycleYear,
            month: cycleMonth == 0 ? 12 : cycleMonth,
            anchorDay: billingDay,
            calendar: calendar
        )
        let end = siteLocalMidnight(
            year: cycleMonth == 12 ? cycleYear + 1 : cycleYear,
            month: cycleMonth == 12 ? 1 : cycleMonth + 1,
            anchorDay: billingDay,
            calendar: calendar
        )
        return (start: start, end: end)
    }

    public static func cycles(
        billingDay: Int,
        from startDate: Date,
        through endDate: Date,
        timeZone: SiteZone
    ) -> [(start: Date, end: Date)] {
        let effectiveStart = min(startDate, endDate)
        let first = current(billingDay: billingDay, now: effectiveStart, timeZone: timeZone)
        let last = current(billingDay: billingDay, now: endDate, timeZone: timeZone)
        guard first.start < last.end else { return [last] }

        var result: [(start: Date, end: Date)] = []
        var cursor = first
        while cursor.start <= last.start {
            result.append(cursor)
            if cursor.start == last.start { break }
            cursor = current(billingDay: billingDay, now: cursor.end, timeZone: timeZone)
        }
        return result
    }

    private static func siteLocalMidnight(
        year: Int,
        month: Int,
        anchorDay: Int,
        calendar: SiteCalendar
    ) -> Date {
        guard let firstOfMonth = calendar.date(from: DateComponents(year: year, month: month, day: 1)) else {
            return Date(timeIntervalSince1970: 0)
        }
        let daysInMonth = calendar.range(of: .day, in: .month, for: firstOfMonth)?.count ?? 28
        let clampedDay = BillingAnchor.day(anchorDay, inMonthOfLength: daysInMonth)
        guard let target = calendar.date(from: DateComponents(year: year, month: month, day: clampedDay)) else {
            return firstOfMonth
        }
        return calendar.startOfDay(for: target)
    }
}

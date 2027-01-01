#if os(WASI)
    import FoundationEssentials
#else
    import Foundation
#endif

/// Converts tariff timeline day keys using a Gregorian calendar in the site's time zone.
public enum RatePlanCalendarDays {
    #if !os(WASI)
        public enum MonthBoundary {
            case first
            case last

            public func date(inMonthOf date: Date, timeZone: SiteZone) -> Date? {
                let calendar = SiteCalendar(siteZone: timeZone)
                guard let month = calendar.dateInterval(of: .month, for: date) else { return nil }
                switch self {
                case .first:
                    return month.start
                case .last:
                    return calendar.date(byAdding: .day, value: -1, to: month.end)
                }
            }
        }

    #endif

    public static func parseYMD(_ ymd: String, in timeZone: SiteZone) -> Date? {
        let parts = ymd.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        let cal = SiteCalendar(siteZone: timeZone)
        let comps = DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12)
        return cal.date(from: comps)
    }

    public static func formatYMD(_ date: Date, in timeZone: SiteZone = .gmt) -> String {
        #if os(WASI)
            return timeZone.localDayString(for: date)
        #else
            return SiteTimeZone(timeZone).localDayString(for: date)
        #endif
    }
}

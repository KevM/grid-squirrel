#if os(WASI)
    import FoundationEssentials

    public typealias SiteZone = SiteTimeZone

    /// FoundationEssentials can do Gregorian arithmetic in GMT. Translate at each
    /// boundary using the site's transitions, never a fixed offset for the whole run.
    struct SiteCalendar: Sendable {
        let timeZone: SiteZone
        private static let utc: Calendar = {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = .gmt
            return calendar
        }()

        init(siteZone: SiteZone) {
            timeZone = siteZone
        }

        private func civil(_ instant: Date) -> Date {
            instant.addingTimeInterval(Double(timeZone.offsetSeconds(at: instant)))
        }

        /// In a fold take the earlier instant. In a gap, Calendar's nextTime
        /// policy picks the first valid instant (including a missing midnight).
        private func instant(_ wall: Date) -> Date {
            let before = timeZone.offsetSeconds(at: wall.addingTimeInterval(-86400))
            let candidate = wall.addingTimeInterval(-Double(before))
            let after = timeZone.offsetSeconds(at: candidate)
            if before == after { return candidate }
            let adjusted = wall.addingTimeInterval(-Double(after))
            if timeZone.offsetSeconds(at: adjusted) == after { return adjusted }
            return timeZone.nextTransition(after: adjusted.addingTimeInterval(-1)) ?? candidate
        }

        func startOfDay(for date: Date) -> Date {
            timeZone.startOfDay(for: date)
        }

        func component(_ component: Calendar.Component, from date: Date) -> Int {
            Self.utc.component(component, from: civil(date))
        }

        func dateComponents(_ parts: Set<Calendar.Component>, from date: Date) -> DateComponents {
            Self.utc.dateComponents(parts, from: civil(date))
        }

        func dateComponents(_ parts: Set<Calendar.Component>, from start: Date, to end: Date) -> DateComponents {
            Self.utc.dateComponents(parts, from: civil(start), to: civil(end))
        }

        func date(from parts: DateComponents) -> Date? {
            Self.utc.date(from: parts).map(instant)
        }

        func range(of smaller: Calendar.Component, in larger: Calendar.Component, for date: Date) -> Range<Int>? {
            Self.utc.range(of: smaller, in: larger, for: civil(date))
        }

        func date(byAdding component: Calendar.Component, value: Int, to date: Date) -> Date? {
            Self.utc.date(byAdding: component, value: value, to: civil(date)).map(instant)
        }

        func date(bySettingHour hour: Int, minute: Int, second: Int, of date: Date) -> Date? {
            var parts = dateComponents([.year, .month, .day], from: date)
            parts.hour = hour
            parts.minute = minute
            parts.second = second
            return self.date(from: parts)
        }
    }
#else
    import Foundation

    public typealias SiteZone = TimeZone
    package typealias SiteCalendar = Calendar

    extension Calendar {
        package init(siteZone: TimeZone) {
            self.init(identifier: .gregorian)
            timeZone = siteZone
        }
    }
#endif

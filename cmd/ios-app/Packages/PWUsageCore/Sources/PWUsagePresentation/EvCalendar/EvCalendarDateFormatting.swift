import Foundation

enum EvCalendarDateFormatting {
    /// How a start reads in a sentence, judged in the site's time zone: "at 7:00 PM", "tomorrow at 7:00 PM",
    /// "Wed at 7:00 PM". A start 7 or more days away adds the date ("Wed, Dec 23 at 7:00 PM"), since a bare
    /// weekday would mean the wrong Wednesday. A start already past says so ("earlier today at 1:00 AM",
    /// "yesterday at 7:00 PM"), so it is never mistaken for one still to come.
    struct StartPhrase: Equatable {
        /// After "Plug in ": "at 7:00 PM", "tomorrow at 7:00 PM", "Wed at 7:00 PM".
        let headline: String
        /// Mid-sentence, lower case: "today at 7:00 PM", "tomorrow at 7:00 PM", "Wed at 7:00 PM".
        let inline: String
        /// A short line on its own, with no "at" so it fits a menu: "Today 7:00 PM", "Tomorrow 7:00 PM",
        /// "Wed 7:00 PM".
        let menu: String
    }

    static func startPhrase(_ iso: String, timeZoneID: String, now: Date, locale: Locale) -> StartPhrase {
        guard let date = parseISO(iso) else { return StartPhrase(headline: iso, inline: iso, menu: iso) }
        let timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let time = formattedTime(date, timeZone: timeZone, locale: locale)
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: now), to: cal.startOfDay(for: date)).day ?? 0
        func dated(_ style: Date.FormatStyle) -> String {
            var style = style
            style.timeZone = timeZone
            return style.format(date)
        }
        if date < now {
            switch days {
            case 0:
                return StartPhrase(headline: "earlier today at \(time)", inline: "earlier today at \(time)",
                                   menu: "Earlier today \(time)")
            case -1:
                return StartPhrase(headline: "yesterday at \(time)", inline: "yesterday at \(time)",
                                   menu: "Yesterday \(time)")
            default:
                let day = dated(Date.FormatStyle(locale: locale).weekday(.abbreviated).month(.abbreviated).day())
                return StartPhrase(headline: "\(day) at \(time)", inline: "\(day) at \(time)", menu: "\(day) \(time)")
            }
        }
        switch days {
        case 0:
            return StartPhrase(headline: "at \(time)", inline: "today at \(time)", menu: "Today \(time)")
        case 1:
            return StartPhrase(headline: "tomorrow at \(time)", inline: "tomorrow at \(time)",
                               menu: "Tomorrow \(time)")
        default:
            let day = days >= 7
                ? dated(Date.FormatStyle(locale: locale).weekday(.abbreviated).month(.abbreviated).day())
                : dated(Date.FormatStyle(locale: locale).weekday(.abbreviated))
            return StartPhrase(headline: "\(day) at \(time)", inline: "\(day) at \(time)", menu: "\(day) \(time)")
        }
    }

    /// `start <= now < end`; false when either time doesn't parse.
    static func isWithin(start: String, end: String, now: Date) -> Bool {
        guard let start = parseISO(start), let end = parseISO(end) else { return false }
        return start <= now && now < end
    }

    static func shortSessionTime(_ iso: String, timeZoneID: String, locale: Locale) -> String {
        guard let date = parseISO(iso) else { return iso }
        let timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
        var style = Date.FormatStyle(locale: locale).weekday(.abbreviated).hour().minute()
        style.timeZone = timeZone
        return style.format(date)
    }

    static func coveredThrough(_ isoDate: String, locale: Locale) -> String? {
        let parts = isoDate.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let comps = DateComponents(
            calendar: calendar, timeZone: .gmt,
            year: parts[0], month: parts[1], day: parts[2], hour: 12
        )
        guard let date = calendar.date(from: comps) else { return nil }
        var style = Date.FormatStyle(locale: locale).weekday(.abbreviated).month(.abbreviated).day()
        style.timeZone = .gmt
        return style.format(date)
    }

    static func parseISO(_ iso: String) -> Date? {
        let withFrac = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let plain = Date.ISO8601FormatStyle(includingFractionalSeconds: false)
        return (try? withFrac.parse(iso)) ?? (try? plain.parse(iso))
    }

    private static func formattedTime(_ date: Date, timeZone: TimeZone, locale: Locale) -> String {
        var style = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale)
        style.timeZone = timeZone
        return style.format(date)
    }
}

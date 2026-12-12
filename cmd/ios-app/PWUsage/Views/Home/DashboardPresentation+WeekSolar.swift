import Foundation
import PWUsageCore

/// Copy for the Home "Next 7 days" solar card.
extension DashboardPresentation {
    /// "Solar should cover about 86% of your usual use", or without a usual-use figure the biggest day:
    /// "Up to 33 kWh of solar a day this week".
    static func weekSolarSummary(_ outlook: WeekSolarOutlook) -> String {
        if let ratio = outlook.coverageRatio {
            return "Solar should cover about \(Int((ratio * 100).rounded()))% of your usual use"
        }
        let peak = outlook.days.map(\.solarKwh).max() ?? 0
        return "Up to \(Int(peak.rounded())) kWh of solar a day this week"
    }

    /// One bar for VoiceOver: "Tuesday, about 9 kWh of solar, under your usual 28". Faded and partly covered
    /// days say so, since a bar's opacity and height carry that only for sighted readers.
    static func weekSolarDayLabel(
        _ day: WeekSolarOutlook.Day, usualDailyUseKwh: Double?, timeZone: TimeZone, locale: Locale = .current
    ) -> String {
        var parts = [
            day.dayStart.formatted(Date.FormatStyle(locale: locale, timeZone: timeZone).weekday(.wide)),
            "about \(Int(day.solarKwh.rounded())) kWh of solar"
        ]
        if let usual = usualDailyUseKwh, usual > 0 {
            let comparison = day.solarKwh < usual ? "under" : "over"
            parts.append("\(comparison) your usual \(Int(usual.rounded()))")
        }
        if !day.isComplete { parts.append("partial forecast") }
        if day.isFaded { parts.append("forecast less certain") }
        return parts.joined(separator: ", ")
    }

    /// The card as one VoiceOver summary, for the heading read before the bars.
    static func weekSolarAccessibilitySummary(_ outlook: WeekSolarOutlook) -> String {
        "Next 7 days. \(weekSolarSummary(outlook))"
    }
}

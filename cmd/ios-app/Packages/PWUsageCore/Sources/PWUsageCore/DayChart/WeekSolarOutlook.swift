#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// Solar forecast for tomorrow through day +7, summed per site-local day. Pure: the caller supplies
/// the forecast intervals, usual daily use and the clock.
public struct WeekSolarOutlook: Equatable, Sendable {
    public struct Day: Equatable, Sendable {
        public let dayStart: Date
        public let solarKwh: Double
        /// How much Smart Shift trusts this day's forecast (`LoadTimingForecastEstimator.forecastDayWeights`,
        /// indexed from today). Day +7 sits past Smart Shift's forecast window and takes the last tier.
        public let forecastWeight: Double
        /// Less than fully trusted: drawn lighter, and VoiceOver says so.
        public var isFaded: Bool { forecastWeight < 1 }
        /// The forecast intervals contiguously cover the whole local day.
        public let isComplete: Bool
    }

    /// A day above `usual × overDayFactor` counts as over.
    public static let overDayFactor = 1.25
    /// A day below `usual × underDayFactor` counts as under.
    public static let underDayFactor = 0.5

    private static let dayCount = 7

    /// Covered days only, in order: tomorrow first.
    public let days: [Day]
    public let usualDailyUseKwh: Double?

    /// Σ solar over `days` divided by usual use × `days.count`; nil without usual use.
    public var coverageRatio: Double? {
        guard let usual = positiveUsualUse, !days.isEmpty else { return nil }
        return days.reduce(0) { $0 + $1.solarKwh } / (usual * Double(days.count))
    }

    public var overDays: Int {
        guard let usual = positiveUsualUse else { return 0 }
        return days.count { $0.solarKwh > usual * Self.overDayFactor }
    }

    public var underDays: Int {
        guard let usual = positiveUsualUse else { return 0 }
        return days.count { $0.solarKwh < usual * Self.underDayFactor }
    }

    /// nil when no day from tomorrow on has any forecast production.
    public init?(intervals: [SolarForecastInterval], usualDailyUseKwh: Double?, timeZone: TimeZone, now: Date) {
        let zone = SiteTimeZone(timeZone)
        var days: [Day] = []
        for offset in 1 ... Self.dayCount {
            let start = zone.startOfDay(addingDays: offset, to: now)
            let end = zone.startOfDay(addingDays: offset + 1, to: now)
            let covering = intervals.filter { $0.periodEnd > start && $0.periodStart < end }
            guard !covering.isEmpty else { continue }
            let solarKwh = Self.kwh(covering, from: start, to: end)
            let isComplete = Self.isComplete(covering, from: start, to: end)
            // A night sliver at the end of the window is not a day worth a bar.
            guard isComplete || solarKwh > 0 else { continue }
            days.append(Day(
                dayStart: start,
                solarKwh: solarKwh,
                forecastWeight: Self.forecastWeight(dayOffset: offset),
                isComplete: isComplete
            ))
        }
        guard days.contains(where: { $0.solarKwh > 0 }) else { return nil }
        self.days = days
        self.usualDailyUseKwh = usualDailyUseKwh
    }

    /// Smart Shift's trust in the forecast for the day `dayOffset` days from today, with days past its
    /// table taking the last tier. The week card and the day screen shade future days by it.
    public static func forecastWeight(dayOffset: Int) -> Double {
        let weights = LoadTimingForecastEstimator.forecastDayWeights
        return weights[min(max(dayOffset, 0), weights.count - 1)]
    }

    private var positiveUsualUse: Double? {
        guard let usualDailyUseKwh, usualDailyUseKwh > 0 else { return nil }
        return usualDailyUseKwh
    }

    private static func kwh(_ intervals: [SolarForecastInterval], from start: Date, to end: Date) -> Double {
        intervals.reduce(0) { total, interval in
            let overlap = min(interval.periodEnd, end).timeIntervalSince(max(interval.periodStart, start))
            return total + interval.powerKw * max(overlap, 0) / 3600
        }
    }

    private static func isComplete(_ intervals: [SolarForecastInterval], from start: Date, to end: Date) -> Bool {
        var covered = start
        for interval in intervals.sorted(by: { $0.periodStart < $1.periodStart }) {
            if covered >= end { break }
            guard interval.periodStart <= covered else { return false }
            covered = max(covered, min(interval.periodEnd, end))
        }
        return covered >= end
    }
}

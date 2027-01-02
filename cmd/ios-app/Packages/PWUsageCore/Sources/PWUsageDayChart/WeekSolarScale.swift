import Foundation

public struct WeekSolarScale: Sendable {
    public static let certaintyTiers = Array(Set(LoadTimingForecastEstimator.forecastDayWeights)).sorted(by: >)
    public let domain: ClosedRange<Double>

    public init(outlook: WeekSolarOutlook) {
        let peak = max(outlook.days.map(\.solarKwh).max() ?? 0, outlook.usualDailyUseKwh ?? 0)
        domain = 0 ... max(peak, 1) * 1.15
    }

    /// The date stays unique even when two weekday abbreviations match.
    public static func key(_ day: WeekSolarOutlook.Day) -> String {
        String(day.dayStart.timeIntervalSince1970)
    }
}

#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// The household's usual daily use: the median home kWh over recent complete days, read from the
/// on-device history. Today is never counted, since it is still filling in.
public enum UsualDailyUse {
    public static let windowDays = 28
    public static let minimumDays = 7
    public static let maximumMissingSlots = 3

    /// Median kWh of the complete site-local days in the 28 days before today, or `nil` with fewer
    /// than seven of them, so a thin history never reads as a usual day of 0 kWh.
    public static func medianKwh(days: [EnergyFlowDay], now: Date, timeZone: TimeZone) -> Double? {
        let siteZone = SiteTimeZone(timeZone)
        let todayStart = siteZone.startOfDay(for: now)
        let windowStart = siteZone.startOfDay(addingDays: -windowDays, to: now)
        let totals = days
            .filter { $0.dayStart >= windowStart && $0.dayStart < todayStart }
            .filter { $0.loadWh.count(where: { $0 == nil }) <= maximumMissingSlots }
            .map { DayEnergyTotals.sum($0).loadWh / 1000 }
            .sorted()
        guard totals.count >= minimumDays else { return nil }
        let middle = totals.count / 2
        if totals.count.isMultiple(of: 2) {
            return (totals[middle - 1] + totals[middle]) / 2
        }
        return totals[middle]
    }
}

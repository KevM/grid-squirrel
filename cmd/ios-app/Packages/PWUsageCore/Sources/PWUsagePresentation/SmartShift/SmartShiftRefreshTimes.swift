import Foundation
import PWUsageCore

/// When the page re-evaluates itself without being asked: the recommended start arriving, a rate period
/// changing, a planned charge starting or ending, or a plan running out (`planExpiry`: a charge window's end,
/// or a new day in the site's zone), which also fetches a new plan.
enum SmartShiftRefreshTimes {
    static func next(comparison: LoadTimingForecastEstimator.Comparison?, plan: EvVehicleChargePlan?,
                     planExpiry: Date? = nil, now: Date) -> Date? {
        let charges = (plan?.sessions ?? []).flatMap { [$0.startAt, $0.endAt] }
        let planTimes = charges.compactMap(EvCalendarDateFormatting.parseISO).filter { $0 > now }
        let comparisonTime = SmartShiftPresentation.nextRefresh(comparison: comparison, now: now)
        return (planTimes + [comparisonTime, planExpiry.flatMap { $0 > now ? $0 : nil }].compactMap(\.self)).min()
    }
}

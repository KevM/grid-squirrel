import Foundation
import PWUsageCore

/// Read the same site-local dates that the median calculation accepts.
/// The history store uses inclusive bounds, so the last key is yesterday's midnight.
struct UsualUseWindow: Sendable {
    let scope: SolarForecastSiteScope
    let timeZone: TimeZone
    let today: Date
    let firstDay: Date
    let lastDay: Date

    init(scope: SolarForecastSiteScope, timeZone: TimeZone, now: Date) {
        self.scope = scope
        self.timeZone = timeZone
        let zone = SiteTimeZone(timeZone)
        today = zone.startOfDay(for: now)
        firstDay = zone.startOfDay(addingDays: -UsualDailyUse.windowDays, to: now)
        lastDay = zone.startOfDay(addingDays: -1, to: now)
    }

    func isCurrent(at date: Date, timeZone: TimeZone?) -> Bool {
        self.timeZone == timeZone && SiteTimeZone(self.timeZone).startOfDay(for: date) == today
    }

    /// An empty window clears the estimate. A failed read must leave it untouched.
    func median(in history: SolarHistoryStore) async throws -> Double? {
        let days = try await history.flowDaysSkippingIncomplete(scope: scope, from: firstDay, to: lastDay)
        return UsualDailyUse.medianKwh(days: days, now: today, timeZone: timeZone)
    }
}

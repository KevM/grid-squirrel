import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Publishes `usualDailyUseKwh` from the 28 complete site-local days before today in the history store.
    /// Publishes `nil` when the site, its time zone or seven complete days are unknown.
    func refreshUsualDailyUse() async {
        let generation = siteGeneration
        guard let timeZone = knownSiteTimeZone, let accountScopeID else {
            usualDailyUseKwh = nil
            return
        }
        let currentNow = now()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let todayStart = calendar.startOfDay(for: currentNow)
        guard let windowStart = calendar.date(byAdding: .day, value: -UsualDailyUse.windowDays, to: todayStart),
              let yesterdayStart = calendar.date(byAdding: .day, value: -1, to: todayStart) else {
            usualDailyUseKwh = nil
            return
        }
        let scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: selectedSiteID)
        // Stops at yesterday: today's partial record would otherwise make the whole window read as nil.
        let days = try? await history.flowDays(scope: scope, from: windowStart, to: yesterdayStart)
        guard generation == siteGeneration, !Task.isCancelled else { return }
        usualDailyUseKwh = days.flatMap {
            UsualDailyUse.medianKwh(days: $0, now: currentNow, timeZone: timeZone)
        }
    }
}

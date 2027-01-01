import Foundation
import PWUsageCore

extension DashboardCoordinator {
    func refreshUsualDailyUse() async {
        guard let timeZone = knownSiteTimeZone, let accountScopeID else {
            usualDailyUseKwh = nil
            return
        }
        let generation = siteGeneration
        let scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: selectedSiteID)
        let window = UsualUseWindow(scope: scope, timeZone: timeZone, now: now())
        do {
            let estimate = try await window.median(in: history)
            guard generation == siteGeneration, !Task.isCancelled,
                  window.isCurrent(at: now(), timeZone: knownSiteTimeZone) else { return }
            usualDailyUseKwh = estimate
        } catch {
            // A failed disk read cannot tell us whether the home still has enough samples.
            return
        }
    }
}

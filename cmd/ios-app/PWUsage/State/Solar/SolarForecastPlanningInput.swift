import Foundation
import PWUsageCore

/// The bill and household profile are read concurrently. Keep their fallback
/// diagnostics separate from provider failures and match both to the selected home.
struct SolarForecastPlanningInput {
    typealias Context = LoadTimingForecastEstimator.PlanningContext
    enum Resolution {
        case ready(Context, TimeZone)
        case unavailable(SolarForecastUnavailableReason)
    }

    let context: Context?
    let unavailableReason: SolarForecastUnavailableReason?
    let billSucceeded: Bool
    let billSiteID: String?
    let billTimeZone: String?

    func resolve(for siteID: String) -> Resolution {
        guard billSucceeded else { return .unavailable(unavailableReason ?? .billUnavailable) }
        guard let context else { return .unavailable(unavailableReason ?? .contextUnavailable) }
        guard billSiteID == siteID, billTimeZone == context.timeZone,
              let zone = TimeZone(identifier: context.timeZone) else {
            return .unavailable(unavailableReason ?? .siteMismatch)
        }
        return .ready(context, zone)
    }
}

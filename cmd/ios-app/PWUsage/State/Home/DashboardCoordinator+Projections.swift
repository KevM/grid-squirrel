import Foundation
import PWUsageCore

/// Local projections derived from `SiteStore` / `DashboardCoordinator` primitives via `PWUsageCore`.
extension DashboardCoordinator {
    private var pricing: DashboardPricing {
        DashboardPricing(
            today: today.response, bill: bill.response, timeline: activeTariffTimeline,
            metadata: siteStore?.metadata(siteID: selectedSiteID), billingDay: billingDay
        )
    }

    var knownSiteTimeZone: TimeZone? { pricing.knownSiteTimeZone }

    var siteTimeZoneIdentifier: String {
        knownSiteTimeZone?.identifier ?? "UTC"
    }

    var siteTimeZone: TimeZone? {
        knownSiteTimeZone ?? .gmt
    }

    var siteCurrency: String { pricing.siteCurrency }

    var activeTariffTimeline: SiteTariffsTimelineResponse? {
        tariffs.response ?? savingsTimeline
    }

    var todaySummary: TodayEnergySummary? {
        today.response?.day.map(TodayEnergySummary.init(day:))
    }

    var todayEnergyDataThrough: Date? {
        todaySummary?.energyDataThrough
    }

    var todayHistoryRefreshStatus: MobileHistoryRefreshStatus? {
        today.isRestored ? nil : today.response?.status
    }

    func todayCost() -> TodayEnergyCost? { pricing.todayCost() }

    func loadTimingProjection(at date: Date) -> ActiveLoadTimingProjection.Result {
        pricing.loadTimingProjection(at: date)
    }
}

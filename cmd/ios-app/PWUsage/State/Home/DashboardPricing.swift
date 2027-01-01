import Foundation
import PWUsageCore

/// Resolve local costs and active rates from one snapshot of the selected home's inputs.
struct DashboardPricing {
    let today: SiteTodayState?
    let bill: MobileBillResponse?
    let timeline: SiteTariffsTimelineResponse?
    let metadata: SiteStoreSnapshot.Metadata?
    let billingDay: Int

    var knownSiteTimeZone: TimeZone? {
        if let today { return today.timeZone }
        let identifier = bill?.site.timezone ?? timeline?.timezone ?? metadata?.timezone
        return identifier.flatMap(TimeZone.init(identifier:))
    }

    var siteCurrency: String {
        bill?.currentBill.currency ?? timeline?.currency ?? metadata?.currency ?? "USD"
    }

    func todayCost() -> TodayEnergyCost? {
        guard let day = today?.day,
              let timeline else {
            return nil
        }
        return TodayCostCalculator.cost(
            day: day,
            timeline: timeline,
            currency: siteCurrency,
            timeZone: knownSiteTimeZone ?? .gmt
        )
    }

    func loadTimingProjection(at date: Date) -> ActiveLoadTimingProjection.Result {
        if let timeline {
            return ActiveLoadTimingProjection.evaluate(
                from: timeline,
                bill: bill,
                today: today?.day,
                billingDay: billingDay,
                at: date
            )
        }
        guard let loadTiming = bill?.loadTiming else {
            return ActiveLoadTimingProjection.Result(activeTariff: nil, activeLoadTiming: nil)
        }
        return Self.fallback(
            from: loadTiming, tariffName: bill?.currentBill.periods.first?.tariffName,
            through: bill?.sources.energyDataThrough
        )
    }

    static func fallback(
        from loadTiming: LoadTiming, tariffName: String?, through: Date?
    ) -> ActiveLoadTimingProjection.Result {
        guard loadTiming.hasTariff else {
            return ActiveLoadTimingProjection.Result(activeTariff: nil, activeLoadTiming: nil)
        }
        let activePeriod = loadTiming.periods.first(where: \.isActive)
            ?? loadTiming.pricingPeriods.first(where: \.isActive)
        let activeTiming = activePeriod.map { period in
            ActiveLoadTiming(
                periodName: period.name,
                buyRate: period.buyRate,
                sellRate: period.sellRate,
                marginalCost: period.marginalCost,
                basis: period.basis,
                balanceKwh: period.basis == "unobserved" ? nil : period.cycleNetExportKwh,
                energyDataThrough: through
            )
        }
        let label = tariffName ?? "Tariff"
        return ActiveLoadTimingProjection.Result(activeTariff: label, activeLoadTiming: activeTiming)
    }
}

import Foundation
import PWUsageCore

extension SmartShiftPass {
    struct Planning {
        let response: MobileBillResponse
        let refreshUnavailable: Bool
        let forecast: EvForecastModel
        let solar: LoadTimingForecastPresentation.Inputs
        let automatic: Bool
        let layout: MobileSolarLayoutResponse?
        let intervals: [SolarForecastInterval]?
        let context: LoadTimingForecastEstimator.PlanningContext?

        /// Price every job against the same bill, forecast and household history.
        @MainActor
        func plan(selected: LoadProfile?, jobs: [LoadProfile]) -> SmartShiftPass? {
            guard let job = selected else { return nil }
            let timing = response.loadTiming ?? LoadTiming(
                hasTariff: false, hasCycleData: false, activeIsCheapest: false, periods: [], pricingPeriods: [],
                tariffTimeline: [], nextCheaper: nil, nextCheaperPhrase: nil, nextStartPhraseByKey: [:])
            let now = solar.now
            let currencyCode = response.currentBill.currency
            let timeZone = response.site.timezone
            let availability = LoadTimingForecastPresentation.forecastAvailability(
                solar, usesAutomaticForecast: automatic, automaticStatus: layout)
            let evaluate = SmartShiftPresentation.evaluator(.init(
                now: now, timing: timing, forecast: availability, intervals: intervals, context: context,
                balanceSourceTime: response.sources.energyDataThrough, billingCycleEnd: response.currentBill.cycleEnd,
                currencyCode: currencyCode, timeZone: timeZone
            ))
            let screenInputs = SmartShiftPresentation.ScreenInputs(
                timing: timing, now: now, billingCycleEnd: response.currentBill.cycleEnd,
                currencyCode: currencyCode, timeZone: timeZone)
            let pricing = SmartShiftJobPricing(
                evaluate: evaluate, screen: screenInputs, refreshUnavailable: refreshUnavailable,
                forecastState: forecast.state, now: now, evTrips: forecast.tripCache.trips,
                tripsAreKnown: forecast.tripCache.knowsTrips(for: forecast.live), refreshFailed: forecast.refreshFailed)
            return SmartShiftPass.make(
                job: job, jobs: jobs, pricing: pricing,
                diagnostics: .init(balanceSourceTime: response.sources.energyDataThrough,
                                   intervals: intervals, context: context))
        }
    }
}

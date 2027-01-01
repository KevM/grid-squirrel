import Foundation
import PWUsageCore

/// The on-device estimate's own arithmetic, captured with the sheet.
struct SmartShiftEstimateDetails {
    let comparison: LoadTimingForecastEstimator.Comparison?
    let rows: [PeriodRow]
    let breakdowns: [CostBreakdown]
    /// Why a cheaper start isn't suggested, when the safety rule turned one down.
    var ruledOutNote: String?
    /// Present only when the solar forecast priced this comparison.
    let forecastFetchedAt: Date?
    let contextAsOf: Date?

    static func make(
        job: LoadProfile, evaluation: SmartShiftEvaluation, screen: SmartShiftPresentation.ScreenInputs,
        picked: SmartShiftChoiceID?, forecast: (fetchedAt: Date?, contextAsOf: Date?)
    ) -> SmartShiftEstimateDetails {
        let comparison = evaluation.result.comparison
        let usedForecast = evaluation.forecast == .ready
        var breakdowns: [CostBreakdown] = []
        var ruledOutNote: String?
        if let comparison {
            breakdowns = SmartShiftPresentation.costBreakdowns(.init(
                comparison: comparison, profile: job, timing: screen.timing, now: screen.now,
                billingCycleEnd: screen.billingCycleEnd, currencyCode: screen.currencyCode,
                timeZone: screen.timeZone))
            ruledOutNote = SmartShiftPresentation.ruledOutNote(
                comparison: comparison, profile: job, timing: screen.timing, now: screen.now,
                timeZone: screen.timeZone)
        }
        return SmartShiftEstimateDetails(
            comparison: comparison,
            rows: SmartShiftPresentation.periodRows(timing: screen.timing, currencyCode: screen.currencyCode),
            breakdowns: SmartShiftPresentation.breakdowns(breakdowns, leading: picked ?? .recommended),
            ruledOutNote: ruledOutNote,
            forecastFetchedAt: usedForecast ? forecast.fetchedAt : nil,
            contextAsOf: usedForecast ? forecast.contextAsOf : nil)
    }
}

/// What the sheet says about where its numbers come from, for both kinds of content.
struct SmartShiftDetailsFooter: Equatable {
    struct Attribution: Equatable {
        let text: String
        let url: URL?
    }

    /// How old the energy data is, shown as words that tick with the clock.
    struct Freshness: Equatable {
        let isUnavailable: Bool
        let energyDataThrough: Date?
    }

    var billingCycle: String?
    var energyThrough: String?
    var freshness: Freshness?
    var calculated: String?
    var lastCalendarSync: String?
    var forecastNotes: [SmartShiftVerdict.Note] = []
    var attribution: Attribution?

    /// "Calendar last synced Dec 10, 2026 at 2:03 PM", in the site's time zone; nil when it never synced.
    static func calendarSyncLine(_ iso: String?, timeZoneID: String, locale: Locale = .current) -> String? {
        guard let iso, let date = EvCalendarDateFormatting.parseISO(iso) else { return nil }
        var style = Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale)
        style.timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
        return "Calendar last synced \(style.format(date))"
    }
}

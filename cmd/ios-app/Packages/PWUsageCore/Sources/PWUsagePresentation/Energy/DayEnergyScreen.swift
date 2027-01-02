import Foundation
import PWUsageCore

/// Both orientations use one chart decision. The landscape header reads the same
/// model as its chart, including while browsing a forecast or waiting for a day.
enum DayEnergyScreen {
    case loading
    case empty
    case chart(DayChartModel, [DayChartRateBand])

    init(
        request: DayHistoryRequest, history: DayHistory, live: @autoclosure () -> EnergyFlowDay?,
        intervals: @autoclosure () -> [SolarForecastInterval],
        pattern: @autoclosure () -> LoadTimingForecastEstimator.PlanningContext?,
        dailyUse: @autoclosure () -> Double?, todayBands: @autoclosure () -> [DayChartRateBand],
        historicalBands: (EnergyFlowDay) -> [DayChartRateBand], now: Date
    ) {
        if history.isLoading(request) {
            self = .loading
            return
        }
        if request.isFuture {
            let forecast = DayEnergyContent.future(
                request, intervals: intervals(), pattern: pattern(), dailyUse: dailyUse())
            self = DayEnergyContent.showsChart(forecast) ? .chart(forecast, []) : .empty
            return
        }
        guard let day = history.readings(for: request, live: request.isToday ? live() : nil) else {
            self = .empty
            return
        }
        let model = DayEnergyContent.readings(
            request, day: day, intervals: request.isToday ? intervals() : [], now: now)
        guard DayEnergyContent.showsChart(model) else {
            self = .empty
            return
        }
        self = .chart(model, request.isToday ? todayBands() : historicalBands(day))
    }

    var measuredTotals: DayEnergyTotals? {
        guard case .chart(let model, _) = self, model.hasReadings else { return nil }
        return model.totals
    }

    func readout(at time: Date?, filter: DayChartFilter, timeZone: TimeZone) -> DayEnergyPresentation.Readout? {
        guard case .chart(let model, _) = self, let time else { return nil }
        return DayEnergyPresentation.readout(
            selection: model.selection(at: time), timeZone: timeZone,
            visibleSeries: filter.visibleSeries, includeForecast: filter.showsSolarForecast
        )
    }

    static func zoomLabel(_ range: ClosedRange<Date>?, timeZone: TimeZone) -> String? {
        guard let range else { return nil }
        let style = Date.FormatStyle(date: .omitted, time: .shortened, timeZone: timeZone)
        return "\(range.lowerBound.formatted(style)) – \(range.upperBound.formatted(style))"
    }

    static func swipeOffset(_ translation: Double, canStepForward: Bool) -> Double {
        translation < 0 && !canStepForward ? translation * 0.2 : translation
    }
}

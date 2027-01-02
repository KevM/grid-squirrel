import Foundation

/// Both orientations use one chart decision. The landscape header reads the same
/// model as its chart, including while browsing a forecast or waiting for a day.
public enum DayEnergyScreen: Sendable {
    case loading
    case empty
    case chart(DayChartModel, [DayChartRateBand])

    public init(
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
            let forecast = DayChartModel(
                futureDayStart: request.day, forecast: intervals(), usualUse: pattern(),
                usualDailyUseKwh: dailyUse(), timeZone: request.scope.timeZone)
            self = forecast.expectedTotals != nil && !forecast.forecast.isEmpty ? .chart(forecast, []) : .empty
            return
        }
        guard let day = history.readings(for: request, live: request.isToday ? live() : nil) else {
            self = .empty
            return
        }
        let model = DayChartModel(
            day: day, forecast: request.isToday ? intervals() : [], now: now, timeZone: request.scope.timeZone)
        guard model.hasReadings else {
            self = .empty
            return
        }
        self = .chart(model, request.isToday ? todayBands() : historicalBands(day))
    }

    public var measuredTotals: DayEnergyTotals? {
        guard case .chart(let model, _) = self, model.hasReadings else { return nil }
        return model.totals
    }

    public static func swipeOffset(_ translation: Double, canStepForward: Bool) -> Double {
        translation < 0 && !canStepForward ? translation * 0.2 : translation
    }
}

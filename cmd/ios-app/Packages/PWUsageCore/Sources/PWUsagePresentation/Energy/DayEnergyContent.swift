import Foundation
import PWUsageCore

enum DayEnergyContent {
    struct EmptyState {
        let symbol: String
        let title: String
        let message: String
    }

    static func future(
        _ request: DayHistoryRequest, intervals: [SolarForecastInterval],
        pattern: LoadTimingForecastEstimator.PlanningContext?, dailyUse: Double?
    ) -> DayChartModel {
        DayChartModel(futureDayStart: request.day, forecast: intervals, usualUse: pattern,
                      usualDailyUseKwh: dailyUse, timeZone: request.scope.timeZone)
    }

    static func readings(
        _ request: DayHistoryRequest, day: EnergyFlowDay, intervals: [SolarForecastInterval], now: Date
    ) -> DayChartModel {
        DayChartModel(day: day, forecast: request.isToday ? intervals : [], now: now, timeZone: request.scope.timeZone)
    }

    static func showsChart(_ model: DayChartModel) -> Bool {
        if model.isFuture { return model.expectedTotals != nil && !model.forecast.isEmpty }
        return model.hasReadings
    }

    static func empty(_ request: DayHistoryRequest, dateTitle: @autoclosure () -> String) -> EmptyState {
        if request.isFuture {
            return EmptyState(symbol: "sun.max", title: "No forecast yet",
                              message: "The solar forecast for this day appears here once it is available.")
        }
        return EmptyState(
            symbol: "chart.xyaxis.line",
            title: request.isToday ? "No energy data yet" : "No energy data",
            message: request.isToday
                ? "Today's readings appear here once your Powerwall reports them."
                : "No readings were recorded for \(dateTitle()).")
    }
}

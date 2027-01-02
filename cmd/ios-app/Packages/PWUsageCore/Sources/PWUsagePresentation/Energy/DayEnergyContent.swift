import Foundation
import PWUsageCore

enum DayEnergyContent {
    struct EmptyState {
        let symbol: String
        let title: String
        let message: String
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

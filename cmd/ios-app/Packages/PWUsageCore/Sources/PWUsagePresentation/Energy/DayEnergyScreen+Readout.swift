import Foundation
import PWUsageCore

extension DayEnergyScreen {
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
}

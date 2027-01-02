import Foundation
import PWUsageCore

/// The Home preview always shows every series. Interactive plots, overlays,
/// axes and readouts all use the same filter and visible time range.
struct DayChartDisplay {
    enum Chart { case power, soc }

    struct Expansion: Equatable {
        let power: Bool
        let soc: Bool

        func toggling(_ chart: Chart) -> Self {
            switch chart {
            case .power: Self(power: !power, soc: power || soc)
            case .soc: Self(power: power || soc, soc: !soc)
            }
        }
    }

    let model: DayChartModel
    let compact: Bool
    let isDashboard: Bool
    let activeFilter: DayChartFilter
    let selectedTime: Date?
    let visibleRange: ClosedRange<Date>?
    let expanded: Expansion

    var showExpectedUseLine: Bool { compact || activeFilter.visibleSeries.contains(.usage) }
    var fullXDomain: ClosedRange<Date> { model.dayStart ... model.axisEnd }
    var activeXDomain: ClosedRange<Date> { compact ? fullXDomain : (visibleRange ?? fullXDomain) }
    var isZoomed: Bool { visibleRange != nil }
    var spanHours: Double { activeXDomain.upperBound.timeIntervalSince(activeXDomain.lowerBound) / 3600 }

    var series: [DayChartSeries] {
        compact ? DayChartSeries.allCases : DayChartSeries.allCases.filter { activeFilter.visibleSeries.contains($0) }
    }

    var showCoveredArea: Bool {
        compact || (activeFilter.visibleSeries.contains(.solar) && activeFilter.visibleSeries.contains(.usage))
    }

    var showForecastLine: Bool { compact || activeFilter.showsSolarForecast }
    var hasSocDisclosure: Bool { !compact && !isDashboard && !model.isFuture && model.hasBatterySoc }
    var showPowerChart: Bool { compact || !hasSocDisclosure || expanded.power }
    var showSocChart: Bool { hasSocDisclosure && expanded.soc }

    var selection: DayChartSelection? {
        guard !compact, let selectedTime else { return nil }
        return model.selection(at: selectedTime)
    }

    var socDisplayPercent: String? {
        if let selected = selection?.batterySoc {
            return "\(Int(selected.rounded()))%"
        }
        if let latest = model.points.last(where: { $0.batterySoc != nil })?.batterySoc {
            return "\(Int(latest.rounded()))%"
        }
        return nil
    }

    /// Full chart scales to whichever series are toggled on; preview matches all series.
    var yDomain: ClosedRange<Double> {
        if compact { return model.yDomain }
        return model.yDomain(for: activeFilter.visibleSeries, includeForecast: activeFilter.showsSolarForecast)
    }

    func accessibilitySummary(dayLabel: String) -> String {
        guard let expected = model.expectedTotals else {
            return DayEnergyPresentation.accessibilitySummary(totals: model.totals, dayLabel: dayLabel)
        }
        return DayEnergyPresentation.accessibilitySummary(expected: expected, weekday: dayLabel)
    }
}

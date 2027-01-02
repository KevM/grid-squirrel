import Foundation

/// The Home preview always shows every series. Interactive plots, overlays,
/// axes and readouts all use the same filter and visible time range.
public struct DayChartDisplay: Sendable {
    public enum Chart { case power, soc }

    public struct Expansion: Equatable, Sendable {
        public let power: Bool
        public let soc: Bool

        public init(power: Bool, soc: Bool) {
            self.power = power
            self.soc = soc
        }

        public func toggling(_ chart: Chart) -> Self {
            switch chart {
            case .power: Self(power: !power, soc: power || soc)
            case .soc: Self(power: power || soc, soc: !soc)
            }
        }
    }

    public let model: DayChartModel
    public let compact: Bool
    public let isDashboard: Bool
    public let activeFilter: DayChartFilter
    public let selectedTime: Date?
    public let visibleRange: ClosedRange<Date>?
    public let expanded: Expansion

    public init(
        model: DayChartModel, compact: Bool, isDashboard: Bool, activeFilter: DayChartFilter,
        selectedTime: Date?, visibleRange: ClosedRange<Date>?, expanded: Expansion
    ) {
        self.model = model
        self.compact = compact
        self.isDashboard = isDashboard
        self.activeFilter = activeFilter
        self.selectedTime = selectedTime
        self.visibleRange = visibleRange
        self.expanded = expanded
    }

    public var showExpectedUseLine: Bool { compact || activeFilter.visibleSeries.contains(.usage) }
    public var fullXDomain: ClosedRange<Date> { model.dayStart ... model.axisEnd }
    public var activeXDomain: ClosedRange<Date> { compact ? fullXDomain : (visibleRange ?? fullXDomain) }
    public var isZoomed: Bool { visibleRange != nil }
    public var spanHours: Double { activeXDomain.upperBound.timeIntervalSince(activeXDomain.lowerBound) / 3600 }

    public var series: [DayChartSeries] {
        compact ? DayChartSeries.allCases : DayChartSeries.allCases.filter { activeFilter.visibleSeries.contains($0) }
    }

    public var showCoveredArea: Bool {
        compact || (activeFilter.visibleSeries.contains(.solar) && activeFilter.visibleSeries.contains(.usage))
    }

    public var showForecastLine: Bool { compact || activeFilter.showsSolarForecast }
    public var hasSocDisclosure: Bool { !compact && !isDashboard && !model.isFuture && model.hasBatterySoc }
    public var showPowerChart: Bool { compact || !hasSocDisclosure || expanded.power }
    public var showSocChart: Bool { hasSocDisclosure && expanded.soc }

    public var selection: DayChartSelection? {
        guard !compact, let selectedTime else { return nil }
        return model.selection(at: selectedTime)
    }

    public var socDisplayPercent: String? {
        if let selected = selection?.batterySoc {
            return "\(Int(selected.rounded()))%"
        }
        if let latest = model.points.last(where: { $0.batterySoc != nil })?.batterySoc {
            return "\(Int(latest.rounded()))%"
        }
        return nil
    }

    /// Full chart scales to whichever series are toggled on; preview matches all series.
    public var yDomain: ClosedRange<Double> {
        if compact { return model.yDomain }
        return model.yDomain(for: activeFilter.visibleSeries, includeForecast: activeFilter.showsSolarForecast)
    }
}

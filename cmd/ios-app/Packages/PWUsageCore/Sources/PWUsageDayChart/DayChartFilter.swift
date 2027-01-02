/// The dashboard keeps at least one line visible. The full screen allows all
/// lines to be hidden. The forecast follows the solar toggle in both places.
public struct DayChartFilter: Equatable, Sendable {
    public private(set) var visibleSeries = Set(DayChartSeries.allCases)
    public var showsSolarForecast: Bool { visibleSeries.contains(.solar) }
    public static let all = DayChartFilter()

    private init() {}

    public mutating func toggle(_ series: DayChartSeries, keepingOneVisible: Bool = false) {
        if visibleSeries.contains(series) {
            guard !keepingOneVisible || visibleSeries.count > 1 else { return }
            visibleSeries.remove(series)
        } else {
            visibleSeries.insert(series)
        }
    }
}

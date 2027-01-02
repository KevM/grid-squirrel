import Foundation

/// Clip before deciding whether a label fits, including when zoomed across a rate boundary.
public struct DayRateOverlay: Sendable {
    public let bands: [DayChartRateBand]
    private let minimumLabelDuration: TimeInterval

    public init(_ rateBands: [DayChartRateBand], visible: ClosedRange<Date>) {
        minimumLabelDuration = max(1800, visible.upperBound.timeIntervalSince(visible.lowerBound) * 0.16)
        bands = rateBands.compactMap { band in
            let start = max(band.start, visible.lowerBound)
            let end = min(band.end, visible.upperBound)
            return start < end ? DayChartRateBand(start: start, end: end, period: band.period) : nil
        }
    }

    public func showsLabel(for band: DayChartRateBand) -> Bool {
        band.end.timeIntervalSince(band.start) >= minimumLabelDuration
    }

    /// Pricier periods shade darker, so peak stands out and off-peak stays nearly clear.
    public static func shade(_ period: TariffPeriodName) -> Double {
        switch period {
        case .onPeak: 0.035
        case .partialPeak: 0.02
        case .offPeak: 0.008
        case .superOffPeak: 0
        }
    }
}

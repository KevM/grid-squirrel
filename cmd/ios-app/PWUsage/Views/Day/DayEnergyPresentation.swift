import Foundation
import PWUsageCore

/// Text for the day chart: the scrub readout and the VoiceOver summary.
/// One series' power in the scrub readout, such as Grid "↓ 1.5 kW".
struct DayEnergyReadoutValue: Equatable {
    let series: DayChartSeries
    let text: String
}

enum DayEnergyPresentation {
    private static let missing = "—"

    struct Readout: Equatable {
        let time: String
        /// Empty past the last reading, where only the forecast exists.
        let values: [DayEnergyReadoutValue]
        /// The solar forecast at that time, when one covers it.
        let forecast: String?
    }

    /// The selected slot's time, each series' power, and the forecast there. Grid and battery carry the
    /// tiles' arrows: ↓ import or discharge, ↑ export or charge. Stored grid is + import, battery + charge.
    static func readout(selection: DayChartSelection, timeZone: TimeZone, locale: Locale = .current) -> Readout {
        let time = selection.time.formatted(
            Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, timeZone: timeZone)
        )
        let values: [DayEnergyReadoutValue] = selection.point.map { point in
            [
                .init(series: .solar, text: power(point.solarKw)),
                .init(series: .usage, text: power(point.loadKw)),
                .init(series: .grid, text: power(point.gridKw, downWhenPositive: true)),
                .init(series: .battery, text: power(point.batteryKw, downWhenPositive: false))
            ]
        } ?? []
        return Readout(time: time, values: values, forecast: selection.forecastKw.map { power($0) })
    }

    /// "Today: Solar 18.2 kWh, Home 24.6 kWh"
    static func accessibilitySummary(totals: DayEnergyTotals) -> String {
        "Today: Solar \(TodayEnergyPresentation.energy(totals.solarWh / 1000)), "
            + "Home \(TodayEnergyPresentation.energy(totals.loadWh / 1000))"
    }

    /// "Tuesday: expected solar 9.4 kWh, usual use 28.0 kWh"; a future day has no readings to summarise.
    static func accessibilitySummary(expected: DayChartExpectedTotals, weekday: String) -> String {
        var summary = "\(weekday): expected solar \(TodayEnergyPresentation.energy(expected.solarKwh))"
        if let useKwh = expected.useKwh { summary += ", usual use \(TodayEnergyPresentation.energy(useKwh))" }
        return summary
    }

    /// The totals tiles for a future day: forecast solar, and usual use when the household has a pattern.
    static func expectedTiles(_ totals: DayChartExpectedTotals) -> [MetricTile] {
        var tiles = [
            MetricTile(title: "Expected solar", value: TodayEnergyPresentation.energy(totals.solarKwh),
                       detail: "Forecast", symbol: "sun.max.fill", tint: TodayEnergyMetric.solar.tint)
        ]
        if let useKwh = totals.useKwh {
            tiles.append(MetricTile(
                title: "Usual use", value: TodayEnergyPresentation.energy(useKwh),
                detail: "From your usual pattern", symbol: "house.fill", tint: TodayEnergyMetric.home.tint
            ))
        }
        return tiles
    }

    private static func power(_ kilowatts: Double?, downWhenPositive: Bool? = nil) -> String {
        guard let kilowatts else { return missing }
        let text = abs(kilowatts).formatted(.number.precision(.fractionLength(1)).locale(Locale(identifier: "en_US")))
        guard let downWhenPositive, text != "0.0" else { return "\(text) kW" }
        let arrow = (kilowatts > 0) == downWhenPositive ? "↓" : "↑"
        return "\(arrow) \(text) kW"
    }
}

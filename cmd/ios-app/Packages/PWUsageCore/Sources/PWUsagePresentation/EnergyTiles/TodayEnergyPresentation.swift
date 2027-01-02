import Foundation
import PWUsageCore

struct EnergyTileContent {
    let title: String
    let value: String
    var detail: String?
    let symbol: String
    let metric: TodayEnergyMetric
    var compact = false
    var symbolPrefix: String?
    var spokenRole: String?
    var sparkline: PowerSparkline?
}

enum TodayEnergyPresentation {
    static func energy(_ kWh: Double) -> String { EnergyText.energy(kWh) }
    static func signedEnergy(_ kWh: Double) -> String {
        let direction = kWh > 0 ? "↓ " : (kWh < 0 ? "↑ " : "")
        return direction + energy(abs(kWh))
    }

    static func money(_ amount: Double, currency: String, locale: Locale = .current) -> String {
        let formatter = NumberFormatter()
        formatter.locale = locale
        formatter.numberStyle = .currency
        formatter.currencyCode = currency
        return formatter.string(for: amount == 0 ? 0 : amount) ?? "—"
    }

    static func todayCostDetail(_ cost: TodayEnergyCost, locale: Locale = .current) -> String {
        "Import \(money(cost.importCharges, currency: cost.currency, locale: locale)) · "
            + "Export \(money(cost.exportCredits, currency: cost.currency, locale: locale))"
    }

    static func tile(for metric: TodayEnergyMetric, snapshot: TodayEnergySnapshot?, at date: Date,
                     availability: TodayEnergySnapshot.Availability? = nil) -> EnergyTileContent? {
        guard let snapshot, (availability ?? snapshot.availability(at: date)) != .missing else { return nil }
        return widgetTiles(snapshot: snapshot, at: date, compact: true)[metric.index]
    }

    /// The four widget tiles for a snapshot, each carrying its day sparkline when the snapshot has one.
    static func widgetTiles(snapshot: TodayEnergySnapshot, at date: Date, compact: Bool) -> [EnergyTileContent] {
        applying(snapshot.sparklines, to: tiles(
            homeKwh: snapshot.energy.homeKwh, solarKwh: snapshot.energy.solarKwh,
            gridNetKwh: snapshot.energy.gridNetKwh, batteryNetKwh: snapshot.energy.batteryNetKwh,
            compact: compact, showsStateOfCharge: true, stateOfCharge: snapshot.stateOfCharge(at: date)))
    }

    /// Unknown charge has no filled segments.
    static func batterySymbol(_ charge: Double?) -> String {
        guard let charge else { return "battery.0percent" }
        switch Int(charge.rounded()) {
        case ..<13: return "battery.0percent"
        case 13 ..< 38: return "battery.25percent"
        case 38 ..< 63: return "battery.50percent"
        case 63 ..< 88: return "battery.75percent"
        default: return "battery.100percent"
        }
    }

    static func tiles(homeKwh: Double, solarKwh: Double, gridNetKwh: Double, batteryNetKwh: Double,
                      compact: Bool = false, showsStateOfCharge: Bool = false,
                      stateOfCharge: Double? = nil) -> [EnergyTileContent] {
        let chargeDescription = showsStateOfCharge
            ? stateOfCharge.map { "Battery charge \(Int($0.rounded())) percent" } ?? "Battery charge unknown"
            : nil
        return [
            EnergyTileContent(title: "Home", value: energy(homeKwh), symbol: "house.fill",
                              metric: .home, compact: compact),
            EnergyTileContent(title: "Solar", value: energy(solarKwh), symbol: "sun.max.fill",
                              metric: .solar, compact: compact),
            EnergyTileContent(title: "Grid", value: signedEnergy(gridNetKwh),
                              detail: gridNetKwh > 0 ? "Net import" : (gridNetKwh < 0 ? "Net export" : "Even"),
                              symbol: "powerplug", metric: .grid, compact: compact),
            EnergyTileContent(title: "Battery", value: signedEnergy(batteryNetKwh),
                              detail: batteryNetKwh > 0 ? "Net discharge" : (batteryNetKwh < 0 ? "Net charge" : "Even"),
                              symbol: showsStateOfCharge ? batterySymbol(stateOfCharge) : "battery.100percent",
                              metric: .battery, compact: compact,
                              symbolPrefix: showsStateOfCharge ? stateOfCharge.map { "\(Int($0.rounded()))%" } : nil,
                              spokenRole: chargeDescription)
        ]
    }

    static func dashboardTiles(summary: TodayEnergySummary, restored: Bool, day: EnergyFlowDay?,
                               forecast: [SolarForecastInterval]) -> [EnergyTileContent] {
        let result = tiles(homeKwh: summary.homeKwh, solarKwh: summary.solarKwh,
                           gridNetKwh: summary.gridNetKwh, batteryNetKwh: summary.batteryNetKwh)
        guard !restored, let day else { return result }
        return applying(.daySoFar(day: day, solarForecast: forecast), to: result)
    }

    static func updatedTime(_ date: Date, timezone: String, includesTimezone: Bool = false) -> String {
        let formatter = DateFormatter()
        formatter.timeZone = TimeZone(identifier: timezone)
        formatter.dateFormat = includesTimezone ? "h:mm a z" : "h:mm a"
        return formatter.string(from: date)
    }

    static func applying(_ sparklines: PowerSparklines, to tiles: [EnergyTileContent]) -> [EnergyTileContent] {
        let series = [sparklines.home, sparklines.solar, sparklines.grid, sparklines.battery]
        return zip(tiles, series).map { tile, sparkline in
            var copy = tile
            copy.sparkline = sparkline
            return copy
        }
    }
}

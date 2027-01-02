import Foundation

/// A day's energy totals, the client half of the server's `dayTotals` (`day-records.ts`).
public struct DayEnergyTotals: Codable, Equatable, Sendable {
    public let solarWh: Double
    public let loadWh: Double
    public let importWh: Double
    public let exportWh: Double
    public let chargeWh: Double
    public let dischargeWh: Double

    public init(
        solarWh: Double, loadWh: Double, importWh: Double, exportWh: Double, chargeWh: Double, dischargeWh: Double
    ) {
        self.solarWh = solarWh
        self.loadWh = loadWh
        self.importWh = importWh
        self.exportWh = exportWh
        self.chargeWh = chargeWh
        self.dischargeWh = dischargeWh
    }

    /// The server's rules over the day's 5-minute slots, skipping nil slots: import and export are
    /// the positive and negative grid slots, charge and discharge the positive and negative battery
    /// slots. Each total is rounded to 0.1 Wh.
    public static func sum(_ day: EnergyFlowDay) -> DayEnergyTotals {
        func reading(_ series: [Float?], _ index: Int) -> Double {
            index < series.count ? Double(series[index] ?? 0) : 0
        }
        func rounded(_ value: Double) -> Double { (value * 10).rounded() / 10 }
        var sums = DayEnergyAccumulator()
        let count = max(day.solarWh.count, day.loadWh.count, day.gridWh.count, day.batteryWh.count)
        for index in 0 ..< count {
            sums.add(
                solar: reading(day.solarWh, index), load: reading(day.loadWh, index),
                grid: reading(day.gridWh, index), battery: reading(day.batteryWh, index)
            )
        }
        return DayEnergyTotals(
            solarWh: rounded(sums.solar), loadWh: rounded(sums.load),
            importWh: rounded(sums.imported), exportWh: rounded(sums.exported),
            chargeWh: rounded(sums.charge), dischargeWh: rounded(sums.discharge)
        )
    }
}

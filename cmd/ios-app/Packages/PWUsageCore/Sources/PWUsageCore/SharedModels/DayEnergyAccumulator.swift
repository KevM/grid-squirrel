/// Accumulate unrounded Wh. Archive samples may fall outside regular five-minute slots.
struct DayEnergyAccumulator {
    var solar = 0.0
    var load = 0.0
    var imported = 0.0
    var exported = 0.0
    var charge = 0.0
    var discharge = 0.0

    mutating func add(solar: Double, load: Double, grid: Double, battery: Double) {
        self.solar += solar
        self.load += load
        imported += max(grid, 0)
        exported += max(-grid, 0)
        charge += max(battery, 0)
        discharge += max(-battery, 0)
    }
}

#if arch(wasm32) && hasFeature(Embedded)
    /// Six running totals, followed by `count` rows of solar, load, grid and battery Wh.
    @_cdecl("accumulate") public func accumulate(_ data: UnsafeMutablePointer<Double>, _ count: Int32) {
        var sums = DayEnergyAccumulator(
            solar: data[0], load: data[1], imported: data[2],
            exported: data[3], charge: data[4], discharge: data[5]
        )
        var row = data.advanced(by: 6)
        for _ in 0 ..< count {
            sums.add(solar: row[0], load: row[1], grid: row[2], battery: row[3])
            row = row.advanced(by: 4)
        }
        data[0] = sums.solar
        data[1] = sums.load
        data[2] = sums.imported
        data[3] = sums.exported
        data[4] = sums.charge
        data[5] = sums.discharge
    }
#endif

/// Home keeps the full scale. Battery Saver fits both readings and reserve,
/// with at least 20 percentage points of range to avoid magnifying small changes.
struct BatteryChargePlot {
    let values: [Double]
    let reserve: Double?

    init(values: [Double], reserve: Int?) {
        guard let reserve, (0 ... 100).contains(reserve) else {
            self.values = values
            self.reserve = nil
            return
        }
        let target = Double(reserve) / 100
        let high = min(1, max(0.2, values.reduce(target, max) + 0.03))
        let low = max(0, min(high - 0.2, values.reduce(target, min) - 0.03))
        func position(_ value: Double) -> Double { (value - low) / (high - low) }
        self.values = values.map(position)
        self.reserve = position(target)
    }
}

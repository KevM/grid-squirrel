import Foundation

/// The app and widget share the same precision and unit.
enum EnergyText {
    static func energy(_ kWh: Double) -> String { String(format: "%.1f kWh", kWh) }
}

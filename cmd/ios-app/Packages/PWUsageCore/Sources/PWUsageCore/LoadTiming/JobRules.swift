/// Numeric rules used directly by native clients and compiled for synchronous browser edits.
public enum JobRules {
    public static let step = 5.0
    public static let kmPerMile = 1.609344
    public static let minimum = 0.5
    public static let maximum = 10.0

    public static func snap(_ value: Double) -> Double {
        guard value.isFinite else { return 0 }
        return min(100, max(0, (value / step + 0.5).rounded(.down) * step))
    }

    public static func target(_ current: Double, _ desired: Double) -> Double {
        max(current, desired)
    }

    public static func power(_ level: Int32) -> Double { level == 1 ? 1.5 : 9 }
    public static func efficiency(_ level: Int32) -> Double { level == 1 ? 0.85 : 0.90 }

    public static func display(_ value: Double, _ unit: Int32) -> Double {
        guard value.isFinite, value > 0 else { return 0 }
        switch unit {
        case 1: return 1000 / value
        case 2: return value * kmPerMile
        case 3: return 100 / (value * kmPerMile)
        default: return value
        }
    }

    public static func canonical(_ value: Double, _ unit: Int32) -> Double? {
        guard value.isFinite, value > 0 else { return nil }
        let miles = unit == 2 ? value / kmPerMile : display(value, unit)
        let rounded = (miles * 100 + 0.5).rounded(.down) / 100
        return rounded >= minimum && rounded <= maximum ? rounded : nil
    }
}

#if arch(wasm32) && hasFeature(Embedded)
    @_cdecl("snap") public func snap(_ value: Double) -> Double { JobRules.snap(value) }
    @_cdecl("target") public func target(_ current: Double, _ desired: Double) -> Double {
        JobRules.target(current, desired)
    }

    @_cdecl("power") public func power(_ level: Int32) -> Double { JobRules.power(level) }
    @_cdecl("display") public func display(_ value: Double, _ unit: Int32) -> Double {
        JobRules.display(value, unit)
    }

    @_cdecl("canonical") public func canonical(_ value: Double, _ unit: Int32) -> Double {
        JobRules.canonical(value, unit) ?? .nan
    }
#endif

/// Domain bounds for the iOS editor and Web uploads. Check Doubles before integer conversion.
enum ManualSolarLimits {
    static let maxSystems = 10
    static let maxFaces = 20

    private static func whole(_ value: Double) -> Bool { value.rounded(.towardZero) == value }

    static func systems(_ value: Double) -> Bool { value >= 1 && value <= Double(maxSystems) }
    static func faces(_ value: Double) -> Bool { value >= 1 && value <= Double(maxFaces) }
    static func labelLength(_ value: Double) -> Bool { value <= 80 }
    static func month(_ value: Double) -> Bool { whole(value) && (1 ... 12).contains(value) }
    static func year(_ value: Double) -> Bool { whole(value) && (1990 ... 2100).contains(value) }
    static func inverter(_ value: Double) -> Bool { value > 0 && value <= 500 }
    static func panels(_ value: Double) -> Bool { whole(value) && (1 ... 10000).contains(value) }
    static func watts(_ value: Double) -> Bool { value > 0 && value <= 5000 }
    static func azimuth(_ value: Double) -> Bool { (0 ... 360).contains(value) }
    static func tilt(_ value: Double) -> Bool { (0 ... 90).contains(value) }
}

/// Operational forecasts include every configured system. Historical analysis filters by install date.
enum ForecastLayoutRules {
    enum Source: Int32 {
        case unavailable, detected, manual
    }

    static func source(manual: Bool, detected: Bool, high: Bool, medium: Bool) -> Source {
        if manual { return .manual }
        return detected && (high || medium) ? .detected : .unavailable
    }

    static func prefers(_ candidate: Double, over current: Double) -> Bool { candidate > current }
    static let defaultAzimuth = 180.0
    static let defaultTilt = 20.0
    static func capacity(_ panels: Double, _ watts: Double) -> Double { panels * watts / 1000 }

    /// An unknown inverter invalidates the entire cap. A partial cap clips too early.
    static func adding(_ rating: Double?, to total: Double?) -> Double? {
        guard let total, let rating, rating.isFinite, rating > 0 else { return nil }
        return total + rating
    }
}

#if arch(wasm32) && hasFeature(Embedded)
    @_cdecl("systems") public func checkSystems(_ value: Double) -> Int32 {
        ManualSolarLimits.systems(value) ? 1 : 0
    }

    @_cdecl("faces") public func checkFaces(_ value: Double) -> Int32 {
        ManualSolarLimits.faces(value) ? 1 : 0
    }

    @_cdecl("labelLength") public func checkLabelLength(_ value: Double) -> Int32 {
        ManualSolarLimits.labelLength(value) ? 1 : 0
    }

    @_cdecl("month") public func checkMonth(_ value: Double) -> Int32 {
        ManualSolarLimits.month(value) ? 1 : 0
    }

    @_cdecl("year") public func checkYear(_ value: Double) -> Int32 {
        ManualSolarLimits.year(value) ? 1 : 0
    }

    @_cdecl("inverter") public func checkInverter(_ value: Double) -> Int32 {
        ManualSolarLimits.inverter(value) ? 1 : 0
    }

    @_cdecl("panels") public func checkPanels(_ value: Double) -> Int32 {
        ManualSolarLimits.panels(value) ? 1 : 0
    }

    @_cdecl("watts") public func checkWatts(_ value: Double) -> Int32 {
        ManualSolarLimits.watts(value) ? 1 : 0
    }

    @_cdecl("azimuth") public func checkAzimuth(_ value: Double) -> Int32 {
        ManualSolarLimits.azimuth(value) ? 1 : 0
    }

    @_cdecl("tilt") public func checkTilt(_ value: Double) -> Int32 {
        ManualSolarLimits.tilt(value) ? 1 : 0
    }

    @_cdecl("source") public func forecastSource(
        _ manual: Int32, _ detected: Int32, _ high: Int32, _ medium: Int32
    ) -> Int32 {
        ForecastLayoutRules.source(
            manual: manual != 0, detected: detected != 0, high: high != 0, medium: medium != 0
        ).rawValue
    }

    @_cdecl("prefers") public func prefers(_ candidate: Double, _ current: Double) -> Int32 {
        ForecastLayoutRules.prefers(candidate, over: current) ? 1 : 0
    }

    @_cdecl("defaultAzimuth") public func defaultAzimuth() -> Double { ForecastLayoutRules.defaultAzimuth }

    @_cdecl("defaultTilt") public func defaultTilt() -> Double { ForecastLayoutRules.defaultTilt }

    @_cdecl("capacity") public func capacity(_ panels: Double, _ watts: Double) -> Double {
        ForecastLayoutRules.capacity(panels, watts)
    }

    @_cdecl("addingInverter") public func addingInverter(_ total: Double, _ rating: Double) -> Double {
        ForecastLayoutRules.adding(rating, to: total) ?? .nan
    }
#endif

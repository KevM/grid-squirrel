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
#endif

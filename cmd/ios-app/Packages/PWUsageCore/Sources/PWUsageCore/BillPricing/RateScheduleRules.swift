/// Half-hour boundaries use 0 for midnight and 48 for the end of the day.
/// Numeric period codes at the Web boundary follow Tesla's cheapest-first order.
public enum RateScheduleRules {
    public static func slot(_ hour: Int, _ minute: Int) -> Int {
        min(48, max(0, hour * 2 + (minute >= 30 ? 1 : 0)))
    }

    public static func duration(_ start: Int, _ end: Int) -> Int {
        if start == 0, end == 0 { return 48 }
        return end >= start ? end - start : 48 - start + end
    }

    public static func split(_ start: Int, _ end: Int) -> Int {
        let length = duration(start, end)
        return length < 2 ? -1 : (start + length / 2) % 48
    }

    public static func nextPeriod(_ current: Int, hasPeak: Bool) -> Int {
        switch current {
        case 1: hasPeak ? 2 : 3
        case 2: hasPeak ? 1 : 3
        default: 1
        }
    }

    public static func requestMinute(_ slot: Int, end: Bool) -> Int {
        end && slot == 0 ? 1440 : slot * 30
    }

    public static let fullDay = (Int64(1) << 48) - 1

    /// One bit per half hour. Reject overlaps, including across midnight.
    public static func adding(_ start: Int, _ end: Int, to covered: Int64) -> Int64 {
        guard (0 ..< 48).contains(start), (0 ... 48).contains(end),
              duration(start, end) > 0 else { return -1 }
        let beforeStart = (Int64(1) << start) - 1
        let beforeEnd = (Int64(1) << end) - 1
        let mask = start < end ? beforeEnd ^ beforeStart : (fullDay ^ beforeStart) | beforeEnd
        return covered & mask == 0 ? covered | mask : -1
    }

    public static func rate(_ value: Double, decimals: Int) -> Double? {
        guard value.isFinite, value >= 0, value <= 10, decimals <= 5 else { return nil }
        return (value * 100_000 + 0.5).rounded(.down) / 100_000
    }
}

#if arch(wasm32) && hasFeature(Embedded)
    @_cdecl("slot") public func slot(_ hour: Int, _ minute: Int) -> Int { RateScheduleRules.slot(hour, minute) }
    @_cdecl("duration") public func duration(_ start: Int, _ end: Int) -> Int {
        RateScheduleRules.duration(start, end)
    }

    @_cdecl("split") public func split(_ start: Int, _ end: Int) -> Int { RateScheduleRules.split(start, end) }
    @_cdecl("nextPeriod") public func nextPeriod(_ current: Int, _ peak: Bool) -> Int {
        RateScheduleRules.nextPeriod(current, hasPeak: peak)
    }

    @_cdecl("requestMinute") public func requestMinute(_ slot: Int, _ end: Bool) -> Int {
        RateScheduleRules.requestMinute(slot, end: end)
    }

    @_cdecl("adding") public func adding(_ start: Int, _ end: Int, _ covered: Double) -> Double {
        Double(RateScheduleRules.adding(start, end, to: Int64(covered)))
    }

    @_cdecl("fullDay") public func fullDay() -> Double { Double(RateScheduleRules.fullDay) }
    @_cdecl("rate") public func rate(_ value: Double, _ decimals: Int) -> Double {
        RateScheduleRules.rate(value, decimals: decimals) ?? .nan
    }
#endif

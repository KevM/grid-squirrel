/// A charge consumes the current cycle's export cushion before buying at the import rate.
/// Driving demand (including any weather adjustment) is supplied by the caller.
public enum ChargeWindowRules {
    public static func balanceCost(_ balance: Double, buy: Double, sell: Double) -> Double {
        max(-balance, 0) * buy - max(balance, 0) * sell
    }

    public struct Slice: Sendable {
        public let current: Double
        public let later: Double
        public let cushion: Double
        public let cost: Double

        public init(start: Double, end: Double, cycleEnd: Double, power: Double,
                    bank: Double, buy: Double, sell: Double) {
            let seconds = max(0, min(end, cycleEnd) - start)
            current = power * (seconds / 3600)
            later = power * ((end - start - seconds) / 3600)
            cushion = min(current, max(0, bank))
            // The cost of consuming an export is its foregone credit.
            cost = -balanceCost(cushion, buy: buy, sell: sell)
                + balanceCost(cushion - current, buy: buy, sell: sell) + later * buy
        }
    }

    public static func preferred(_ cost: Double, over incumbent: Double) -> Bool {
        cost < incumbent - 0.005
    }

    /// Entries are chronological pairs of epoch seconds and battery kWh. Return the
    /// battery at the requested time, or the first later time with room for a charge.
    public static func project(_ events: UnsafeBufferPointer<Double>, battery: Double,
                               at time: Double, adding: Double?, ceiling: Double) -> Double {
        var remaining = battery
        var candidate = time
        var index = 0
        while index + 1 < events.count {
            let instant = events[index]
            if instant > time {
                guard let adding else { break }
                if remaining + adding <= ceiling + 1e-6 { break }
                candidate = instant
            }
            remaining -= events[index + 1]
            index += 2
        }
        return adding == nil ? max(0, remaining) : candidate
    }
}

#if arch(wasm32) && hasFeature(Embedded)
    @_cdecl("price") public func price(_ out: UnsafeMutablePointer<Double>) {
        let slice = ChargeWindowRules.Slice(start: out[0], end: out[1], cycleEnd: out[2], power: out[3],
                                            bank: out[4], buy: out[5], sell: out[6])
        out[0] = slice.current
        out[1] = slice.later
        out[2] = slice.cushion
        out[3] = slice.cost
    }

    @_cdecl("preferred") public func preferred(_ cost: Double, _ incumbent: Double) -> Bool {
        ChargeWindowRules.preferred(cost, over: incumbent)
    }

    @_cdecl("project") public func project(_ data: UnsafePointer<Double>, _ count: Int32) -> Double {
        let events = UnsafeBufferPointer(start: data.advanced(by: 4), count: Int(count))
        return ChargeWindowRules.project(events, battery: data[0], at: data[1],
                                         adding: data[2].isNaN ? nil : data[2], ceiling: data[3])
    }
#endif

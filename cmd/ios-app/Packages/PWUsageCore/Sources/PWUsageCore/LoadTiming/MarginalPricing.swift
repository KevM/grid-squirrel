/// Positive balances are net exports. Callers handle missing observations separately.
enum MarginalPricing {
    static let neutralKwh = 0.1

    enum Basis: Int32 {
        case neutral, buy, sell

        func rate(buy: Double, sell: Double) -> Double {
            self == .sell ? sell : buy
        }
    }

    static func basis(_ balance: Double, epsilon: Double = neutralKwh) -> Basis {
        if abs(balance) < epsilon { return .neutral }
        return balance > 0 ? .sell : .buy
    }
}

#if arch(wasm32) && hasFeature(Embedded)
    @_cdecl("neutralKwh") public func neutralKwh() -> Double { MarginalPricing.neutralKwh }
    @_cdecl("basis") public func basis(_ balance: Double, _ epsilon: Double) -> Int32 {
        MarginalPricing.basis(balance, epsilon: epsilon).rawValue
    }

    @_cdecl("rate") public func rate(_ code: Int32, _ buy: Double, _ sell: Double) -> Double {
        (MarginalPricing.Basis(rawValue: code) ?? .neutral).rate(buy: buy, sell: sell)
    }
#endif

import Foundation

/// The System Costs inputs. Pure: the sheet binds to it and saves `request` when it is non-nil.
public struct SystemCostsDraft: Equatable, Sendable {
    public struct Component: Equatable, Sendable {
        /// YYYY-MM-DD the component was installed. A nil solar day means the site's install day applies.
        public private(set) var installDay: String?
        public var price: Double?
        public var incentives: Double?
        /// Percent of the net price claimed back; nil when the credit is off.
        public private(set) var taxCreditPercent: Double?
        /// Once the owner edits the credit, install date changes stop re-applying the default.
        private(set) var isCreditEdited: Bool

        /// The fallback credit when no install year is known, and when the owner switches a credit on after it ended.
        static let fallbackCreditPercent = 30.0

        init(dto: SystemCostDTO?, fallbackDay: String?) {
            installDay = dto?.installDate ?? fallbackDay
            price = dto?.price
            incentives = dto?.incentives
            if let dto {
                taxCreditPercent = dto.taxCreditPercent
                isCreditEdited = true
            } else {
                taxCreditPercent = Self.defaultCredit(forDay: installDay)
                isCreditEdited = false
            }
        }

        public mutating func setInstallDay(_ day: String?) {
            installDay = day
            if !isCreditEdited {
                taxCreditPercent = Self.defaultCredit(forDay: day)
            }
        }

        public mutating func setTaxCredit(_ percent: Double?) {
            taxCreditPercent = percent
            isCreditEdited = true
        }

        public mutating func setTaxCreditOn(_ isOn: Bool) {
            setTaxCredit(isOn ? (taxCreditPercent ?? Self.fallbackCreditPercent) : nil)
        }

        /// The saved shape of this component, or nil when it has no price.
        var dto: SystemCostDTO? {
            guard let price else { return nil }
            return SystemCostDTO(
                installDate: installDay,
                price: price,
                taxCreditPercent: taxCreditPercent,
                incentives: incentives ?? 0
            )
        }

        /// Incentives may not exceed the price. A cleared price drops the component, so its incentives don't count.
        var isIncentiveValid: Bool {
            guard let price else { return true }
            return (incentives ?? 0) <= price
        }

        /// Price less incentives and the credit. Nil without a valid price.
        public var netCost: Double? {
            guard isIncentiveValid, let dto else { return nil }
            return PaybackCalculator.netCost(dto)
        }

        private static func defaultCredit(forDay day: String?) -> Double? {
            let year = day.flatMap { Int($0.prefix(4)) }
                ?? Calendar(identifier: .gregorian).component(.year, from: Date())
            return PaybackCalculator.defaultTaxCreditPercent(installYear: year)
        }
    }

    public let timeZone: TimeZone
    public let hasPowerwall: Bool
    public var solar: Component
    public var powerwall: Component

    public init(costs: SystemCostsDTO?, batteryStartDay: String?, hasPowerwall: Bool, timeZone: TimeZone) {
        self.timeZone = timeZone
        self.hasPowerwall = hasPowerwall
        solar = Component(dto: costs?.solar, fallbackDay: costs?.siteInstalled)
        // Recorded activity can begin years after installation when older history is unavailable.
        powerwall = Component(dto: costs?.powerwall, fallbackDay: costs?.siteInstalled ?? batteryStartDay)
    }

    var solarNetCost: Double? { solar.netCost }

    var powerwallNetCost: Double? {
        hasPowerwall ? powerwall.netCost : nil
    }

    public enum Issue: Equatable, Sendable {
        case excessiveIncentives
        case missingBatteryDate
    }

    public var issue: Issue? {
        if !solar.isIncentiveValid || (hasPowerwall && !powerwall.isIncentiveValid) {
            return .excessiveIncentives
        }
        if hasPowerwall, powerwall.price != nil, powerwall.installDay == nil {
            return .missingBatteryDate
        }
        return nil
    }

    /// The payload to save, or nil while an entry is invalid. A cleared component is sent as nil.
    public var request: SystemCostsWriteRequest? {
        guard issue == nil else { return nil }
        return SystemCostsWriteRequest(solar: solar.dto, powerwall: hasPowerwall ? powerwall.dto : nil)
    }
}

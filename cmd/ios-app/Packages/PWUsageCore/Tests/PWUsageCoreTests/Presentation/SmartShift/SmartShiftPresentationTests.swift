import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct SmartShiftPresentationTests {
    typealias Estimator = LoadTimingForecastEstimator
    static let car = SmartShiftJobFixtures.car
    static let pump = SmartShiftJobFixtures.pump
    static let now = SmartShiftJobFixtures.now
    static let horizonEnd = SmartShiftJobFixtures.horizonEnd
    static let laterLanes = SmartShiftJobFixtures.laterLanes
    static func at(_ hours: Double) -> Date { SmartShiftJobFixtures.at(hours) }
    static func timing(hasTariff: Bool = true) -> LoadTiming { SmartShiftJobFixtures.timing(hasTariff: hasTariff) }
    static func normalized(_ text: String) -> String { SmartShiftJobFixtures.normalized(text) }

    static func comparison(
        costNow: Double = 5.27,
        recommendedCost: Double = 3.38,
        savings: Double = 1.89,
        recommendedStart: Date = at(16.5),
        lanes: [Estimator.BalanceLane] = laterLanes,
        hasUnobservedBalance: Bool = false
    ) -> Estimator.Comparison {
        Estimator.Comparison(
            costNow: costNow, recommendedStart: recommendedStart,
            recommendedEnd: recommendedStart.addingTimeInterval(5.9 * 3600),
            recommendedCost: recommendedCost, savings: savings, bestAlternativeSavings: savings,
            estimatedSolarContribution: 0, horizonStart: now, horizonEnd: horizonEnd,
            evaluatedStarts: [now, recommendedStart], assumptions: ["Held still."],
            hasUnobservedBalance: hasUnobservedBalance, lanes: lanes, periodSwitches: [at(16.5), at(31), at(40.5)])
    }

    static func make(
        profile: LoadProfile? = car,
        result: Estimator.Result = Estimator.Result(comparison: comparison(), unavailableReason: nil),
        forecast: ForecastAvailability = .none,
        refreshUnavailable: Bool = false,
        timing: LoadTiming = timing(),
        billingCycleEnd: Date = at(24 * 20)
    ) -> SmartShiftScreen {
        SmartShiftPresentation.make(profile: profile, result: result, forecast: forecast,
                                    refreshUnavailable: refreshUnavailable,
                                    inputs: .init(timing: timing, now: now, billingCycleEnd: billingCycleEnd,
                                                  currencyCode: "USD", timeZone: "UTC"))
    }

    @Test func gerundPreservesTheVerbCase() {
        #expect(SmartShiftPresentation.gerund("Run") == "Running")
        #expect(SmartShiftPresentation.gerund("RUN") == "RUNNING")
        #expect(SmartShiftPresentation.gerund("Charge") == "Charging")
        #expect(SmartShiftPresentation.gerund("CHARGE") == "CHARGING")
    }

    static func verdict(_ screen: SmartShiftScreen) throws -> SmartShiftVerdict {
        guard case .verdict(let verdict) = screen.content else {
            Issue.record("Expected a verdict, got \(screen.content)")
            throw CancellationError()
        }
        return verdict
    }

    static func blocked(_ screen: SmartShiftScreen) throws -> String {
        guard case .blocked(let message) = screen.content else {
            Issue.record("Expected a blocked message, got \(screen.content)")
            throw CancellationError()
        }
        return message
    }

    static func legacyHeadline(_ verdict: SmartShiftVerdict) -> String {
        let subtitle = verdict.subtitle.prefix(1).lowercased() + verdict.subtitle.dropFirst()
        return "\(verdict.title): \(subtitle)"
    }

    static func money(_ amount: Double) -> String { DashboardPresentation.currency(amount, code: "USD") }

    static func rate(_ value: Double) -> String { DashboardPresentation.loadRate(value, code: "USD") }
}

/// A lane's six balances for a bill-date fixture.
struct BankValues {
    let start: Double
    let later: Double
    let startNow: Double
    let projected: Double
    let afterLater: Double
    let afterNow: Double

    init(_ start: Double, _ later: Double, _ startNow: Double,
         _ projected: Double, _ afterLater: Double, _ afterNow: Double) {
        self.start = start
        self.later = later
        self.startNow = startNow
        self.projected = projected
        self.afterLater = afterLater
        self.afterNow = afterNow
    }
}

/// The On-Peak and Off-Peak lanes of a bill-date fixture.
struct BankPair {
    let onPeak: BankValues
    let offPeak: BankValues
}

/// The three costs of a bill-date fixture, in dollars.
struct StartCosts {
    let costNow: Double
    let recommendedCost: Double
    let savings: Double
}

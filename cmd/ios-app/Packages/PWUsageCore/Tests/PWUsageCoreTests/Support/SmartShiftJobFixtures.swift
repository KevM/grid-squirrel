import Foundation
import PWUsageCore
#if SWIFT_PACKAGE
    @testable import PWUsagePresentation
#else
    @testable import PWUsage
#endif

/// Jobs and tariff inputs shared by the native presentation and app integration suites.
enum SmartShiftJobFixtures {
    typealias Estimator = LoadTimingForecastEstimator

    static func at(_ hours: Double) -> Date { SmartShiftFixtures.at(hours) }
    static let now = SmartShiftFixtures.now
    static let horizonEnd = SmartShiftFixtures.horizonEnd

    static let car = LoadProfile(id: "car", name: "Charge the car", kind: .car, energyKwh: 0, durationHours: 0,
                                 carSettings: CarLoadSettings(capacityKwh: 60, initialStateOfCharge: 20,
                                                              targetStateOfCharge: 80, chargingLevel: .level2))

    /// Peak 07:00–16:30, Off-Peak otherwise, over two days.
    static func timing(hasTariff: Bool = true) -> LoadTiming {
        let spans = [TariffSpan(0, 7, "Off-Peak"), TariffSpan(7, 16.5, "Peak"), TariffSpan(16.5, 31, "Off-Peak"),
                     TariffSpan(31, 40.5, "Peak"), TariffSpan(40.5, 48, "Off-Peak")]
        let segments = spans.map { span in
            LoadTimingTariffSegment(start: at(span.start), end: at(span.end), periodKey: span.key, name: span.key,
                                    buyRate: span.key == "Peak" ? 0.38 : 0.20,
                                    sellRate: span.key == "Peak" ? 0.10 : 0.26)
        }
        let periods = [("Peak", -6.0, 0.38, 0.10), ("Off-Peak", 18.0, 0.20, 0.26)].map { name, balance, buy, sell in
            LoadTimingPeriod(name: name, marginalCost: nil, basis: "cycle-net-export", cycleNetExportKwh: balance,
                             isActive: name == "Peak", nextStartPhrase: nil, buyRate: buy, sellRate: sell)
        }
        return LoadTiming(hasTariff: hasTariff, hasCycleData: true, activeIsCheapest: false, periods: periods,
                          pricingPeriods: periods, tariffTimeline: segments, nextCheaper: nil, nextCheaperPhrase: nil,
                          nextStartPhraseByKey: [:])
    }

    static func lane(_ key: String, start: Double, later: Double, startNow: Double) -> Estimator.BalanceLane {
        Estimator.BalanceLane(periodKey: key, startKwh: start,
                              recommended: [.init(date: now, kwh: start), .init(date: horizonEnd, kwh: later)],
                              startNow: [.init(date: now, kwh: start), .init(date: horizonEnd, kwh: startNow)])
    }

    static let laterLanes = [lane("Peak", start: -6, later: -6, startNow: -20),
                             lane("Off-Peak", start: 18, later: 4, startNow: 18)]

    /// iOS 17+ `DateFormatter` separates a time from AM/PM with a narrow no-break space.
    static func normalized(_ text: String) -> String {
        text.replacingOccurrences(of: "\u{202F}", with: " ").replacingOccurrences(of: "\u{00A0}", with: " ")
    }

    /// 14 kWh over 5.9 h, matching the fixture lanes' draws.
    static let pump = LoadProfile(id: UUID().uuidString, name: "Pool pump", kind: .custom, energyKwh: 14,
                                  durationHours: 5.9, carSettings: nil)

    static func pricing(
        state: EvForecastState = .unsupported, refreshUnavailable: Bool = false,
        forecast: ForecastAvailability = .ready, blocked: Set<String> = [], now: Date = SmartShiftJobFixtures.now
    ) -> SmartShiftJobPricing {
        SmartShiftJobPricing(
            evaluate: { job in
                let result = blocked.contains(job.id)
                    ? Estimator.Result(comparison: nil, unavailableReason: .staleBalance)
                    : Estimator.Result(comparison: SmartShiftPlanFixtures.comparison(start: at(40.5)),
                                       unavailableReason: nil)
                return SmartShiftEvaluation(result: result, forecast: forecast)
            },
            screen: .init(timing: timing(), now: Self.now, billingCycleEnd: at(24 * 20),
                          currencyCode: "USD", timeZone: "UTC"),
            refreshUnavailable: refreshUnavailable, forecastState: state, now: now)
    }
}

/// One tariff span in a fixture's day, in hours from `at(0)`.
struct TariffSpan {
    let start: Double
    let end: Double
    let key: String

    init(_ start: Double, _ end: Double, _ key: String) {
        self.start = start
        self.end = end
        self.key = key
    }
}

enum SmartShiftPlanFixtures {
    typealias Estimator = LoadTimingForecastEstimator
    typealias Base = SmartShiftJobFixtures

    static let locale = Locale(identifier: "en_US")
    static let zone = "America/Los_Angeles"
    /// Thu Dec 17 2026, 10:00 in Los Angeles (18:00 UTC).
    static let now = Date(timeIntervalSince1970: 1_797_530_400)

    static func session(startAt: String, endAt: String? = nil, savings: Double = 7.56) -> EvPlannedChargeSession {
        EvPlannedChargeSession(
            startAt: startAt, endAt: endAt ?? startAt, deadlineAt: startAt, wallKwh: 30, fromSocPct: 20,
            toSocPct: 80, periodName: "Off-Peak", estimatedCost: 3, baselineCost: 10, estimatedSavings: savings,
            usesExportCushion: true, exportCushionKwh: 5, gridKwh: 25, coveredThroughDate: "2026-12-19")
    }

    static func plan(status: String = "ok", charge1: EvPlannedChargeSession? = nil,
                     charge2: EvPlannedChargeSession? = nil) -> EvVehicleChargePlan {
        EvVehicleChargePlan(
            vehicleJobId: "car", vehicleName: "Car", capacityKwh: 60, targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(socPct: 50, source: "estimate", confidence: "high",
                                              recordedAt: "2026-12-17T18:00:00Z"),
            status: status, total10DayWallKwh: 40, coveredDays: 10, dailyTotals: [],
            charge1: charge1, charge2: charge2)
    }

    static func comparison(
        start: Date, costNow: Double = 5.27, cost: Double = 3.38, savings: Double = 1.89,
        safety: Estimator.Safety = .nowSafe
    ) -> Estimator.Comparison {
        Estimator.Comparison(
            costNow: costNow, recommendedStart: start, recommendedEnd: start.addingTimeInterval(5.9 * 3600),
            recommendedCost: cost, savings: savings, bestAlternativeSavings: savings, estimatedSolarContribution: 0,
            horizonStart: Base.now, horizonEnd: Base.horizonEnd, evaluatedStarts: [Base.now, start],
            assumptions: [], hasUnobservedBalance: false, lanes: Base.laterLanes,
            periodSwitches: [Base.at(16.5), Base.at(31), Base.at(40.5)], safety: safety)
    }
}

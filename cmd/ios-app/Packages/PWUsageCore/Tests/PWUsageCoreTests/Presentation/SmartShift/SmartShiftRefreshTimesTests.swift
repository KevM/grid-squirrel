import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

/// When the page quietly re-evaluates itself.
struct SmartShiftRefreshTimesTests {
    typealias Base = SmartShiftJobFixtures

    static func plan(start: String, end: String, second: (String, String)? = nil) -> EvVehicleChargePlan {
        let first = SmartShiftPlanFixtures.session(startAt: start, endAt: end)
        let next = second.map { SmartShiftPlanFixtures.session(startAt: $0.0, endAt: $0.1) }
        return SmartShiftPlanFixtures.plan(charge1: first, charge2: next)
    }

    private static func date(_ iso: String) -> Date {
        guard let parsed = ISO8601DateFormatter().date(from: iso) else { preconditionFailure(iso) }
        return parsed
    }

    static let now = Date(timeIntervalSince1970: 1_797_530_400) // Dec 17 18:00 UTC

    @Test func aPlansChargeStartAndEndAreRefreshPoints() {
        let plan = Self.plan(start: "2026-12-17T20:00:00Z", end: "2026-12-17T23:00:00Z")
        #expect(SmartShiftRefreshTimes.next(comparison: nil, plan: plan, now: Self.now)
            == Self.date("2026-12-17T20:00:00Z"))
        let during = Self.date("2026-12-17T21:00:00Z")
        #expect(SmartShiftRefreshTimes.next(comparison: nil, plan: plan, now: during)
            == Self.date("2026-12-17T23:00:00Z"))
        let after = Self.date("2026-12-18T00:00:00Z")
        #expect(SmartShiftRefreshTimes.next(comparison: nil, plan: plan, now: after) == nil)
    }

    @Test func aSecondChargeCountsToo() {
        let plan = Self.plan(start: "2026-12-17T19:00:00Z", end: "2026-12-17T20:00:00Z",
                             second: ("2026-12-18T05:00:00Z", "2026-12-18T08:00:00Z"))
        let between = Self.date("2026-12-17T21:00:00Z")
        #expect(SmartShiftRefreshTimes.next(comparison: nil, plan: plan, now: between)
            == Self.date("2026-12-18T05:00:00Z"))
    }

    @Test func theEarlierOfThePlanAndTheComparisonWins() {
        let comparison = SmartShiftPlanFixtures.comparison(start: Base.at(40.5))
        let plan = Self.plan(start: "2026-12-30T20:00:00Z", end: "2026-12-30T23:00:00Z")
        #expect(SmartShiftRefreshTimes.next(comparison: comparison, plan: plan, now: Base.now)
            == SmartShiftPresentation.nextRefresh(comparison: comparison, now: Base.now))
        #expect(SmartShiftRefreshTimes.next(comparison: comparison, plan: nil, now: Base.now)
            == SmartShiftPresentation.nextRefresh(comparison: comparison, now: Base.now))
    }

    @Test func nothingToWaitFor() {
        #expect(SmartShiftRefreshTimes.next(comparison: nil, plan: nil, now: Self.now) == nil)
    }
}

import Foundation
import PWUsageCore
import SavingsTestSupport
import Testing

struct SavingsBillFixtureTests {
    @Test("Cycle recorded cost matches the server bill fixture")
    func cycleRecordedCostMatchesServerBill() throws {
        let fixture = try BillPricingFixture.load("single-plan-cycle")
        let expectedCost = try #require(fixture.expected.currentBill.estimatedCost)
        let flowDays = fixture.days.map { $0.asEnergyFlowDay() }
        let refTimeline = SavingsTestFixtures.withReference(timeline: fixture.timeline, buyRate: 0.14, sellRate: 0.04)
        let actualResolver = try #require(RatePeriodResolver(timeline: fixture.timeline))
        let refResolver = try #require(RatePeriodResolver(referenceOf: refTimeline))

        let scenarios = SavingsScenarioFlows.build(days: flowDays, battery: nil)
        let report = SavingsCalculator.compute(
            scenarios: scenarios,
            actual: actualResolver,
            reference: refResolver,
            billingDay: fixture.billingDay,
            now: fixture.now
        )

        #expect(abs(report.cycle.costs.recorded - expectedCost) < 1e-6)
    }
}

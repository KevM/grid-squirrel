import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct FixedComparisonChangeModelTests {
    typealias Fixture = FixedComparisonFixture

    // MARK: Change model

    @MainActor
    @Test func changeModelOffersFixedPlansAtTheRowStart() async throws {
        let asked = Box()
        let model = FixedComparisonChangeModel(
            row: Fixture.row(Fixture.reference(), from: "2024-03-01", to: "2024-12-31"),
            selection: RatePlanSelectionActions(
                preview: { _ in throw PWUsageAPIError.invalidResponse },
                commit: { _ in throw PWUsageAPIError.invalidResponse }
            ),
            loadPlans: { date in
                asked.date = date
                return PublicUtilityPlansResponse(
                    utilityName: "U", effectiveDate: date, currency: "USD",
                    plans: [Fixture.plan("TOU", kind: .timeOfUse), Fixture.plan("FIX")]
                )
            }
        )
        await model.load()
        #expect(asked.date == "2024-03-01")
        #expect(model.state == .choosing(FixedComparisonPresentation.options(from: [Fixture.plan("FIX")])))
        let request = model.request(forLabel: "FIX")
        #expect(request == TariffSelectionRequest(
            scope: .reference, candidate: .publicPlan(label: "FIX"), effectiveFrom: "2024-03-01",
            effectiveTo: "2024-12-31"
        ))
    }

    @MainActor
    @Test func changeModelGoesStraightToRatesOnlyWhenNoFixedPlanMatchesAndReportsFailures() async {
        let noNetwork = RatePlanSelectionActions(
            preview: { _ in throw PWUsageAPIError.invalidResponse },
            commit: { _ in throw PWUsageAPIError.invalidResponse }
        )
        let gap = FixedComparisonChangeModel(row: Fixture.row(nil), selection: noNetwork) { date in
            PublicUtilityPlansResponse(
                utilityName: "U", effectiveDate: date, currency: "USD", plans: [Fixture.plan("FIX")]
            )
        }
        await gap.load()
        #expect(gap.state == .choosing(FixedComparisonPresentation.options(from: [Fixture.plan("FIX")])))
        gap.enterRates()
        #expect(gap.state == .enteringRates)
        #expect(gap.backToPicker())
        #expect(gap.state == .choosing(FixedComparisonPresentation.options(from: [Fixture.plan("FIX")])))

        let uncovered = FixedComparisonChangeModel(row: Fixture.row(nil), selection: noNetwork) { date in
            PublicUtilityPlansResponse(utilityName: "U", effectiveDate: date, currency: "USD", plans: [])
        }
        await uncovered.load()
        #expect(uncovered.state == .enteringRates)
        #expect(!uncovered.backToPicker())

        let none = FixedComparisonChangeModel(row: Fixture.row(Fixture.reference()), selection: noNetwork) { date in
            PublicUtilityPlansResponse(
                utilityName: "U", effectiveDate: date, currency: "USD", plans: [Fixture.plan("TOU", kind: .timeOfUse)]
            )
        }
        await none.load()
        #expect(none.state == .enteringRates)

        let failing = FixedComparisonChangeModel(row: Fixture.row(Fixture.reference()), selection: noNetwork) { _ in
            throw PWUsageAPIError.invalidResponse
        }
        await failing.load()
        guard case .failed = failing.state else {
            Issue.record("a failed load must say so, not hide the plans")
            return
        }
    }

    @MainActor
    @Test func changeModelStartsOneReviewPerRequest() {
        let model = FixedComparisonChangeModel(
            row: Fixture.row(Fixture.reference()),
            selection: RatePlanSelectionActions(
                preview: { _ in throw PWUsageAPIError.invalidResponse },
                commit: { _ in throw PWUsageAPIError.invalidResponse }
            ),
            loadPlans: { _ in throw PWUsageAPIError.invalidResponse }
        )
        let first = model.startReview(label: "FIX")
        #expect(model.startReview(label: "FIX") === first)
        #expect(model.startReview(label: "OTHER") !== first)
    }
}

private final class Box: @unchecked Sendable {
    var date: String?
}

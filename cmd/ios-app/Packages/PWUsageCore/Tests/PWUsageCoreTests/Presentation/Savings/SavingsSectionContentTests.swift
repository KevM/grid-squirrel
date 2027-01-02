import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct SavingsSectionContentTests {
    private let empty = SavingsFigures(costs: .zero, daysWithData: 0, daysInPeriod: 1)

    @Test("Only missing history and comparison setup offer plan actions before a report is ready")
    func prompts() {
        let reasons: [SavingsNotReadyReason] = [
            .flowsMissing, .noTimeline, .noReferencePlan, .serverPending, .serverUnavailable, .repricing
        ]
        for reason in reasons {
            guard case .message(let text, let showPlans) = SavingsSectionContent(.notReady(reason)) else {
                Issue.record("Expected a prompt")
                continue
            }
            #expect(!text.isEmpty)
            #expect(showPlans == (reason == .flowsMissing || reason == .noReferencePlan))
        }
    }

    @Test("A fixed-plan gap owns the action even with no measured days")
    func fixedGap() {
        let lifetime = SavingsFigures(costs: .zero, daysWithData: 0, daysInPeriod: 1, coverageGaps: [
            .init(cause: .noFixedRatePlan, days: 1, ranges: [], fixedRatePlanStart: "2026-12-01")
        ])
        let periods = SavingsPeriods(year: empty, lifetime: lifetime)
        #expect(periods.year == nil)
        #expect(periods.lifetime == lifetime)
        #expect(!periods.showPlans)
        #expect(!periods.isEmpty)
    }

    @Test("An empty report offers plans without rendering empty periods")
    func emptyReport() {
        let periods = SavingsPeriods(year: empty, lifetime: empty)
        #expect(periods.isEmpty)
        #expect(periods.showPlans)
    }
}

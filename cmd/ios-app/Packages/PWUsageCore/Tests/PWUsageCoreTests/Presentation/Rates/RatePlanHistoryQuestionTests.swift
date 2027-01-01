import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Rate history choices and review")
struct RatePlanHistoryQuestionTests {
    private func plan(
        _ name: String, kind: RatePlanKind = .fixed, closest: Bool = false,
        isDefault: Bool = false, match: String? = nil
    ) -> RatePlanHistoryPlanDTO {
        let windows = [
            RatePlanPeakWindowDTO(label: "A", fromHour: 8, toHour: 16),
            RatePlanPeakWindowDTO(label: "B", fromHour: 12, toHour: 20)
        ]
        return RatePlanHistoryPlanDTO(
            name: name, startDate: "2025-01-01", kind: kind, isDefault: isDefault, closest: closest,
            lowRate: 0.1, highRate: 0.3, peakWindows: kind == .fixed ? [] : windows,
            closestWindow: match, fixedLabel: nil
        )
    }

    private func guide(_ plans: [RatePlanHistoryPlanDTO], shape: RatePlanKind? = nil) -> RatePlanHistoryFlow {
        RatePlanHistoryFlow(
            history: RatePlanHistoryDTO(
                utilityName: "Utility", historyStart: "2024-01-01", fillThrough: "2026-05-01",
                teslaShape: shape, current: plans, years: []
            ),
            hasTeslaPlan: shape != nil, today: "2026-05-02"
        )
    }

    @Test func kindSelectionNeedsAMatchOrASingleOption() throws {
        let plans = [plan("Flat"), plan("TOU", kind: .timeOfUse)]
        let initial = try #require(RatePlanHistoryQuestion(flow: guide(plans)))
        #expect(initial.preferred == nil)
        #expect(initial.helpPlans == plans)
        let matched = try #require(RatePlanHistoryQuestion(flow: guide(plans, shape: .timeOfUse)))
        #expect(matched.preferred == .kind(.timeOfUse))
        #expect(matched.rows.last?.pill == RatePlanHistoryPresentation.kindMatchesTeslaPill)
        let only = try #require(RatePlanHistoryQuestion(flow: guide([plan("Flat")], shape: .timeOfUse)))
        #expect(only.preferred == .kind(.fixed))
        #expect(only.rows.first?.pill == nil)
    }

    @Test func closestPlanWinsOverDefaultAndOnlyVisibleAnswersAdvance() throws {
        let closest = plan("Closest", closest: true)
        var flow = guide([plan("First"), plan("Default", isDefault: true), closest])
        let kinds = try #require(RatePlanHistoryQuestion(flow: flow))
        kinds.apply(.kind(.fixed), to: &flow)
        let question = try #require(RatePlanHistoryQuestion(flow: flow))
        #expect(question.preferred == .plan(closest.id))
        #expect(question.helpPlans == nil)
        let before = flow
        kinds.apply(.kind(.fixed), to: &flow)
        question.apply(.plan("missing"), to: &flow)
        question.apply(.window(closest.id), to: &flow)
        #expect(flow == before)
        question.apply(.plan(closest.id), to: &flow)
        #expect(flow.currentPlan == closest)
        #expect(RatePlanHistoryQuestion(flow: flow) == nil)
    }

    @Test(arguments: ["B", "removed"])
    func peakHourDefaultsAreVisible(_ match: String) throws {
        var flow = guide([plan("TOU", kind: .timeOfUse, match: match)])
        flow.chooseKind(.timeOfUse)
        let question = try #require(RatePlanHistoryQuestion(flow: flow))
        let label = match == "B" ? "B" : "A"
        #expect(question.preferred == .window(label))
        #expect(question.caption == RatePlanHistoryPresentation.hoursCaption)
        question.apply(.window(label), to: &flow)
        #expect(flow.spans.first?.windowLabel == label)
    }

    @Test func reviewEditsTheDisplayedSpanAndRejectsReplacedTargets() throws {
        var flow = guide([plan("Flat")])
        flow.chooseKind(.fixed)
        flow.answerSinceStart(true)
        let review = RatePlanHistoryReview(flow: flow, teslaPlanName: nil)
        let row = try #require(review.rows.first)
        #expect(row.isLast)
        #expect(review.change(for: -1) == nil)
        #expect(review.change(for: 1) == nil)
        let target = try #require(review.change(for: row.id))
        let choice = FixedComparisonChoice.manual(name: "Fixed", buyRate: 0.2, sellRate: 0)
        target.apply(choice, to: &flow)
        #expect(flow.spans.first?.fixed == choice)
        target.apply(.manual(name: "Old", buyRate: 0.3, sellRate: 0), to: &flow)
        #expect(flow.spans.first?.fixed == choice)
        flow.back()
        #expect(flow.spans.first?.fixed == nil)
    }
}

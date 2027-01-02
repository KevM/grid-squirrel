import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct SmartShiftPassTests {
    typealias Menu = SmartShiftTitleMenuTests

    private func pass(_ job: LoadProfile, log: Menu.EvaluationLog) -> SmartShiftPass? {
        SmartShiftPass.make(job: job, jobs: [Menu.car, Menu.pump],
                            pricing: Menu.countingPricing(state: Menu.loaded, log: log),
                            diagnostics: .init(balanceSourceTime: nil, intervals: nil, context: nil))
    }

    @Test func diagnosticsDeferCarEstimateUntilOpened() throws {
        let log = Menu.EvaluationLog()
        let page = try #require(pass(Menu.car, log: log))
        #expect(log.jobIDs == ["pump"])
        #expect(page.screen == nil)
        #expect(page.answers["car"] == page.priced.answer)
        _ = page.onDevice()
        #expect(log.jobIDs == ["pump", "car"])
    }

    @Test func diagnosticsReuseAnExistingEstimate() throws {
        let log = Menu.EvaluationLog()
        let page = try #require(pass(Menu.pump, log: log))
        #expect(page.onDevice().evaluation == page.priced.evaluation)
        #expect(log.jobIDs == ["pump"])
    }

    @Test func changingTimelineOnlyReplacesTheOpenAnswer() throws {
        let page = try #require(pass(Menu.car, log: .init()))
        let revised = SmartShiftAnswer(headline: "Later")
        let answers = page.menuAnswers(displaying: revised)
        #expect(answers["car"] == revised)
        #expect(answers["pump"] == page.answers["pump"])
        #expect(page.menuAnswers(displaying: nil) == page.answers)
    }

    @Test func deletedJobHasNoPass() {
        #expect(pass(Menu.washer, log: .init()) == nil)
    }

    @Test(arguments: [true, false])
    func refreshingMayKeepOnlyAMatchingTimeline(snapshot: Bool) {
        let transition = SmartShiftPageTransition(
            waiting: true, content: .loading, jobs: .loading, hasTimeline: true,
            canRequest: true, isSelected: true, awaitingLocation: false)
        #expect(transition.refreshing)
        #expect(transition.canRetain)
        #expect(transition.route(hasJob: true, hasSnapshot: snapshot, editing: snapshot,
                                 hasAnswer: snapshot, billUnavailable: false) == (snapshot ? .page : .loading))
    }

    @Test(arguments: [true, false], [true, false])
    func leavingAccountOrTabPreventsReuse(active: Bool, selected: Bool) {
        let transition = SmartShiftPageTransition(
            waiting: true, content: nil, jobs: .loaded, hasTimeline: false,
            canRequest: active, isSelected: selected, awaitingLocation: false)
        #expect(transition.canRetain == (active && selected))
    }

    @Test func locationChangeAndSettledTimelineBothPreventReuse() {
        for pending in [true, false] {
            let transition = SmartShiftPageTransition(
                waiting: pending, content: nil, jobs: .loaded, hasTimeline: true,
                canRequest: true, isSelected: true, awaitingLocation: pending)
            #expect(!transition.canRetain)
        }
    }
}

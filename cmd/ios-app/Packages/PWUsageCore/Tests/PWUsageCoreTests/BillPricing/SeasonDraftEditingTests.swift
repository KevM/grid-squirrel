import Foundation
@testable import PWUsageCore
import Testing

@Suite("Season schedules and prices")
struct SeasonDraftEditingTests {
    private func season() -> SeasonDraft {
        SeasonDraft.makeDefault(name: "Summer", fromMonth: 5, toMonth: 9)
    }

    @Test func changingTypesMirrorsWeekdaysUntilAWeekendEdit() {
        var draft = season()
        draft.setPeriodType(at: 0, to: .onPeak, isWeekday: true)
        #expect(draft.weekendWindows == draft.weekdayWindows)
        draft.setPeriodType(at: 0, to: .superOffPeak, isWeekday: false)
        #expect(!draft.sameScheduleAsWeekdays)
        #expect(draft.weekdayWindows.first?.touName == .onPeak)
        #expect(draft.weekendWindows.first?.touName == .superOffPeak)
        #expect(draft.activePeriodTypes == TariffPeriodName.allCases.filter { [.onPeak, .superOffPeak].contains($0) })
    }

    @Test func linkingReplacesWeekendValuesWithIndependentCopies() {
        var draft = season()
        draft.addTimePeriod(isWeekday: true)
        draft.setPeriodType(at: 0, to: .superOffPeak, isWeekday: false)
        draft.setSameScheduleAsWeekdays(true)
        #expect(draft.weekdayWindows.map { $0.toInput() } == draft.weekendWindows.map { $0.toInput() })
        #expect(Set(draft.weekdayWindows.map(\.id)).isDisjoint(with: draft.weekendWindows.map(\.id)))
        draft.setSameScheduleAsWeekdays(false)
        #expect(draft.weekendWindows.count == 2)
    }

    @Test func sharedPricesPreservePartialTextAndOtherTariffs() {
        var draft = season()
        draft.addTimePeriod(isWeekday: true)
        draft.addTimePeriod(isWeekday: true)
        draft.setPeriodType(at: 2, to: .offPeak, isWeekday: true)
        draft.setPeriodType(at: 1, to: .onPeak, isWeekday: true)
        draft.setSameScheduleAsWeekdays(false)
        draft.weekendWindows[0].sellRateText = "0.02"
        draft.updateRate(.offPeak, buy: "0.")
        #expect(draft.weekendWindows[0].sellRateText == "0.02")
        #expect(draft.sampleWindow(for: .offPeak) == draft.weekdayWindows.first)
        for window in draft.weekdayWindows + draft.weekendWindows {
            #expect(window.buyRateText == (window.touName == .offPeak ? "0." : "0.10"))
        }
        draft.updateRate(.offPeak, sell: "0.12345")
        #expect(draft.weekendWindows.last?.sellRateText == "0.12345")
        #expect(draft.weekdayWindows.first?.buyRateText == "0.")
    }

    @Test(arguments: [-1, 1, Int.max])
    func staleIndicesLeaveSchedulesIntact(_ index: Int) {
        var draft = season()
        let before = draft
        draft.setPeriodType(at: index, to: .onPeak, isWeekday: false)
        #expect(draft == before)
        var plan = RatePlanDraft.makeBlank(timeZone: .gmt)
        let next = plan.prepareNextSeason(after: index)
        #expect(next == nil)
    }

    @Test func revisitingPricingKeepsNextSeasonEdits() {
        var plan = RatePlanDraft.makeBlank(timeZone: .gmt)
        plan.addSeason()
        plan.seasons[0].updateRate(.offPeak, buy: "0.25")
        let next = plan.prepareNextSeason(after: 0)
        #expect(next == 1)
        #expect(plan.seasons[1].weekdayWindows.first?.buyRateText == "0.25")
        plan.seasons[1].updateRate(.offPeak, buy: "0.45")
        let edited = plan.seasons[1]
        _ = plan.prepareNextSeason(after: 0)
        #expect(plan.seasons[1] == edited)
    }
}

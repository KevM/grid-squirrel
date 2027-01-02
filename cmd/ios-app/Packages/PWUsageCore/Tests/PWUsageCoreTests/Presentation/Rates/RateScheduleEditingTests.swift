import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct RateScheduleEditingTests {
    private let state = RatePlanEditorState(mode: .add, timeZone: .gmt, currency: "USD")

    @Test func staleBindingsIgnoreRemovedSeason() {
        let original = state.draft
        let index = original.seasons.count
        state.renameSeason(at: index, to: "Missing")
        #expect(state.season(at: index) == nil)
        #expect(!state.apply(.add, season: index, group: .weekdays))
        #expect(!state.apply(.moveBoundary(after: 0, slot: 2), season: index, group: .weekends))
        #expect(state.draft == original)
    }

    @Test func weekendEditsLeaveWeekdaysAlone() throws {
        state.setSameScheduleAsWeekdays(false, seasonIndex: 0)
        let original = try #require(state.season(at: 0))
        state.renameSeason(at: 0, to: "Winter")
        state.apply(.add, season: 0, group: .weekends)
        state.apply(.changeType(0, .onPeak), season: 0, group: .weekends)
        state.apply(.moveBoundary(after: 0, slot: 10), season: 0, group: .weekends)
        let edited = try #require(state.season(at: 0))
        #expect(edited.name == "Winter")
        #expect(edited.weekdayWindows == original.weekdayWindows)
        #expect(edited.weekendWindows.count == original.weekendWindows.count + 1)
        #expect(edited.weekendWindows.first?.touName == .onPeak)
        #expect(edited.weekendWindows.first?.endSlot == 10)
        #expect(edited.weekendWindows.last?.startSlot == 10)
        state.apply(.remove(0), season: 0, group: .weekends)
        #expect(state.season(at: 0)?.weekendWindows.count == original.weekendWindows.count)
    }

    @Test func dragWrapsAtYearBoundary() {
        state.draft.addSeason()
        #expect(state.moveSeasonBoundary(after: 0, month: 0) == 12)
        #expect(state.season(at: 0)?.toMonth == 11)
        #expect(state.season(at: 1)?.fromMonth == 12)
        #expect(state.moveSeasonBoundary(after: 0, month: 13) == 1)
    }
}

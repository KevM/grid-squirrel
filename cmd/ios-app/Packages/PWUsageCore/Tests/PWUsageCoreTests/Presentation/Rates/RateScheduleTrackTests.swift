@testable import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct RateScheduleTrackTests {
    private var summer: SeasonDraft { .makeDefault(name: "Summer", fromMonth: 5, toMonth: 9) }

    @Test func mirroredWeekendsAreReadOnly() {
        var season = summer
        season.weekendWindows[0].touName = .onPeak
        let linked = RateScheduleTrack(season: season, group: .weekends)
        #expect(!linked.canMove(0))
        #expect(!linked.canAdd)
        #expect(!linked.canRemove)
        #expect(linked.period(at: 47) == .offPeak)
        season.sameScheduleAsWeekdays = false
        let separate = RateScheduleTrack(season: season, group: .weekends)
        #expect(separate.period(at: 0) == .onPeak)
        #expect(separate.canMove(0))
        #expect(separate.boundarySlot(after: 0) == 0)
        #expect(separate.canAdd)
        #expect(!separate.canRemove)
    }

    @Test func overnightPeriodEndsAtExclusiveBoundary() {
        var season = summer
        season.weekdayWindows = [
            .init(touName: .onPeak, startSlot: 40, endSlot: 6, buyRateText: "1", sellRateText: "0"),
            .init(touName: .offPeak, startSlot: 6, endSlot: 40, buyRateText: "0", sellRateText: "0")
        ]
        let track = RateScheduleTrack(season: season, group: .weekdays)
        for slot in 0 ..< 48 {
            #expect(track.period(at: slot) == ((6 ..< 40).contains(slot) ? .offPeak : .onPeak))
        }
        #expect(track.canMove(0))
        #expect(!track.canMove(1))
        #expect(!track.canMove(-1))
        #expect(track.canRemove)
    }

    @Test func dragLimits() {
        #expect(RateScheduleTrack.slot(at: -1) == 1)
        #expect(RateScheduleTrack.slot(at: 0.5) == 24)
        #expect(RateScheduleTrack.slot(at: 2) == 47)
        #expect(RateSeasonTrack.month(at: -1) == 1)
        #expect(RateSeasonTrack.month(at: 4.5) == 6)
        #expect(RateSeasonTrack.month(at: 12) == 12)
    }

    @Test func yearWrap() {
        let seasons = [summer, SeasonDraft.makeDefault(name: "Winter", fromMonth: 10, toMonth: 4)]
        for month in 1 ... 12 {
            #expect(RateSeasonTrack.owner(of: month, in: seasons) == ((5 ... 9).contains(month) ? 0 : 1))
        }
        #expect(RateSeasonTrack.nextStart(after: 1, in: seasons) == 5)
        #expect(RateSeasonTrack.nextStart(after: 2, in: seasons) == nil)
        #expect(RateSeasonTrack.nextStart(after: 0, in: [summer]) == nil)
    }
}

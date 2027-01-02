import Foundation
@testable import PWUsageDayChart
import Testing

@Suite("Day chart interaction")
struct DayChartDragTests {
    private let now = Date(timeIntervalSince1970: 12345)

    @Test("A quick horizontal flick locks to day navigation even if the finger slows")
    func flick() {
        var drag = DayChartDrag()
        drag.update(horizontal: 15, vertical: 2, at: now, zoomed: false)
        #expect(drag.mode == .swipingDay)
        drag.update(horizontal: 18, vertical: 40, at: now.addingTimeInterval(1), zoomed: false)
        let mode = drag.finish()
        #expect(mode == .swipingDay)
        #expect(drag.mode == .undecided)
    }

    @Test("Holding still starts a scrub and a later flick cannot change it")
    func hold() {
        var drag = DayChartDrag()
        drag.update(horizontal: 0, vertical: 0, at: now, zoomed: false)
        #expect(drag.mode == .undecided)
        drag.update(horizontal: 1, vertical: 0, at: now.addingTimeInterval(0.09), zoomed: false)
        #expect(drag.mode == .scrubbing)
        drag.update(horizontal: 120, vertical: 0, at: now.addingTimeInterval(0.10), zoomed: false)
        #expect(drag.mode == .scrubbing)
    }

    @Test("A zoomed chart reserves taps for inspection and horizontal movement for panning")
    func zoomed() {
        var drag = DayChartDrag()
        drag.update(horizontal: 6, vertical: 10, at: now, zoomed: true)
        #expect(drag.mode == .undecided)
        drag.update(horizontal: 7, vertical: 10, at: now.addingTimeInterval(1), zoomed: true)
        #expect(drag.mode == .panning)
    }

    @Test("A new gesture starts with a fresh clock")
    func consecutiveDrags() {
        var drag = DayChartDrag()
        drag.update(horizontal: 2, vertical: 30, at: now, zoomed: false)
        let first = drag.finish()
        #expect(first == .scrubbing)
        drag.update(horizontal: -18, vertical: 0, at: now.addingTimeInterval(10), zoomed: false)
        #expect(drag.mode == .swipingDay)
    }

    @Test("Swipe thresholds are strict and either displacement or momentum can commit")
    func threshold() {
        #expect(DayChartDrag.dayStep(horizontal: 55, predicted: 135) == 0)
        #expect(DayChartDrag.dayStep(horizontal: 56, predicted: 60) == -1)
        #expect(DayChartDrag.dayStep(horizontal: -20, predicted: -101) == 1)
        #expect(!DayChartDrag.isHorizontal(13, vertical: 10))
        #expect(DayChartDrag.isHorizontal(-14, vertical: 10))
    }

    @Test("Solar visibility controls its forecast and the dashboard retains its last line")
    func toggles() {
        var filter = DayChartFilter.all
        for series in DayChartSeries.allCases where series != .solar {
            filter.toggle(series, keepingOneVisible: true)
        }
        filter.toggle(.solar, keepingOneVisible: true)
        #expect(filter.visibleSeries == [.solar])
        #expect(filter.showsSolarForecast)
        filter.toggle(.solar)
        #expect(filter.visibleSeries.isEmpty)
        #expect(!filter.showsSolarForecast)
        filter.toggle(.solar)
        #expect(filter.showsSolarForecast)
    }
}

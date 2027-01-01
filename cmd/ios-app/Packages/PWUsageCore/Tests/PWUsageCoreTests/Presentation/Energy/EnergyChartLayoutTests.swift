import CoreGraphics
import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct EnergyChartLayoutTests {
    private let tiles = [
        PowerFlowGrid.Tile(column: 1, row: 0, height: 45),
        PowerFlowGrid.Tile(column: 0, row: 1, height: 20),
        PowerFlowGrid.Tile(column: 0, row: 0, height: 30)
    ]

    @Test func wideRowsMatchTheTallestTile() {
        let frames = PowerFlowGrid(width: 280, stacked: false).frames(tiles)
        #expect(frames[0] == CGRect(x: 145, y: 0, width: 135, height: 45))
        #expect(frames[1] == CGRect(x: 0, y: 55, width: 135, height: 20))
        #expect(frames[2].height == 45)
    }

    @Test func narrowAndAccessibleLayoutsReadDownTheFirstColumn() {
        for grid in [PowerFlowGrid(width: 279, stacked: false), PowerFlowGrid(width: 360, stacked: true)] {
            let frames = grid.frames(tiles)
            #expect(frames.map(\.minY) == [70, 40, 0])
            #expect(frames.allSatisfy { $0.minX == 0 && $0.width == grid.cardWidth })
        }
    }

    @Test func labelThresholdUsesTheVisiblePartOfTheRate() throws {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let band = DayChartRateBand(start: start, end: start + 7200, period: .onPeak)
        let short = DayRateOverlay([band], visible: (start + 5401) ... (start + 8000))
        let clipped = try #require(short.bands.first)
        #expect(clipped.start == start + 5401)
        #expect(!short.showsLabel(for: clipped))
        let exact = DayRateOverlay([band], visible: (start + 5400) ... (start + 8000))
        let halfHour = try #require(exact.bands.first)
        #expect(exact.showsLabel(for: halfHour))
        #expect(DayRateOverlay([band], visible: band.end ... (band.end + 1)).bands.isEmpty)
        #expect(!DayRateOverlay([band], visible: start ... (start + 86400)).showsLabel(for: band))
    }

    @Test func emptyDayDistinguishesPastTodayAndFuture() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let scope = DayHistoryRequest.Scope(siteID: "home", generation: 0, timeZone: .gmt)
        func request(_ days: Double) -> DayHistoryRequest {
            DayHistoryRequest(scope: scope, selection: now + days * 86400, now: now)
        }
        #expect(DayEnergyContent.empty(request(-1), dateTitle: "Friday").message.contains("Friday"))
        #expect(DayEnergyContent.empty(request(0), dateTitle: "").title == "No energy data yet")
        #expect(DayEnergyContent.empty(request(1), dateTitle: "").title == "No forecast yet")
        let model = DayEnergyContent.future(request(1), intervals: [], pattern: nil, dailyUse: 12)
        #expect(!DayEnergyContent.showsChart(model))
    }
}

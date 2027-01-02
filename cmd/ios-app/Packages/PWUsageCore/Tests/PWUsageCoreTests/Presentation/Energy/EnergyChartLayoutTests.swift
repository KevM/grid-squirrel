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

    @Test func emptyDayDistinguishesPastTodayAndFuture() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let scope = DayHistoryRequest.Scope(siteID: "home", generation: 0, timeZone: .gmt)
        func request(_ days: Double) -> DayHistoryRequest {
            DayHistoryRequest(scope: scope, selection: now + days * 86400, now: now)
        }
        #expect(DayEnergyContent.empty(request(-1), dateTitle: "Friday").message.contains("Friday"))
        #expect(DayEnergyContent.empty(request(0), dateTitle: "").title == "No energy data yet")
        #expect(DayEnergyContent.empty(request(1), dateTitle: "").title == "No forecast yet")
    }

    @Test func absentInspectionHasNoLabelOrReadout() {
        #expect(DayEnergyScreen.zoomLabel(nil, timeZone: .gmt) == nil)
        let start = Date(timeIntervalSince1970: 0)
        let model = DayChartModel(
            futureDayStart: start, forecast: [], usualUse: nil, usualDailyUseKwh: nil, timeZone: .gmt)
        #expect(DayEnergyScreen.chart(model, []).readout(at: nil, filter: .all, timeZone: .gmt) == nil)
    }
}

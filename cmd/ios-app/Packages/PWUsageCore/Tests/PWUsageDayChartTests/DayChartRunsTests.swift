import Foundation
@testable import PWUsageDayChart
import Testing

@Suite("Day chart series gaps")
struct DayChartRunsTests {
    @Test func aMissingSlotSplitsASeriesIntoTwoRuns() {
        func point(_ slot: Int, _ solar: Double?) -> DayChartPoint? {
            let day = EnergyFlowDay(
                day: "2027-01-15", dayStart: Date(timeIntervalSince1970: 1_800_000_000),
                solarWh: (0 ... slot).map { $0 == slot ? solar.map { Float($0) } : nil },
                loadWh: Array(repeating: 1, count: slot + 1), gridWh: [], batteryWh: [], batterySoc: []
            )
            return DayChartModel(day: day, forecast: [], now: .distantPast, timeZone: .gmt).points.last
        }
        let points = [point(0, 1), point(1, 2), point(2, nil), point(3, 4)].compactMap(\.self)
        let runs = DayChartRuns.split(points) { $0.solarKw }
        let kilowatts = runs.map { $0.map(\.kilowatts) }
        let expected: [[Double]] = [[0.012, 0.024], [0.048]]
        #expect(kilowatts == expected)
        #expect(DayChartRuns.split(points) { $0.loadKw }.count == 1)
    }
}

import Foundation
import PWUsageCore
@testable import PWUsageHistory
import Testing

struct SavingsFlowSyncTests {
    private static let midnight = Date(timeIntervalSince1970: 1_799_971_200)

    @Test("The last grid slot belongs to the half-open bill cycle")
    func cycleBoundary() throws {
        let day = try #require(EnergyFlowDay(record: Self.day("2027-01-15", start: Self.midnight)))
        let cycle = DateInterval(start: Self.midnight, duration: 600)
        #expect(SavingsFlowSync.latestFlowReading(in: [day], cycle: cycle) == Self.midnight.addingTimeInterval(300))
    }

    private static func day(_ day: String, start: Date, solar: Double = 1) -> SiteDayRecord {
        let series = [Double?](repeating: solar, count: 288)
        return SiteDayRecord(
            day: day, dayStart: start, status: .complete, fetchedAt: start,
            solarWh: series,
            loadWh: series, gridWh: series, batteryWh: series, batterySoc: series
        )
    }
}

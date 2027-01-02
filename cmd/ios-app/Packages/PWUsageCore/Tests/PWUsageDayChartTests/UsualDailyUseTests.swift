import Foundation
import PWUsageDayChart
import Testing

@Suite("Usual daily use")
struct UsualDailyUseTests {
    private static let chicago = TimeZone(identifier: "America/Chicago") ?? .gmt
    private static let siteZone = SiteTimeZone(chicago)

    private static func local(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 0) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = chicago
        return calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour)) ?? Date()
    }

    /// Wednesday 2026-12-12 10:00 Chicago. Today is 2026-12-12; the window is 2026-11-14 to 2026-12-11.
    private static let now = local(2026, 12, 12, 10)

    /// A 288-slot day whose load totals `kwh`, with the first `missing` slots unread.
    private static func day(daysBeforeToday: Int, kwh: Double, missing: Int = 0) -> EnergyFlowDay {
        let start = siteZone.startOfDay(addingDays: -daysBeforeToday, to: now)
        let perSlot = Float(kwh * 1000 / 288)
        let load: [Float?] = (0 ..< 288).map { $0 < missing ? nil : perSlot }
        let empty = [Float?](repeating: 0, count: 288)
        return EnergyFlowDay(
            day: siteZone.localDayString(for: start),
            dayStart: start,
            solarWh: empty,
            loadWh: load,
            gridWh: empty,
            batteryWh: empty,
            batterySoc: empty
        )
    }

    /// Complete days 1 to `count` days before today, valued 10, 20, 30... kWh.
    private static func completeDays(_ count: Int) -> [EnergyFlowDay] {
        (1 ... count).map { day(daysBeforeToday: $0, kwh: Double($0) * 10) }
    }

    @Test("Median of complete days before today")
    func medianOfCompleteDays() throws {
        let days = Self.completeDays(7)
        let median = try #require(UsualDailyUse.medianKwh(days: days, now: Self.now, timeZone: Self.chicago))
        #expect(abs(median - 40) < 0.01)
    }

    @Test("Even count averages the two middle days")
    func evenCountAveragesMiddlePair() throws {
        let days = Self.completeDays(8)
        let median = try #require(UsualDailyUse.medianKwh(days: days, now: Self.now, timeZone: Self.chicago))
        #expect(abs(median - 45) < 0.01)
    }

    @Test("Skips today even when it is complete")
    func skipsToday() throws {
        let days = Self.completeDays(7) + [Self.day(daysBeforeToday: 0, kwh: 1000)]
        let median = try #require(UsualDailyUse.medianKwh(days: days, now: Self.now, timeZone: Self.chicago))
        #expect(abs(median - 40) < 0.01)
    }

    @Test("Skips days with more than three unread slots")
    func skipsDaysWithGaps() throws {
        let gapped = Self.day(daysBeforeToday: 8, kwh: 1000, missing: 4)
        let days = Self.completeDays(7) + [gapped]
        let median = try #require(UsualDailyUse.medianKwh(days: days, now: Self.now, timeZone: Self.chicago))
        #expect(abs(median - 40) < 0.01)
    }

    @Test("Keeps days with up to three unread slots")
    func keepsDaysWithSmallGaps() throws {
        let tolerated = Self.day(daysBeforeToday: 8, kwh: 1000, missing: 3)
        let days = Self.completeDays(7) + [tolerated]
        let median = try #require(UsualDailyUse.medianKwh(days: days, now: Self.now, timeZone: Self.chicago))
        #expect(abs(median - 45) < 0.01)
    }

    @Test("Publishes nothing under seven complete days")
    func nilUnderSevenDays() {
        #expect(UsualDailyUse.medianKwh(days: Self.completeDays(6), now: Self.now, timeZone: Self.chicago) == nil)
        #expect(UsualDailyUse.medianKwh(days: [], now: Self.now, timeZone: Self.chicago) == nil)
    }

    @Test("Ignores days outside the 28-day window")
    func ignoresDaysOutsideWindow() throws {
        let oldest = Self.day(daysBeforeToday: 28, kwh: 5)
        let outside = Self.day(daysBeforeToday: 29, kwh: 1000)
        let days = Self.completeDays(7) + [oldest, outside]
        let median = try #require(UsualDailyUse.medianKwh(days: days, now: Self.now, timeZone: Self.chicago))
        // The 28-day-old day (5 kWh) is in the window; the 29-day-old day (1000 kWh) is not.
        // Sorted: 5, 10, 20, 30, 40, 50, 60, 70, so the middle pair is 30 and 40.
        #expect(abs(median - 35) < 0.01)
    }
}

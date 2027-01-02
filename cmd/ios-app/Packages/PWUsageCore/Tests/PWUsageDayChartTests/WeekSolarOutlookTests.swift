import Foundation
import PWUsageDayChart
import Testing

@Suite("Week solar outlook")
struct WeekSolarOutlookTests {
    private static let chicago = TimeZone(identifier: "America/Chicago") ?? .gmt

    private static func local(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 0) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = chicago
        return calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour)) ?? Date()
    }

    /// One interval per hour from `start` up to `end`, each at `kilowatts`.
    private static func hourly(from start: Date, to end: Date, kilowatts: Double) -> [SolarForecastInterval] {
        stride(from: start.timeIntervalSince1970, to: end.timeIntervalSince1970, by: 3600).map { seconds in
            let begin = Date(timeIntervalSince1970: seconds)
            return SolarForecastInterval(
                periodStart: begin, periodEnd: begin.addingTimeInterval(3600), powerKw: kilowatts
            )
        }
    }

    /// One interval covering a whole local day at a constant rate that yields `kwh` for the day.
    private static func dayIntervals(_ kwhByDay: [Date: Double]) -> [SolarForecastInterval] {
        kwhByDay.map { dayStart, kwh in
            SolarForecastInterval(
                periodStart: dayStart, periodEnd: dayStart.addingTimeInterval(86_400), powerKw: kwh / 24
            )
        }
    }

    /// Wednesday 2026-12-12 10:00 Chicago; tomorrow is 2026-12-13.
    private static let now = local(2026, 12, 12, 10)

    @Test func scaleIncludesUsageAndLeavesRoomForTheLabel() throws {
        let intervals = Self.hourly(from: Self.local(2026, 12, 13), to: Self.local(2026, 12, 20), kilowatts: 0.25)
        let forecast = try #require(WeekSolarOutlook(
            intervals: intervals, usualDailyUseKwh: 10, timeZone: Self.chicago, now: Self.now
        ))
        #expect(WeekSolarScale(outlook: forecast).domain.upperBound == 11.5)
        #expect(Set(forecast.days.map(WeekSolarScale.key)).count == 7)
    }

    @Test("Sums tomorrow through day +7, one entry per local day")
    func sevenDaysFromTomorrow() throws {
        let intervals = Self.hourly(from: Self.local(2026, 12, 12), to: Self.local(2026, 12, 20), kilowatts: 1)
        let outlook = try #require(WeekSolarOutlook(
            intervals: intervals, usualDailyUseKwh: nil, timeZone: Self.chicago, now: Self.now
        ))
        #expect(outlook.days.map(\.dayStart) == (13 ... 19).map { Self.local(2026, 12, $0) })
        #expect(outlook.days.allSatisfy { abs($0.solarKwh - 24) < 1e-9 && $0.isComplete })
    }

    @Test("Today's production is excluded")
    func excludesToday() throws {
        let today = Self.hourly(from: Self.local(2026, 12, 12), to: Self.local(2026, 12, 13), kilowatts: 100)
        let tomorrow = Self.hourly(from: Self.local(2026, 12, 13), to: Self.local(2026, 12, 14), kilowatts: 1)
        let outlook = try #require(WeekSolarOutlook(
            intervals: today + tomorrow, usualDailyUseKwh: nil, timeZone: Self.chicago, now: Self.now
        ))
        #expect(outlook.days.first?.dayStart == Self.local(2026, 12, 13))
        #expect(abs((outlook.days.first?.solarKwh ?? 0) - 24) < 1e-9)
    }

    @Test("Each day carries Smart Shift's trust in its forecast; day +7 takes the last tier")
    func forecastWeightsFollowSmartShift() throws {
        let intervals = Self.hourly(from: Self.local(2026, 12, 12), to: Self.local(2026, 12, 20), kilowatts: 1)
        let outlook = try #require(WeekSolarOutlook(
            intervals: intervals, usualDailyUseKwh: nil, timeZone: Self.chicago, now: Self.now
        ))
        #expect(outlook.days.map(\.forecastWeight) == [1, 1, 0.75, 0.75, 0.5, 0.5, 0.5])
        #expect(outlook.days.map(\.isFaded) == [false, false, true, true, true, true, true])
    }

    @Test("A day the forecast ends inside is kept but marked incomplete")
    func partialDayMarkedIncomplete() throws {
        let intervals = Self.hourly(from: Self.local(2026, 12, 12), to: Self.local(2026, 12, 17, 12), kilowatts: 1)
        let outlook = try #require(WeekSolarOutlook(
            intervals: intervals, usualDailyUseKwh: nil, timeZone: Self.chicago, now: Self.now
        ))
        #expect(outlook.days.map(\.dayStart) == (13 ... 17).map { Self.local(2026, 12, $0) })
        #expect(outlook.days.map(\.isComplete) == [true, true, true, true, false])
        #expect(abs((outlook.days.last?.solarKwh ?? 0) - 12) < 1e-9)
    }

    @Test("A four-day batch gives the three days it covers after tomorrow")
    func dropsUncoveredDays() throws {
        let intervals = Self.hourly(from: Self.local(2026, 12, 12), to: Self.local(2026, 12, 16), kilowatts: 1)
        let outlook = try #require(WeekSolarOutlook(
            intervals: intervals, usualDailyUseKwh: nil, timeZone: Self.chicago, now: Self.now
        ))
        #expect(outlook.days.map(\.dayStart) == (13 ... 15).map { Self.local(2026, 12, $0) })
    }

    @Test("Fall-back day sums twenty-five hours of production")
    func dstDaySumsTwentyFiveHours() throws {
        let start = Self.local(2026, 10, 31)
        let intervals = Self.hourly(from: start, to: start.addingTimeInterval(80 * 3600), kilowatts: 1)
        let outlook = try #require(WeekSolarOutlook(
            intervals: intervals, usualDailyUseKwh: nil, timeZone: Self.chicago,
            now: Self.local(2026, 10, 30, 12)
        ))
        let fallBack = try #require(outlook.days.first { $0.dayStart == Self.local(2026, 11, 1) })
        #expect(abs(fallBack.solarKwh - 25) < 1e-9)
        #expect(fallBack.isComplete)
    }

    @Test("Coverage ratio and over/under counts against usual use")
    func coverageRatioAndCounts() throws {
        let solar: [Double] = [24, 31, 9, 14, 27, 33, 30]
        let days = (13 ... 19).map { Self.local(2026, 12, $0) }
        let intervals = Self.dayIntervals(Dictionary(uniqueKeysWithValues: zip(days, solar)))
        let outlook = try #require(WeekSolarOutlook(
            intervals: intervals, usualDailyUseKwh: 28, timeZone: Self.chicago, now: Self.now
        ))
        let ratio = try #require(outlook.coverageRatio)
        #expect(abs(ratio - 168.0 / 196.0) < 1e-9)
        #expect(outlook.overDays == 0)
        #expect(outlook.underDays == 1)
    }

    @Test("Without usual use there is no ratio and no counts")
    func noUsualUseNoComparison() throws {
        let intervals = Self.hourly(from: Self.local(2026, 12, 12), to: Self.local(2026, 12, 20), kilowatts: 1)
        let outlook = try #require(WeekSolarOutlook(
            intervals: intervals, usualDailyUseKwh: nil, timeZone: Self.chicago, now: Self.now
        ))
        #expect(outlook.usualDailyUseKwh == nil)
        #expect(outlook.coverageRatio == nil)
        #expect(outlook.overDays == 0)
        #expect(outlook.underDays == 0)
    }

    @Test("No production from tomorrow on gives no outlook")
    func nilWithoutProduction() {
        let dark = Self.hourly(from: Self.local(2026, 12, 12), to: Self.local(2026, 12, 20), kilowatts: 0)
        #expect(WeekSolarOutlook(
            intervals: dark, usualDailyUseKwh: 28, timeZone: Self.chicago, now: Self.now
        ) == nil)
        #expect(WeekSolarOutlook(
            intervals: [], usualDailyUseKwh: 28, timeZone: Self.chicago, now: Self.now
        ) == nil)
    }

    @Test("Just after local midnight the batch re-anchors to the new tomorrow")
    func afterMidnightReanchors() throws {
        let intervals = Self.hourly(from: Self.local(2026, 12, 12), to: Self.local(2026, 12, 21), kilowatts: 1)
        let justAfterMidnight = Self.local(2026, 12, 13, 0).addingTimeInterval(300)
        let outlook = try #require(WeekSolarOutlook(
            intervals: intervals, usualDailyUseKwh: nil, timeZone: Self.chicago, now: justAfterMidnight
        ))
        #expect(outlook.days.first?.dayStart == Self.local(2026, 12, 14))
        #expect(outlook.days.count == 7)
        #expect(outlook.days[3].isFaded)
        #expect(outlook.days[3].dayStart == Self.local(2026, 12, 17))
    }

    @Test("A trailing partial day with no production is dropped")
    func dropsNightSliver() throws {
        let adelaide = TimeZone(identifier: "Australia/Adelaide") ?? .gmt
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = adelaide
        let now = calendar.date(from: DateComponents(year: 2026, month: 12, day: 12, hour: 10)) ?? Date()
        let firstDay = calendar.date(from: DateComponents(year: 2026, month: 12, day: 13)) ?? Date()
        let lastDay = calendar.date(from: DateComponents(year: 2026, month: 12, day: 19)) ?? Date()
        let intervals = Self.hourly(from: firstDay, to: lastDay, kilowatts: 1)
            + [SolarForecastInterval(
                periodStart: lastDay, periodEnd: lastDay.addingTimeInterval(1800), powerKw: 0
            )]
        let outlook = try #require(WeekSolarOutlook(
            intervals: intervals, usualDailyUseKwh: 20, timeZone: adelaide, now: now
        ))
        #expect(outlook.days.count == 6)
        let allComplete = outlook.days.allSatisfy(\.isComplete)
        #expect(allComplete)
    }
}

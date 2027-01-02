import Foundation
@testable import PWUsageDayChart
import Testing

@Suite("Day chart future days and midpoints")
struct DayChartFutureDayTests {
    private static let zone = TimeZone(identifier: "America/Los_Angeles") ?? .gmt

    private static func localMidnight(_ year: Int, _ month: Int, _ day: Int) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.date(from: DateComponents(year: year, month: month, day: day)) ?? .distantPast
    }

    private static func localTime(_ dayStart: Date, hour: Int, minute: Int = 0) -> Date {
        dayStart.addingTimeInterval(Double(hour * 3600 + minute * 60))
    }

    private static func interval(from start: Date, to end: Date, kw powerKw: Double) -> SolarForecastInterval {
        SolarForecastInterval(periodStart: start, periodEnd: end, powerKw: powerKw)
    }

    private static func flowDay(dayStart: Date) -> EnergyFlowDay {
        EnergyFlowDay(
            day: "2026-11-10", dayStart: dayStart, solarWh: [250], loadWh: [], gridWh: [], batteryWh: [],
            batterySoc: [nil]
        )
    }

    @Test("Forecast points sit at interval midpoints")
    func forecastPointsAtIntervalMidpoints() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart),
            forecast: [
                Self.interval(from: Self.localTime(dayStart, hour: 9), to: Self.localTime(dayStart, hour: 10), kw: 2)
            ],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(model.forecast == [
            DayChartForecastPoint(time: Self.localTime(dayStart, hour: 9, minute: 30), powerKw: 2)
        ])
    }

    @Test("Today is unchanged apart from the midpoint")
    func todayUnchangedExceptMidpoint() {
        let dayStart = Self.localMidnight(2026, 11, 10)
        let model = DayChartModel(
            day: Self.flowDay(dayStart: dayStart),
            forecast: [
                Self.interval(from: Self.localTime(dayStart, hour: 9), to: Self.localTime(dayStart, hour: 10), kw: 2)
            ],
            now: Self.localTime(dayStart, hour: 11),
            timeZone: Self.zone
        )
        #expect(!model.isFuture)
        #expect(model.expectedTotals == nil)
        #expect(model.expectedUse.isEmpty)
        #expect(model.hasReadings)
        #expect(model.now == Self.localTime(dayStart, hour: 11))
        #expect(model.axisEnd == Self.localTime(dayStart, hour: 11))
    }

    private static func pattern(_ homeKw: [Int: Double?]) -> LoadTimingForecastEstimator.PlanningContext {
        LoadTimingForecastEstimator.PlanningContext(
            timeZone: zone.identifier,
            slots: homeKw.keys.sorted().map {
                LoadTimingForecastEstimator.PlanningSlot(
                    localMinute: $0, homeKw: homeKw[$0] ?? nil, batteryNetChargeKw: nil
                )
            },
            asOf: .distantPast
        )
    }

    private static func futureModel(
        context: LoadTimingForecastEstimator.PlanningContext?, usualDailyUseKwh: Double? = nil
    ) -> DayChartModel {
        let dayStart = localMidnight(2026, 11, 12)
        return DayChartModel(
            futureDayStart: dayStart,
            forecast: [
                interval(from: localTime(dayStart, hour: 9), to: localTime(dayStart, hour: 10), kw: 2),
                interval(from: localTime(dayStart, hour: 10), to: localTime(dayStart, hour: 12), kw: 4)
            ],
            usualUse: context,
            usualDailyUseKwh: usualDailyUseKwh,
            timeZone: zone
        )
    }

    @Test("A future day has no readings and spans the whole day")
    func futureDayHasNoReadings() {
        let dayStart = Self.localMidnight(2026, 11, 12)
        let model = Self.futureModel(context: nil)
        #expect(model.points.isEmpty)
        #expect(!model.hasReadings)
        #expect(model.now == nil)
        #expect(model.isFuture)
        #expect(model.dayStart == dayStart)
        #expect(model.axisEnd == Self.localMidnight(2026, 11, 13))
        #expect(model.forecast.map(\.time) == [
            Self.localTime(dayStart, hour: 9, minute: 30), Self.localTime(dayStart, hour: 11)
        ])
        #expect(model.expectedUse.isEmpty)
    }

    @Test("A future day's expected use follows the pattern at slot midpoints")
    func futureDayExpectedUseFromPattern() {
        let dayStart = Self.localMidnight(2026, 11, 12)
        let model = Self.futureModel(context: Self.pattern([0: 1.0, 30: 1.5, 60: nil]))
        #expect(model.expectedUse == [
            DayChartForecastPoint(time: Self.localTime(dayStart, hour: 0, minute: 15), powerKw: 1.0),
            DayChartForecastPoint(time: Self.localTime(dayStart, hour: 0, minute: 45), powerKw: 1.5)
        ])
        #expect(model.yDomain.upperBound >= 4)
    }

    @Test("A future day's totals are solar kWh and, with a pattern, use kWh")
    func futureDayTotals() {
        let withPattern = Self.futureModel(context: Self.pattern([0: 1.0, 30: 1.5, 60: nil]))
        let solar = 2.0 + 4.0 * 2
        #expect(withPattern.expectedTotals == DayChartExpectedTotals(solarKwh: solar, useKwh: 1.25))
        let without = Self.futureModel(context: nil)
        #expect(without.expectedTotals == DayChartExpectedTotals(solarKwh: solar, useKwh: nil))
    }

    @Test("With a usual daily use, the total is that figure and the pattern's shape scales to it")
    func futureDayUseMatchesUsualDailyUse() {
        let model = Self.futureModel(context: Self.pattern([0: 1.0, 30: 1.5, 60: nil]), usualDailyUseKwh: 2.5)
        #expect(model.expectedTotals?.useKwh == 2.5)
        #expect(model.expectedUse.map(\.powerKw) == [2.0, 3.0])
        let withoutPattern = Self.futureModel(context: nil, usualDailyUseKwh: 28)
        #expect(withoutPattern.expectedTotals?.useKwh == 28)
        #expect(withoutPattern.expectedUse.isEmpty)
    }

    @Test("Totals clip an interval that straddles local midnight")
    func futureDayTotalsClipAtMidnight() {
        let dayStart = Self.localMidnight(2026, 11, 12)
        let model = DayChartModel(
            futureDayStart: dayStart,
            forecast: [
                Self.interval(from: Self.localTime(dayStart, hour: -1), to: Self.localTime(dayStart, hour: 1), kw: 2),
                Self.interval(from: Self.localTime(dayStart, hour: 23), to: Self.localTime(dayStart, hour: 25), kw: 4)
            ],
            usualUse: nil,
            timeZone: Self.zone
        )
        #expect(model.expectedTotals == DayChartExpectedTotals(solarKwh: 2 + 4, useKwh: nil))
    }

    @Test("A future day's selection reads the forecast line and no readings")
    func futureDaySelection() {
        let dayStart = Self.localMidnight(2026, 11, 12)
        let model = Self.futureModel(context: nil)
        let selection = model.selection(at: Self.localTime(dayStart, hour: 10, minute: 15))
        #expect(selection.point == nil)
        #expect(selection.time == Self.localTime(dayStart, hour: 10, minute: 15))
        // 9:30 is 2 kW and 11:00 is 4 kW, so 10:15 is halfway.
        #expect(selection.forecastKw == 3)
        #expect(model.selection(at: Self.localTime(dayStart, hour: 3)).forecastKw == nil)
    }

    private static func flatPattern(_ homeKw: Double) -> LoadTimingForecastEstimator.PlanningContext {
        pattern(Dictionary(uniqueKeysWithValues: stride(from: 0, to: 1440, by: 30).map { ($0, homeKw) }))
    }

    @Test("A spring-forward day has 46 unique expected-use steps and 23 hours of use")
    func expectedUseOnSpringForwardDay() {
        let model = DayChartModel(
            futureDayStart: Self.localMidnight(2026, 3, 8), forecast: [], usualUse: Self.flatPattern(2),
            timeZone: Self.zone
        )
        #expect(model.expectedUse.count == 46)
        #expect(Set(model.expectedUse.map(\.time)).count == 46)
        #expect(model.expectedTotals?.useKwh == 46)
    }

    @Test("A fall-back day has 50 unique expected-use steps and 25 hours of use")
    func expectedUseOnFallBackDay() {
        let model = DayChartModel(
            futureDayStart: Self.localMidnight(2026, 11, 1), forecast: [], usualUse: Self.flatPattern(2),
            timeZone: Self.zone
        )
        #expect(model.expectedUse.count == 50)
        #expect(Set(model.expectedUse.map(\.time)).count == 50)
        #expect(model.expectedTotals?.useKwh == 50)
    }
}

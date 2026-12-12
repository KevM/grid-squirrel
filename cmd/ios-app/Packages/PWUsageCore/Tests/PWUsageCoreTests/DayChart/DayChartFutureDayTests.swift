import Foundation
@testable import PWUsageCore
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

    private static func futureModel(context: LoadTimingForecastEstimator.PlanningContext?) -> DayChartModel {
        let dayStart = localMidnight(2026, 11, 12)
        return DayChartModel(
            futureDayStart: dayStart,
            forecast: [
                interval(from: localTime(dayStart, hour: 9), to: localTime(dayStart, hour: 10), kw: 2),
                interval(from: localTime(dayStart, hour: 10), to: localTime(dayStart, hour: 12), kw: 4)
            ],
            usualUse: context,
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
}

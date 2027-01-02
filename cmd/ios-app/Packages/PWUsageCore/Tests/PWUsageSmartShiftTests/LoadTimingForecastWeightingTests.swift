import Foundation
@testable import PWUsageSmartShift
import Testing

/// Smart Shift trusts the forecast fully for days 1-3, then mixes it with the
/// site's grid history (0.75 on days 4-5, 0.5 on days 6-7). Day 1 is today.
struct LoadTimingForecastWeightingTests {
    typealias Estimator = LoadTimingForecastEstimator

    private static let chicagoZone = TimeZone(identifier: "America/Chicago") ?? .gmt
    private let chicago = SiteTimeZone(chicagoZone)

    /// 10:00 local on a date, in America/Chicago.
    private func tenAM(_ year: Int, _ month: Int, _ day: Int) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = Self.chicagoZone
        return calendar.date(from: DateComponents(year: year, month: month, day: day, hour: 10)) ?? .distantPast
    }

    private func noon(ofDay day: Int, from now: Date) -> Date {
        chicago.startOfDay(addingDays: day - 1, to: now).addingTimeInterval(12 * 3600)
    }

    private func model(now: Date, gridExport: Double? = 2, dull: Double? = 0, cautious: Bool = false,
                       clockStart: Date? = nil, today: Date? = nil) -> Estimator.FlowModel {
        let slots = stride(from: 0, to: 1440, by: 30).map {
            Estimator.PlanningSlot(localMinute: $0, homeKw: 1, batteryNetChargeKw: 0,
                                   gridNetExportKw: gridExport, cautiousGridNetExportKw: dull)
        }
        let context = Estimator.PlanningContext(timeZone: "America/Chicago", slots: slots, asOf: now)
        let end = now.addingTimeInterval(Estimator.forecastWindow)
        let intervals = stride(from: 0, to: 7 * 24, by: 1).map { hour -> SolarForecastInterval in
            let from = now.addingTimeInterval(TimeInterval(hour) * 3600)
            return SolarForecastInterval(periodStart: from, periodEnd: from.addingTimeInterval(3600), powerKw: 5)
        }
        let start = clockStart ?? now
        let clock = Estimator.WallClock(siteTimeZone: chicago, from: start, to: start.addingTimeInterval(9 * 86_400))
        let base = Estimator.FlowModel(projection: .forecast(intervals: intervals, context: context), clock: clock,
                                       forecastStart: now, forecastEnd: end, tariffs: [], today: today)
        return cautious ? base.cautiousModel() : base
    }

    private let now = Date(timeIntervalSince1970: 1_792_508_400) // 2026-10-20 10:00 CDT

    @Test func dayOneToThreeUseForecastOnly() throws {
        let flow = try #require(model(now: now).flow(at: noon(ofDay: 3, from: now)))
        #expect(flow.netExportKw == 4)
    }

    @Test func dayFourMixesThreeQuarters() throws {
        let flow = try #require(model(now: now).flow(at: noon(ofDay: 4, from: now)))
        #expect(abs(flow.netExportKw - 3.5) < 1e-9)
        #expect(abs(flow.physicalSurplusKw - 3.5) < 1e-9)
    }

    @Test func daySixMixesHalf() throws {
        let flow = try #require(model(now: now).flow(at: noon(ofDay: 6, from: now)))
        #expect(abs(flow.netExportKw - 3) < 1e-9)
    }

    @Test func cautiousMixUsesDullDay() throws {
        let flow = try #require(model(now: now, cautious: true).flow(at: noon(ofDay: 4, from: now)))
        let dullHistory: Double = 2 + (0 - 2) / 7.0.squareRoot()
        let expected: Double = 0.75 * 4 + 0.25 * dullHistory
        #expect(abs(flow.netExportKw - expected) < 1e-9)
    }

    @Test func missingHistorySideUsesForecastFully() throws {
        let flow = try #require(model(now: now, gridExport: nil, dull: nil).flow(at: noon(ofDay: 5, from: now)))
        #expect(flow.netExportKw == 4)
    }

    @Test func missingForecastIntervalUsesHistoryFully() throws {
        let day5 = noon(ofDay: 5, from: now)
        let slots = stride(from: 0, to: 1440, by: 30).map {
            Estimator.PlanningSlot(localMinute: $0, homeKw: 1, batteryNetChargeKw: 0, gridNetExportKw: 2)
        }
        let context = Estimator.PlanningContext(timeZone: "America/Chicago", slots: slots, asOf: now)
        let intervals = [SolarForecastInterval(periodStart: now, periodEnd: now.addingTimeInterval(3600), powerKw: 5)]
        let clock = Estimator.WallClock(siteTimeZone: chicago, from: now, to: now.addingTimeInterval(9 * 86_400))
        let flowModel = Estimator.FlowModel(projection: .forecast(intervals: intervals, context: context), clock: clock,
                                            forecastStart: now, forecastEnd: now.addingTimeInterval(7 * 86_400),
                                            tariffs: [])
        #expect(flowModel.hasForecast(at: day5))
        #expect(flowModel.hasContext(at: day5))
        #expect(flowModel.flow(at: day5)?.netExportKw == 2)
    }

    @Test func weightEdgesAtLocalMidnight() {
        // Day 1 is 29 Oct; the 25-hour 1 Nov is day 4 and starts the 0.75 weight.
        let fallBackNow = tenAM(2026, 10, 29)
        let flowModel = model(now: fallBackNow)
        let dayFour = chicago.startOfDay(addingDays: 3, to: fallBackNow)
        let daySix = chicago.startOfDay(addingDays: 5, to: fallBackNow)
        #expect(flowModel.boundaries.contains(dayFour))
        #expect(flowModel.boundaries.contains(daySix))
        #expect(flowModel.forecastWeight(at: dayFour.addingTimeInterval(-1)) == 1)
        #expect(flowModel.forecastWeight(at: dayFour) == 0.75)
        #expect(flowModel.forecastWeight(at: daySix.addingTimeInterval(-1)) == 0.75)
        #expect(flowModel.forecastWeight(at: daySix) == 0.5)
        #expect(flowModel.forecastWeight(at: now.addingTimeInterval(-3600)) == 0)
    }

    @Test func afterMidnightWeightsReanchor() throws {
        // The batch was fetched at 10:00; the phone looks at 00:30 the next day.
        let lateNow = chicago.startOfDay(addingDays: 1, to: now).addingTimeInterval(1800)
        let flowModel = model(now: now, clockStart: lateNow)
        // The former day 4 (21 Oct + 3 days) is now day 3.
        let formerDayFour = noon(ofDay: 4, from: now)
        #expect(flowModel.forecastWeight(at: formerDayFour) == 1)
        #expect(try #require(flowModel.flow(at: formerDayFour)).netExportKw == 4)
    }

    @Test func weightsCountFromTodayNotAStaleProjectionStart() throws {
        // The balance is from 23:40; the phone plans at 00:10, so day 1 is the new local day.
        let midnight = chicago.startOfDay(addingDays: 1, to: now)
        let staleStart = midnight.addingTimeInterval(-20 * 60)
        let flowModel = model(now: staleStart, clockStart: staleStart, today: midnight.addingTimeInterval(10 * 60))
        // Two days after the new today is day 3: fully trusted, not the 0.75 a stale anchor
        // (counting from yesterday) would give.
        let dayThree = chicago.startOfDay(addingDays: 2, to: midnight).addingTimeInterval(12 * 3600)
        #expect(flowModel.forecastWeight(at: dayThree) == 1)
    }

    @Test func assumptionTextDescribesMix() {
        let context = Estimator.PlanningContext(
            timeZone: "America/Chicago",
            slots: [Estimator.PlanningSlot(localMinute: 0, homeKw: 1, batteryNetChargeKw: 0, gridNetExportKw: 2)],
            asOf: now)
        let text = Estimator.assumptions(for: .forecast(intervals: [], context: context))
        #expect(text.contains { $0.contains("then a mix of your forecast and your last four weeks through day 7") })
    }
}

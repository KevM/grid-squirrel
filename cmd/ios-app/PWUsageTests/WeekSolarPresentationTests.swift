import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Week solar presentation")
struct WeekSolarPresentationTests {
    private let timeZone = TimeZone(identifier: "America/Chicago") ?? .gmt
    private let locale = Locale(identifier: "en_US")

    /// Monday 1:30 PM, so tomorrow is a Tuesday.
    private var now: Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.date(from: DateComponents(year: 2027, month: 1, day: 18, hour: 13, minute: 30)) ?? .now
    }

    private func dayStart(_ offset: Int) -> Date {
        SiteTimeZone(timeZone).startOfDay(addingDays: offset, to: now)
    }

    /// One interval per local day from tomorrow, each spreading `kwh[i]` evenly over the 24 hours.
    private func outlook(kwh: [Double], usual: Double?) throws -> WeekSolarOutlook {
        let intervals = kwh.enumerated().map { index, value in
            SolarForecastInterval(
                periodStart: dayStart(index + 1), periodEnd: dayStart(index + 2), powerKw: value / 24
            )
        }
        return try #require(WeekSolarOutlook(
            intervals: intervals, usualDailyUseKwh: usual, timeZone: timeZone, now: now
        ))
    }

    @Test func summaryWithUsualUse() throws {
        let outlook = try outlook(kwh: Array(repeating: 24, count: 7), usual: 28)
        #expect(DashboardPresentation.weekSolarSummary(outlook) == "Solar should cover about 86% of your usual use")
    }

    @Test func summaryWithoutUsualUse() throws {
        let outlook = try outlook(kwh: [10, 33.2, 20, 5, 12, 8, 30], usual: nil)
        #expect(DashboardPresentation.weekSolarSummary(outlook) == "Up to about 33 kWh of solar a day")
    }

    @Test func futureDayBadgeFollowsForecastTrust() {
        #expect(DayEnergyPresentation.futureBadge(dayOffset: 1) == "Forecast")
        #expect(DayEnergyPresentation.futureBadge(dayOffset: 3) == "Less certain forecast")
        #expect(DayEnergyPresentation.futureBadge(dayOffset: 7) == "Less certain forecast")
    }

    @Test func usualUseLineLabel() {
        #expect(DashboardPresentation.weekSolarUsualLabel(31.6) == "Usual 32 kWh")
    }

    @Test func voiceOverDayLabel() throws {
        let outlook = try outlook(kwh: [9, 40, 28, 28, 28, 28, 28], usual: 28)
        let label = DashboardPresentation.weekSolarDayLabel(
            outlook.days[0], usualDailyUseKwh: 28, timeZone: timeZone, locale: locale
        )
        #expect(label == "Tuesday, about 9 kWh of solar, under your usual 28")
    }

    @Test func voiceOverDayLabelOverUsualAndWithoutUsual() throws {
        let outlook = try outlook(kwh: [9, 40, 28, 28, 28, 28, 28], usual: 28)
        #expect(DashboardPresentation.weekSolarDayLabel(
            outlook.days[1], usualDailyUseKwh: 28, timeZone: timeZone, locale: locale
        ) == "Wednesday, about 40 kWh of solar, over your usual 28")
        #expect(DashboardPresentation.weekSolarDayLabel(
            outlook.days[1], usualDailyUseKwh: nil, timeZone: timeZone, locale: locale
        ) == "Wednesday, about 40 kWh of solar")
    }

    @Test func voiceOverDayLabelFlagsFadedDays() throws {
        let outlook = try outlook(kwh: Array(repeating: 20, count: 7), usual: nil)
        #expect(DashboardPresentation.weekSolarDayLabel(
            outlook.days[3], usualDailyUseKwh: nil, timeZone: timeZone, locale: locale
        ) == "Friday, about 20 kWh of solar, forecast less certain")
    }

    @Test func nextArrowStopsAtDaySeven() {
        #expect(DayEnergyNavigation.canStepForward(from: nil, now: now, timeZone: timeZone))
        #expect(DayEnergyNavigation.canStepForward(from: dayStart(6), now: now, timeZone: timeZone))
        #expect(!DayEnergyNavigation.canStepForward(from: dayStart(7), now: now, timeZone: timeZone))
    }

    @Test func aPastDayHasANegativeOffsetAndCanStepForward() {
        let yesterday = dayStart(-1)
        #expect(DayEnergyNavigation.dayOffset(of: yesterday, now: now, timeZone: timeZone) == -1)
        #expect(DayEnergyNavigation.dayOffset(of: dayStart(3), now: now, timeZone: timeZone) == 3)
        #expect(DayEnergyNavigation.canStepForward(from: yesterday, now: now, timeZone: timeZone))
    }

    @Test func aDateThatBecameTodayResolvesToLiveReadings() {
        let tomorrow = dayStart(1)
        #expect(DayEnergyNavigation.resolved(tomorrow, now: now, timeZone: timeZone) == tomorrow)
        // After local midnight the same date is today.
        #expect(DayEnergyNavigation.resolved(tomorrow, now: dayStart(1).addingTimeInterval(60), timeZone: timeZone)
            == nil)
        #expect(DayEnergyNavigation.resolved(nil, now: now, timeZone: timeZone) == nil)
    }

    @Test func aPastDayStaysPastAfterMidnight() {
        let yesterday = dayStart(-1)
        #expect(DayEnergyNavigation.resolved(yesterday, now: now, timeZone: timeZone) == yesterday)
        let nextMidnight = dayStart(1).addingTimeInterval(60)
        #expect(DayEnergyNavigation.resolved(yesterday, now: nextMidnight, timeZone: timeZone) == yesterday)
        #expect(DayEnergyNavigation.resolved(dayStart(-30), now: nextMidnight, timeZone: timeZone) == dayStart(-30))
    }

    @Test func steppingBackFromTodayWalksIntoThePast() {
        let yesterday = DayEnergyNavigation.stepped(nil, by: -1, now: now, timeZone: timeZone)
        #expect(yesterday == dayStart(-1))
        #expect(DayEnergyNavigation.stepped(yesterday, by: -1, now: now, timeZone: timeZone) == dayStart(-2))
        // Forward from yesterday is today, which is nil so the screen shows live readings.
        #expect(DayEnergyNavigation.stepped(yesterday, by: 1, now: now, timeZone: timeZone) == nil)
    }

    @Test func steppingWalksForwardAndStopsAtDaySeven() {
        let tomorrow = DayEnergyNavigation.stepped(nil, by: 1, now: now, timeZone: timeZone)
        #expect(tomorrow == dayStart(1))
        #expect(DayEnergyNavigation.stepped(tomorrow, by: 1, now: now, timeZone: timeZone) == dayStart(2))
        // Back from tomorrow is today, which is nil so the screen shows live readings.
        #expect(DayEnergyNavigation.stepped(tomorrow, by: -1, now: now, timeZone: timeZone) == nil)
        #expect(DayEnergyNavigation.stepped(dayStart(7), by: 1, now: now, timeZone: timeZone) == dayStart(7))
        #expect(DayEnergyNavigation.clamped(dayStart(12), now: now, timeZone: timeZone) == dayStart(7))
        #expect(DayEnergyNavigation.clamped(dayStart(-9), now: now, timeZone: timeZone) == dayStart(-9))
        #expect(DayEnergyNavigation.clamped(now, now: now, timeZone: timeZone) == nil)
    }

    @Test func latestDayIsSevenDaysAhead() {
        #expect(DayEnergyNavigation.latestDay(now: now, timeZone: timeZone) == dayStart(7))
    }

    @Test func futureDayVoiceOverNamesExpectedTotals() {
        let totals = DayChartExpectedTotals(solarKwh: 9.4, useKwh: 28)
        #expect(DayEnergyPresentation.accessibilitySummary(expected: totals, weekday: "Tuesday")
            == "Tuesday: expected solar 9.4 kWh, usual use 28.0 kWh")
        let solarOnly = DayChartExpectedTotals(solarKwh: 9.4, useKwh: nil)
        #expect(DayEnergyPresentation.accessibilitySummary(expected: solarOnly, weekday: "Tuesday")
            == "Tuesday: expected solar 9.4 kWh")
    }
}

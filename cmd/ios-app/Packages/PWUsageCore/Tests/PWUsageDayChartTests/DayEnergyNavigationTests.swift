import Foundation
@testable import PWUsageDayChart
import Testing

@Suite("Day energy navigation")
struct DayEnergyNavigationTests {
    private let timeZone = TimeZone(identifier: "America/Chicago") ?? .gmt

    /// Monday 1:30 PM, so tomorrow is a Tuesday.
    private var now: Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar.date(from: DateComponents(year: 2027, month: 1, day: 18, hour: 13, minute: 30)) ?? .now
    }

    private func dayStart(_ offset: Int) -> Date {
        SiteTimeZone(timeZone).startOfDay(addingDays: offset, to: now)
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
}

import Foundation
import PWUsageBilling
import Testing

struct BillingCycleTests {
    @Test("Day 31 clamps in February and returns to the 31st in March", arguments: [2024, 2025])
    func shortMonth(year: Int) throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "America/Chicago"))
        let now = try #require(calendar.date(from: DateComponents(year: year, month: 3, day: 1)))
        let cycle = BillingCycle.current(billingDay: 31, now: now, timeZone: calendar.timeZone)
        #expect(cycle.start == calendar.date(from: DateComponents(year: year, month: 2, day: year == 2024 ? 29 : 28)))
        #expect(cycle.end == calendar.date(from: DateComponents(year: year, month: 3, day: 31)))
    }

    @Test
    func cyclesSpanFromFirstDayThroughNow() throws {
        let siteZone = try #require(TimeZone(identifier: "America/Chicago"))
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = siteZone
        let from = try #require(cal.date(from: DateComponents(year: 2026, month: 1, day: 20)))
        let through = try #require(cal.date(from: DateComponents(year: 2026, month: 4, day: 10)))

        let cycles = BillingCycle.cycles(billingDay: 15, from: from, through: through, timeZone: siteZone)
        #expect(cycles.count == 3)
        #expect(cycles[0].start == cal.date(from: DateComponents(year: 2026, month: 1, day: 15)))
        #expect(cycles[0].end == cal.date(from: DateComponents(year: 2026, month: 2, day: 15)))
        #expect(cycles[1].start == cal.date(from: DateComponents(year: 2026, month: 2, day: 15)))
        #expect(cycles[2].start == cal.date(from: DateComponents(year: 2026, month: 3, day: 15)))
        #expect(cycles[2].end == cal.date(from: DateComponents(year: 2026, month: 4, day: 15)))
    }
}

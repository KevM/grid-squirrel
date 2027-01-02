import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Day energy browser")
struct DayEnergyBrowserTests {
    private let scope = DayHistoryRequest.Scope(siteID: "home", generation: 1, timeZone: .gmt)
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test("The browser stops fetching neighbors when navigation overtakes a read")
    func staleSelection() async {
        let browser = DayEnergyBrowser(date: now.addingTimeInterval(-172800), now: now, timeZone: .gmt)
        let target = browser.request(scope: scope)
        var reads: [Date] = []
        await browser.load(target, current: { browser.request(scope: scope) == target }, fetch: { date in
            reads.append(date)
            browser.select(nil, now: now, timeZone: .gmt)
            return nil
        })
        #expect(reads == [target.day])
        #expect(!browser.history.isLoading(target))
        #expect(browser.request(scope: scope).isToday)
    }

    @Test("A newer visit can complete while a previous read is suspended")
    func competingLoads() async {
        let browser = DayEnergyBrowser(date: now.addingTimeInterval(-172800), now: now, timeZone: .gmt)
        let target = browser.request(scope: scope)
        var oldReads = 0
        var newReads = 0
        await browser.load(target, current: { true }, fetch: { _ in
            oldReads += 1
            await browser.load(target, current: { true }, fetch: { _ in
                newReads += 1
                return nil
            })
            return nil
        })
        #expect(oldReads == 1)
        #expect(newReads == 3)
        #expect(!browser.history.isLoading(target))
    }

    @Test("The first clock update after midnight switches tomorrow to live data")
    func midnight() {
        let tomorrow = now.addingTimeInterval(86400)
        let browser = DayEnergyBrowser(date: tomorrow, now: now, timeZone: .gmt)
        #expect(browser.request(scope: scope).isFuture)
        browser.tick(now: tomorrow, timeZone: .gmt)
        #expect(browser.selection == nil)
        #expect(browser.request(scope: scope).isToday)
    }

    @Test("Today uses the current clock even before the minute timer fires")
    func todayBetweenTicks() {
        let browser = DayEnergyBrowser(date: now.addingTimeInterval(-86400), now: now, timeZone: .gmt)
        let next = now.addingTimeInterval(86400)
        browser.select(nil, now: next, timeZone: .gmt)
        let target = browser.request(scope: scope)
        #expect(target.isToday)
        #expect(target == DayHistoryRequest(scope: scope, selection: nil, now: next))
    }

    @Test("A blocked swipe springs back without discarding chart inspection")
    func limit() {
        let last = DayEnergyNavigation.latestDay(now: now, timeZone: .gmt)
        let browser = DayEnergyBrowser(date: last, now: now, timeZone: .gmt)
        browser.selectedTime = last
        browser.visibleRange = last ... last.addingTimeInterval(600)
        browser.drag(-100, now: now, timeZone: .gmt)
        #expect(browser.swipeOffset == -20)
        let move = browser.destination(by: 1, now: now, timeZone: .gmt)
        #expect(move == .none)
        browser.finishSwipe(move, now: now, timeZone: .gmt)
        #expect(browser.selection == last)
        #expect(browser.swipeOffset == 0)
        #expect(browser.selectedTime == last)
        #expect(browser.visibleRange != nil)
    }

    @Test("Stepping across daylight saving time follows the site calendar and clears zoom")
    func localDay() throws {
        let zone = try #require(TimeZone(identifier: "America/Chicago"))
        let start = try Date("2026-03-08T06:00:00Z", strategy: .iso8601)
        let browser = DayEnergyBrowser(date: nil, now: start, timeZone: zone)
        browser.selectedTime = start
        browser.visibleRange = start ... start
        browser.finishSwipe(.later, now: start, timeZone: zone)
        #expect(browser.selection == start.addingTimeInterval(23 * 3600))
        #expect(browser.selectedTime == nil)
        #expect(browser.visibleRange == nil)
        #expect(browser.direction == .later)
        browser.finishSwipe(.earlier, now: start, timeZone: zone)
        #expect(browser.selection == nil)
        #expect(browser.direction == .earlier)
        browser.select(nil, now: start, timeZone: zone)
        #expect(browser.direction == .none)
    }

    @Test("The clock returns tomorrow to live readings and stops when its wait ends")
    func clock() async {
        let tomorrow = now.addingTimeInterval(86400)
        let browser = DayEnergyBrowser(date: tomorrow, now: now, timeZone: .gmt)
        var ticks = 0
        await browser.followClock(now: { tomorrow }, timeZone: { .gmt }, wait: {
            ticks += 1
            if ticks > 1 { throw CancellationError() }
        })
        #expect(browser.request(scope: scope).isToday)
        #expect(ticks == 2)
    }
}

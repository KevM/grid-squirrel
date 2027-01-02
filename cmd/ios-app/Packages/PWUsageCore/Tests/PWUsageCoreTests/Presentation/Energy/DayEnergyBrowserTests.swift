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
}

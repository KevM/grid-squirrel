import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// Answers with a fixed prefix or error; can hold calls until released.
private actor FakeFeedFetcher: CalendarFeedFetching {
    var answer: Result<Data, any Error> = .success(Data("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n".utf8))
    var holdFirst = false
    private(set) var requests: [(URL, Int)] = []
    private var held: [CheckedContinuation<Void, Never>] = []

    func set(_ answer: Result<Data, any Error>) { self.answer = answer }
    func setHoldFirst(_ hold: Bool) { holdFirst = hold }
    func release() {
        held.forEach { $0.resume() }
        held = []
    }

    var heldCount: Int { held.count }

    func prefix(of url: URL, maxBytes: Int) async throws -> Data {
        requests.append((url, maxBytes))
        if holdFirst, requests.count == 1 { await withCheckedContinuation { held.append($0) } }
        return try answer.get()
    }
}

@MainActor
@Suite("Calendar link check")
struct CalendarLinkCheckTests {
    @Test("Problem lines match the spec")
    func messagesMatchSpec() {
        #expect(CalendarLinkRules.message(for: .webPage) == "That's the calendar's web page, not its iCal link.")
        #expect(CalendarLinkRules.message(for: .notCalendar) == "This link didn't return a calendar.")
        #expect(CalendarLinkRules.message(for: .unreachable) == "Couldn't reach this link.")
        #expect(CalendarLinkRules.message(for: .invalid) == "That doesn't look like a link.")
        #expect(CalendarLinkRules.message(for: .notHTTPS) == "Use the https or webcal link.")
        #expect(CalendarLinkRules.message(for: .credentials) == "Use a link without a username or password.")
    }

    private func checker(_ fetcher: FakeFeedFetcher) -> CalendarLinkChecker {
        CalendarLinkChecker(fetcher: fetcher, debounce: {})
    }

    @Test("A link that returns a calendar is valid, read only as far as needed")
    func checkerValid() async {
        let fetcher = FakeFeedFetcher()
        let checker = checker(fetcher)
        checker.linkChanged("webcal://x.com/a.ics")
        await checker.waitForCheck()
        let url = URL(string: "https://x.com/a.ics")!
        #expect(checker.state == .valid(url))
        let requests = await fetcher.requests
        #expect(requests.map(\.0) == [url])
        #expect(requests.map(\.1) == [4096])
    }

    @Test("A page that isn't a calendar says so")
    func checkerNotCalendar() async {
        let fetcher = FakeFeedFetcher()
        await fetcher.set(.success(Data("<!DOCTYPE html><html>".utf8)))
        let checker = checker(fetcher)
        checker.linkChanged("https://x.com/a.ics")
        await checker.waitForCheck()
        #expect(checker.state == .problem(.notCalendar))
    }

    @Test("An unreachable link can be retried")
    func checkerUnreachable() async {
        let fetcher = FakeFeedFetcher()
        await fetcher.set(.failure(URLError(.timedOut)))
        let checker = checker(fetcher)
        checker.linkChanged("https://x.com/a.ics")
        await checker.waitForCheck()
        #expect(checker.state == .problem(.unreachable))
        await fetcher.set(.success(Data("BEGIN:VCALENDAR".utf8)))
        checker.retry()
        await checker.waitForCheck()
        #expect(checker.state == .valid(URL(string: "https://x.com/a.ics")!))
    }

    @Test("A link that breaks the rules is never fetched")
    func checkerRuleProblemSkipsFetch() async {
        let fetcher = FakeFeedFetcher()
        let checker = checker(fetcher)
        checker.linkChanged("http://x.com/a.ics")
        await checker.waitForCheck()
        #expect(checker.state == .problem(.notHTTPS))
        #expect(await fetcher.requests.isEmpty)
    }

    @Test("Only the latest link's result shows")
    func staleResultIgnored() async {
        let fetcher = FakeFeedFetcher()
        await fetcher.setHoldFirst(true)
        let checker = checker(fetcher)
        var history: [CalendarLinkChecker.State] = []
        checker.onStateChange = { history.append($0) }
        checker.linkChanged("https://a.com/a.ics")
        while await fetcher.heldCount == 0 { await Task.yield() }
        checker.linkChanged("https://b.com/b.ics")
        await checker.waitForCheck()
        await fetcher.release()
        for _ in 0 ..< 20 { await Task.yield() }
        let older = URL(string: "https://a.com/a.ics")!
        #expect(checker.state == .valid(URL(string: "https://b.com/b.ics")!))
        #expect(!history.contains(.valid(older)))
    }

    @Test("A valid public Google feed warns immediately and clearing it removes the warning")
    func publicGoogleFeed() async {
        let checker = checker(FakeFeedFetcher())
        checker.linkChanged(" https://calendar.google.com/calendar/ical/a%40example.com/public/basic.ics?x=1 ")
        #expect(checker.isPublicGoogleLink)
        await checker.waitForCheck()
        guard case .valid = checker.state else {
            Issue.record("A public calendar with locations can still be useful")
            return
        }
        #expect(checker.isPublicGoogleLink)
        checker.linkChanged("")
        #expect(!checker.isPublicGoogleLink)
        #expect(checker.state == .idle)
    }

    @Test("Replacing a public link removes the warning", arguments: [
        "https://calendar.google.com/calendar/ical/a/private-token/basic.ics",
        "https://example.org/calendar/ical/a/public/basic.ics",
        "https://calendar.google.com/calendar/u/0/r"
    ])
    func replacePublicLink(link: String) {
        let checker = checker(FakeFeedFetcher())
        checker.linkChanged("webcal://calendar.google.com/calendar/ical/a/public/basic.ics")
        #expect(checker.isPublicGoogleLink)
        checker.linkChanged(link)
        #expect(!checker.isPublicGoogleLink)
    }

    @Test("Clearing the field resets the check")
    func emptyResetsToIdle() async {
        let checker = checker(FakeFeedFetcher())
        checker.linkChanged("https://x.com/a.ics")
        await checker.waitForCheck()
        checker.linkChanged("  ")
        #expect(checker.state == .idle)
    }

    @Test("Changing a checked link drops the green check at once")
    func changeClearsValidImmediately() async {
        let checker = checker(FakeFeedFetcher())
        checker.linkChanged("https://x.com/a.ics")
        await checker.waitForCheck()
        #expect(checker.state == .valid(URL(string: "https://x.com/a.ics")!))
        checker.linkChanged("https://x.com/a.ics2")
        #expect(checker.state == .checking)
    }
}

import Foundation
@testable import PWUsageDayChart
import Testing

@Suite("Day history planning and cache")
struct DayHistoryTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func request(
        _ offset: Int, site: String = "home", generation: Int = 1, zone: TimeZone = .gmt
    ) -> DayHistoryRequest {
        DayHistoryRequest(
            scope: .init(siteID: site, generation: generation, timeZone: zone),
            selection: SiteTimeZone(zone).startOfDay(addingDays: offset, to: now), now: now)
    }

    private func readings(_ date: Date) -> EnergyFlowDay {
        EnergyFlowDay(
            day: SiteTimeZone(.gmt).localDayString(for: date), dayStart: date,
            solarWh: [100], loadWh: [], gridWh: [], batteryWh: [], batterySoc: [])
    }

    @Test("Forecast days never fetch, prewarm or borrow live readings", arguments: 1 ... 7)
    func forecast(offset: Int) {
        var history = DayHistory()
        let target = request(offset)
        let load = history.begin(target)
        #expect(load.dates.isEmpty)
        #expect(!history.isLoading(target))
        #expect(history.readings(for: target, live: readings(target.today)) == nil)
    }

    @Test("Today warms only yesterday and rejects yesterday's live data after midnight")
    func today() {
        var history = DayHistory()
        let target = request(0)
        let yesterday = request(-1).day
        let load = history.begin(target)
        #expect(load.dates == [yesterday])
        #expect(!history.isLoading(target))
        #expect(history.readings(for: target, live: readings(yesterday)) == nil)
        #expect(history.readings(for: target, live: readings(target.today)) == readings(target.today))
    }

    @Test("Yesterday cannot prewarm live today")
    func yesterday() {
        var history = DayHistory()
        let load = history.begin(request(-1))
        #expect(load.dates == [request(-1).day, request(-2).day])
    }

    @Test("The selected day loads first and stops showing progress before prewarming")
    func priority() {
        var history = DayHistory()
        let target = request(-3)
        let load = history.begin(target)
        #expect(load.dates == [target.day, request(-4).day, request(-2).day])
        #expect(history.isLoading(target))
        history.receive(readings(target.day), for: target.day, load: load)
        #expect(!history.isLoading(target))
        #expect(history.readings(for: target) == readings(target.day))
        history.finish(load)
        let next = history.begin(target)
        #expect(next.dates == [request(-4).day, request(-2).day])
        #expect(!history.isLoading(target))
    }

    @Test("A nil result is retried, and a response for another day is never cached")
    func missingAndMismatched() {
        var history = DayHistory()
        let target = request(-2)
        for result in [nil, readings(target.today)] {
            let load = history.begin(target)
            #expect(load.dates.first == target.day)
            history.receive(result, for: target.day, load: load)
            #expect(!history.isLoading(target))
            #expect(history.readings(for: target) == nil)
        }
    }

    @Test("Late data and cleanup from an older task cannot affect a second visit to the same day")
    func overlappingVisits() {
        var history = DayHistory()
        let target = request(-3)
        let first = history.begin(target)
        let second = history.begin(target)
        history.receive(readings(target.day), for: target.day, load: first)
        history.finish(first)
        #expect(history.isLoading(target))
        #expect(history.readings(for: target) == nil)
        history.finish(second)
        #expect(!history.isLoading(target))
        history.receive(readings(target.day), for: target.day, load: second)
        #expect(history.readings(for: target) == nil)
    }

    @Test("Changes of home, generation or time zone isolate cached readings")
    func scopeChanges() throws {
        let other = try #require(TimeZone(identifier: "Europe/London"))
        for next in [request(-1, site: "away"), request(-1, generation: 3), request(-1, zone: other)] {
            var history = DayHistory()
            let original = request(-1)
            let load = history.begin(original)
            history.receive(readings(original.day), for: original.day, load: load)
            #expect(history.readings(for: next) == nil)
            let changed = history.begin(next)
            #expect(changed.dates.first == next.day)
            #expect(history.readings(for: original) == nil)
        }
    }

    @Test("The cache keeps the active window when swiping beyond its capacity")
    func boundedHistory() {
        var history = DayHistory(capacity: 3)
        for offset in [-3, -4] {
            let load = history.begin(request(offset))
            for date in load.dates {
                history.receive(readings(date), for: date, load: load)
            }
            history.finish(load)
        }
        #expect(history.readings(for: request(-2)) == nil)
        let revisit = history.begin(request(-4))
        #expect(revisit.dates.isEmpty)
    }

    @Test("Neighbors use local midnights through both daylight-saving transitions", arguments: [3, 11])
    func daylightSaving(month: Int) throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "America/Chicago"))
        let start = try #require(calendar.date(from: DateComponents(year: 2026, month: month, day: month == 3 ? 8 : 1)))
        let target = DayHistoryRequest(
            scope: .init(siteID: "home", generation: 1, timeZone: calendar.timeZone),
            selection: start, now: start.addingTimeInterval(4 * 86400))
        let dates = target.historicalDays
        #expect(dates.count == 3)
        #expect(dates.allSatisfy { calendar.startOfDay(for: $0) == $0 })
        let next = try #require(dates.last)
        #expect(next.timeIntervalSince(start) == (month == 3 ? 23 : 25) * 3600)
    }
}

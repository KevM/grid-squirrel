import Foundation
import PWUsageDayChart
import Testing

struct DayEnergyScreenTests {
    private let scope = DayHistoryRequest.Scope(siteID: "home", generation: 1, timeZone: .gmt)
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func readings(_ date: Date) -> EnergyFlowDay {
        EnergyFlowDay(
            day: SiteTimeZone(.gmt).localDayString(for: date), dayStart: date,
            solarWh: [100], loadWh: [], gridWh: [], batteryWh: [], batterySoc: []
        )
    }

    @Test("A past date shows progress, then its own readings and tariff without using live input")
    func historical() {
        let request = DayHistoryRequest(scope: scope, selection: now.addingTimeInterval(-86400), now: now)
        let band = DayChartRateBand(start: request.day, end: request.day.addingTimeInterval(3600), period: .offPeak)
        var history = DayHistory()
        func screen() -> DayEnergyScreen {
            DayEnergyScreen(
                request: request, history: history, live: nil, intervals: [], pattern: nil, dailyUse: nil,
                todayBands: [], historicalBands: { _ in [band] }, now: now
            )
        }
        let load = history.begin(request)
        guard case .loading = screen() else {
            Issue.record("Expected progress while reading the selected day")
            return
        }
        history.receive(readings(request.day), for: request.day, load: load)
        let loaded = screen()
        guard case .chart(let model, let bands) = loaded else {
            Issue.record("Expected historical readings")
            return
        }
        #expect(bands == [band])
        #expect(loaded.measuredTotals == model.totals)
    }

    @Test("Today and tomorrow cannot reuse yesterday’s live readings", arguments: [0, 1])
    func wrongDay(offset: Int) {
        let request = DayHistoryRequest(
            scope: scope, selection: now.addingTimeInterval(Double(offset * 86400)), now: now)
        let screen = DayEnergyScreen(
            request: request, history: DayHistory(), live: readings(request.today.addingTimeInterval(-86400)),
            intervals: [], pattern: nil, dailyUse: nil, todayBands: [], historicalBands: { _ in [] }, now: now
        )
        guard case .empty = screen else {
            Issue.record("Expected an empty day")
            return
        }
        #expect(screen.measuredTotals == nil)
    }

    @Test func futureWithoutForecastNeverReadsLiveOrTariffData() {
        let request = DayHistoryRequest(scope: scope, selection: now + 86400, now: now)
        func unexpected<T>(_ value: T) -> T {
            Issue.record("A forecast must not read current or historical data")
            return value
        }
        let screen = DayEnergyScreen(
            request: request, history: DayHistory(), live: unexpected(nil), intervals: [],
            pattern: nil, dailyUse: 12, todayBands: unexpected([]), historicalBands: { _ in unexpected([]) }, now: now
        )
        guard case .empty = screen else {
            Issue.record("Usual use alone cannot supply a solar forecast")
            return
        }
    }

    @Test("Only forward dragging at the forecast limit meets resistance")
    func navigation() {
        #expect(DayEnergyScreen.swipeOffset(-100, canStepForward: false) == -20)
        #expect(DayEnergyScreen.swipeOffset(-100, canStepForward: true) == -100)
        #expect(DayEnergyScreen.swipeOffset(100, canStepForward: false) == 100)
    }
}

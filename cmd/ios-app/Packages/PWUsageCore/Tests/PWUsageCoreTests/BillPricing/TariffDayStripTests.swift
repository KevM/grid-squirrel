import PWUsageCore
import Testing

struct TariffDayStripTests {
    private func window(
        _ name: TariffPeriodName, from start: Int, to end: Int
    ) -> TimePeriodWindowInput {
        TimePeriodWindowInput(
            touName: name, fromHour: start / 2, fromMinute: start % 2 * 30,
            toHour: end / 2, toMinute: end % 2 * 30, buyRate: 0.30, sellRate: 0.02
        )
    }

    @Test(arguments: [0, 48])
    func midnightToMidnightFillsTheDay(_ end: Int) {
        let strip = TariffDayStrip(windows: [window(.offPeak, from: 0, to: end)])
        #expect(strip.slots.count == 48)
        #expect(strip.slots.allSatisfy { $0 == .offPeak })
    }

    @Test func wrapsThroughMidnightAndExcludesTheEnd() {
        let strip = TariffDayStrip(windows: [window(.superOffPeak, from: 43, to: 9)])
        for (slot, name) in strip.slots.enumerated() {
            #expect(name == (slot >= 43 || slot < 9 ? .superOffPeak : nil))
        }
    }

    @Test func overlappingWindowsKeepFirstAndLeaveGapsEmpty() {
        let strip = TariffDayStrip(windows: [
            window(.onPeak, from: 5, to: 8),
            window(.offPeak, from: 7, to: 10)
        ])
        #expect(strip.slots[4] == nil)
        #expect(strip.slots[7] == .onPeak)
        #expect(strip.slots[8] == .offPeak)
        #expect(strip.slots[10] == nil)
    }

    @Test func legendIncludesWeekendOnlyRatesOnce() {
        let first = window(.onPeak, from: 0, to: 8)
        let second = window(.offPeak, from: 8, to: 48)
        let weekend = window(.superOffPeak, from: 12, to: 48)
        let season = TariffSeasonInput(
            name: "Year", fromMonth: 1, toMonth: 12,
            weekdayPeriods: [first, second],
            weekendPeriods: [window(.offPeak, from: 0, to: 12), weekend]
        )
        #expect(season.legendRates == [first, second, weekend])
    }
}

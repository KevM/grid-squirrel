import Foundation
import PWUsageDayChart
import Testing

struct DayRateOverlayTests {
    @Test func labelThresholdUsesTheVisiblePartOfTheRate() throws {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let band = DayChartRateBand(start: start, end: start + 7200, period: .onPeak)
        let short = DayRateOverlay([band], visible: (start + 5401) ... (start + 8000))
        let clipped = try #require(short.bands.first)
        #expect(clipped.start == start + 5401)
        #expect(!short.showsLabel(for: clipped))
        let exact = DayRateOverlay([band], visible: (start + 5400) ... (start + 8000))
        let halfHour = try #require(exact.bands.first)
        #expect(exact.showsLabel(for: halfHour))
        #expect(DayRateOverlay([band], visible: band.end ... (band.end + 1)).bands.isEmpty)
        #expect(!DayRateOverlay([band], visible: start ... (start + 86400)).showsLabel(for: band))
    }
}

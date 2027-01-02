import Foundation
@testable import PWUsageCore
@testable import PWUsageSavings
import Testing

struct PaybackSolarHealthTests {
    @Test("A confident Panel Health measurement sets the solar decline")
    func solarDeclineUsesConfidentMeasurement() {
        let change = SolarHealthReport.ChangeOverTime(
            years: [], months: [], agingPercentPerYear: -0.6, expectedAgingPercentPerYear: nil,
            agingConfidence: .confident, hasEnoughHistoryForTrend: true
        )
        let decline = PaybackCalculator.solarDecline(change)
        #expect(abs(decline.rate - 0.006) < 1e-9)
        #expect(decline.measured)
    }

    @Test("Without confidence the solar decline falls back to the typical rate")
    func solarDeclineFallsBackWithoutConfidence() {
        let change = SolarHealthReport.ChangeOverTime(
            years: [], months: [], agingPercentPerYear: -0.6, expectedAgingPercentPerYear: nil,
            agingConfidence: nil, hasEnoughHistoryForTrend: true
        )
        let decline = PaybackCalculator.solarDecline(change)
        #expect(decline.rate == PaybackCalculator.defaultSolarDecline)
        #expect(!decline.measured)
    }

    @Test("Improving solar output clamps the decline to zero")
    func improvingOutputClampsToZero() {
        let change = SolarHealthReport.ChangeOverTime(
            years: [], months: [], agingPercentPerYear: 0.8, expectedAgingPercentPerYear: nil,
            agingConfidence: .initial, hasEnoughHistoryForTrend: true
        )
        let decline = PaybackCalculator.solarDecline(change)
        #expect(decline.rate == 0)
        #expect(decline.measured)
    }
}

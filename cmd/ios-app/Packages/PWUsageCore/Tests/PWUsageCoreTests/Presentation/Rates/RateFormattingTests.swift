import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Rate formatting and parsing")
struct RateFormattingTests {
    @Test("Formats two to five decimals without truncating precision")
    func formatsTwoToFiveDecimalsWithoutTruncatingPrecision() {
        let locale = Locale(identifier: "en_US")
        #expect(RateFormatting.formatRate(0.1, currency: "USD", locale: locale) == "$0.10")
        #expect(RateFormatting.formatRate(0.30335, currency: "USD", locale: locale) == "$0.30335")
        #expect(RateFormatting.formatRate(0.0005, currency: "USD", locale: locale) == "$0.0005")
    }

    @Test func usesTheRequestedDecimalSeparator() {
        let rate = RateFormatting.formatRate(0.30335, currency: "EUR", locale: Locale(identifier: "de_DE"))
        #expect(rate.hasPrefix("0,30335"))
        #expect(rate.hasSuffix("€"))
    }

    @Test func planAndSyncRowsSharePrecision() {
        let window = TimePeriodWindowInput(
            touName: .offPeak, fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0,
            buyRate: 0.30335, sellRate: 0)
        let locale = Locale(identifier: "en_US")
        let prices = RateFormatting.buySell(window, currency: "USD", locale: locale)
        #expect(prices == "Buy $0.30335 · Sell $0.00")
        #expect(RateFormatting.windowText(window, currency: "USD", locale: locale).hasSuffix(" · " + prices))
    }
}

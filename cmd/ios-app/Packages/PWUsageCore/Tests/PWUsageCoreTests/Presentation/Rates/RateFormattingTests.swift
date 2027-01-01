import Foundation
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
}

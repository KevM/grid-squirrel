import Foundation
import PWUsageCore

enum RateInputError: Error, Equatable, Sendable {
    case empty
    case negativeOrInvalid
    case tooManyDecimalPlaces
    case exceedsMaximum
}

enum RateFormatting {
    static func formatRate(_ value: Double, currency: String, locale: Locale = .current) -> String {
        guard value.isFinite else { return "—" }
        return value.formatted(
            .currency(code: currency).locale(locale)
                .precision(.fractionLength(2 ... 5))
        )
    }

    static func buySell(_ window: TimePeriodWindowInput, currency: String, locale: Locale = .current) -> String {
        let buy = formatRate(window.buyRate, currency: currency, locale: locale)
        let sell = formatRate(window.sellRate, currency: currency, locale: locale)
        return "Buy \(buy) · Sell \(sell)"
    }

    static func windowText(_ window: TimePeriodWindowInput, currency: String, locale: Locale = .current) -> String {
        let time = RatePlanTimelineFormatting.windowTimeLabel(window)
        let prices = buySell(window, currency: currency, locale: locale)
        return "\(window.touName.displayName) \(time) · \(prices)"
    }

    static func parseRate(_ rawText: String) -> Result<Double, RateInputError> {
        // Keep the app error type because the pricing field displays its localized description.
        RateInput.parse(rawText).mapError { error in
            switch error {
            case .empty: .empty
            case .negativeOrInvalid: .negativeOrInvalid
            case .tooManyDecimalPlaces: .tooManyDecimalPlaces
            case .exceedsMaximum: .exceedsMaximum
            }
        }
    }
}

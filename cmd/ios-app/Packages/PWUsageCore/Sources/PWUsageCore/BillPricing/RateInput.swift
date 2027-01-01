import Foundation

public enum RateInput {
    public enum ParseError: Error, Equatable, Sendable {
        case empty
        case negativeOrInvalid
        case tooManyDecimalPlaces
        case exceedsMaximum
    }

    public static func parse(_ rawText: String) -> Result<Double, ParseError> {
        let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .failure(.empty) }
        guard !trimmed.hasPrefix("-"), let value = Double(trimmed), value.isFinite, value >= 0 else {
            return .failure(.negativeOrInvalid)
        }
        let decimals = trimmed.firstIndex(of: ".").map {
            trimmed.distance(from: trimmed.index(after: $0), to: trimmed.endIndex)
        } ?? 0
        guard let rate = RateScheduleRules.rate(value, decimals: decimals) else {
            return .failure(decimals > 5 ? .tooManyDecimalPlaces : .exceedsMaximum)
        }
        return .success(rate)
    }
}

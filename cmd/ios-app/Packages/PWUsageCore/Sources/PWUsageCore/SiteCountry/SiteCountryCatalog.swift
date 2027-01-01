import Foundation

public struct SiteCountryOption: Equatable, Identifiable, Sendable {
    public let code: String
    public let name: String
    public var id: String { code }

    public init(code: String, locale: Locale = .current) {
        self.code = code
        name = locale.localizedString(forRegionCode: code) ?? code
    }
}

/// Localize and order the country list once per picker, then filter it as the owner types.
public struct SiteCountryCatalog: Sendable {
    private static let likelyCodes = ["US", "AU", "CA", "DE"]
    private let locale: Locale
    private let options: [SiteCountryOption]

    public init(locale: Locale = .current) {
        self.locale = locale
        let others = Locale.Region.isoRegions
            .map(\.identifier)
            .filter { $0.count == 2 && $0.allSatisfy(\.isUppercase) && !Self.likelyCodes.contains($0) }
            .map { SiteCountryOption(code: $0, locale: locale) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        options = Self.likelyCodes.map { SiteCountryOption(code: $0, locale: locale) } + others
    }

    public func matching(_ query: String) -> [SiteCountryOption] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !term.isEmpty else { return options }
        return options.filter {
            $0.name.localizedStandardContains(term) || $0.code.caseInsensitiveCompare(term) == .orderedSame
        }
    }

    public func suggestions(for inference: SiteCountryInference) -> [SiteCountryOption] {
        let codes: [String] = switch inference {
        case .nearBorder(let candidates): candidates
        case .resolved(let code): [code]
        case .unresolved, .noLocation: []
        }
        return codes.map { SiteCountryOption(code: $0, locale: locale) }
    }
}

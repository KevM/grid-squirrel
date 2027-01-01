import Foundation

/// A setup recommendation and a manual correction have different entry points.
/// A user outside the US can still correct the country on the Utility row.
public enum RateEstimatesPrompt: Equatable, Sendable {
    case confirmCountry
    case pickUtility
    case pickPlan

    public static func suggested(for estimates: SiteRateEstimatesDTO?) -> Self? {
        if estimates?.needsCountryConfirmation == true { return .confirmCountry }
        return switch estimates?.status {
        case .needsUtility: .pickUtility
        case .needsPlan: .pickPlan
        case .pending, .ready, .skipped, .failed, nil: nil
        }
    }

    public static func utilityRow(for estimates: SiteRateEstimatesDTO?) -> Self {
        if estimates?.needsCountryConfirmation == true || estimates?.eligibility == .outsideUS {
            return .confirmCountry
        }
        return .pickUtility
    }

    /// Discovery can still be pending after a US home is confirmed. Only ask for
    /// the utility if the server did not already supply one.
    public static func afterCountrySave(_ timeline: SiteTariffsTimelineResponse) -> Self? {
        guard timeline.rateCountry?.eligibility == .unitedStates,
              (timeline.estimates?.utilityName ?? "").isEmpty else { return nil }
        return .pickUtility
    }
}

/// Normalize a query once so that an empty result always names the actual search.
public struct UtilitySearchQuery: Equatable, Sendable {
    public let term: String

    public init?(_ input: String) {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 2 else { return nil }
        term = trimmed
    }

    /// Utility names are also row identities. Preserve the first occurrence and server order.
    public static func uniqueNames(_ results: [String]) -> [String] {
        var seen: Set<String> = []
        return results.filter { seen.insert($0).inserted }
    }
}

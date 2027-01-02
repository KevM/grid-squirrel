import Foundation
import Observation
import PWUsageCore

struct HomeLocationPoint: Equatable {
    let latitude: Double
    let longitude: Double
}

/// An address or ZIP code suggestion while the user types.
struct HomeLocationSuggestion: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let subtitle: String
}

enum HomeLocationSearchError: Error { case notFound }

/// Suggestions as the user types, and a chosen one's coordinates. Queries go to Apple; no
/// location permission is needed.
@MainActor
protocol HomeLocationCompleting: AnyObject {
    var onResults: (([HomeLocationSuggestion]) -> Void)? { get set }
    func search(_ query: String)
    func coordinate(for suggestion: HomeLocationSuggestion) async throws -> HomeLocationPoint
}

/// The home location sheet's search: suggestions for the query, and the rounded location a
/// suggestion or a map pin stands for.
@MainActor
@Observable
final class HomeLocationSearchModel {
    var query = "" {
        didSet {
            let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
            guard trimmed != oldValue.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
            if trimmed.isEmpty {
                suggestions = []
            } else {
                completer.search(trimmed)
            }
        }
    }

    private(set) var suggestions: [HomeLocationSuggestion] = []
    @ObservationIgnored private let completer: any HomeLocationCompleting

    init(completer: any HomeLocationCompleting) {
        self.completer = completer
        self.completer.onResults = { [weak self] results in
            guard let self, !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            suggestions = results
        }
    }

    /// A chosen suggestion's location, rounded to hundredths (about 1 km) like every home location.
    func location(for suggestion: HomeLocationSuggestion) async throws -> SolarHomeLocation {
        let coordinate = try await completer.coordinate(for: suggestion)
        return Self.location(coordinate, source: .searched)
    }

    /// The map's center pin: still the searched place if the user did not move it away.
    static func pinned(_ center: HomeLocationPoint, searched: HomeLocationPoint?) -> SolarHomeLocation {
        let pin = location(center, source: .map)
        guard let searched else { return pin }
        let original = location(searched, source: .searched)
        return pin.sharesCoordinates(with: original) ? original : pin
    }

    static func location(_ coordinate: HomeLocationPoint, source: SolarLocationSource) -> SolarHomeLocation {
        SolarHomeLocation(latitude: coordinate.latitude, longitude: coordinate.longitude, source: source).rounded
    }
}

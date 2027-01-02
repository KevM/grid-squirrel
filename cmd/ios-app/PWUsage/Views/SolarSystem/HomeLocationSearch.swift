import CoreLocation
import Foundation
import MapKit
import PWUsageCore

extension HomeLocationPoint {
    init(_ coordinate: CLLocationCoordinate2D) {
        self.init(latitude: coordinate.latitude, longitude: coordinate.longitude)
    }
}

/// `MKLocalSearchCompleter` for addresses and postal codes, and `MKLocalSearch` to resolve one.
@MainActor
final class MapKitHomeLocationCompleter: NSObject, HomeLocationCompleting, MKLocalSearchCompleterDelegate {
    var onResults: (([HomeLocationSuggestion]) -> Void)?
    private let completer = MKLocalSearchCompleter()
    private var completions: [String: MKLocalSearchCompletion] = [:]

    override init() {
        super.init()
        completer.resultTypes = .address
        completer.delegate = self
    }

    func search(_ query: String) {
        completer.queryFragment = query
    }

    func coordinate(for suggestion: HomeLocationSuggestion) async throws -> HomeLocationPoint {
        guard let completion = completions[suggestion.id] else { throw HomeLocationSearchError.notFound }
        let response = try await MKLocalSearch(request: MKLocalSearch.Request(completion: completion)).start()
        guard let item = response.mapItems.first else { throw HomeLocationSearchError.notFound }
        return HomeLocationPoint(item.placemark.coordinate)
    }

    /// MapKit calls back on the main thread; the results are read from the owned completer.
    nonisolated func completerDidUpdateResults(_: MKLocalSearchCompleter) {
        MainActor.assumeIsolated { publish() }
    }

    private func publish() {
        var completions: [String: MKLocalSearchCompletion] = [:]
        let suggestions = completer.results.map { completion in
            let suggestion = HomeLocationSuggestion(
                id: "\(completion.title)|\(completion.subtitle)", title: completion.title,
                subtitle: completion.subtitle)
            completions[suggestion.id] = completions[suggestion.id] ?? completion
            return suggestion
        }
        self.completions = completions
        onResults?(suggestions)
    }

    nonisolated func completer(_: MKLocalSearchCompleter, didFailWithError _: any Error) {
        MainActor.assumeIsolated { onResults?([]) }
    }
}

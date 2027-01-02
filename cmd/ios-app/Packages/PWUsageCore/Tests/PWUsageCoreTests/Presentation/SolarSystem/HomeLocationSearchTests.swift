import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
private final class StubCompleter: HomeLocationCompleting {
    var onResults: (([HomeLocationSuggestion]) -> Void)?
    private(set) var queries: [String] = []
    var coordinates: [String: HomeLocationPoint] = [:]

    func search(_ query: String) { queries.append(query) }

    func coordinate(for suggestion: HomeLocationSuggestion) async throws -> HomeLocationPoint {
        guard let coordinate = coordinates[suggestion.id] else { throw HomeLocationSearchError.notFound }
        return coordinate
    }
}

@MainActor
@Suite("Home location search")
struct HomeLocationSearchTests {
    @Test func typingAsksForSuggestionsAndAnEmptyQueryClearsThem() {
        let completer = StubCompleter()
        let model = HomeLocationSearchModel(completer: completer)
        model.query = "53202"
        #expect(completer.queries == ["53202"])
        completer.onResults?([HomeLocationSuggestion(id: "a", title: "Milwaukee, WI 53202", subtitle: "United States")])
        #expect(model.suggestions.map(\.title) == ["Milwaukee, WI 53202"])
        model.query = "  "
        #expect(model.suggestions.isEmpty)
        #expect(completer.queries == ["53202"])
    }

    @Test func aChosenSuggestionBecomesARoundedSearchedLocation() async throws {
        let completer = StubCompleter()
        completer.coordinates["a"] = HomeLocationPoint(latitude: 43.04123, longitude: -87.90987)
        let model = HomeLocationSearchModel(completer: completer)
        let location = try await model.location(
            for: HomeLocationSuggestion(id: "a", title: "Milwaukee", subtitle: ""))
        #expect(location == SolarHomeLocation(latitude: 43.04, longitude: -87.91, source: .searched))
    }

    @Test func aPinnedPointIsAMapLocationUnlessItIsTheSearchedOne() {
        let searched = HomeLocationPoint(latitude: 43.04123, longitude: -87.90987)
        #expect(HomeLocationSearchModel.pinned(searched, searched: searched).source == .searched)
        let moved = HomeLocationPoint(latitude: 43.06, longitude: -87.95)
        let pinned = HomeLocationSearchModel.pinned(moved, searched: searched)
        #expect(pinned == SolarHomeLocation(latitude: 43.06, longitude: -87.95, source: .map))
        #expect(HomeLocationSearchModel.pinned(moved, searched: nil).source == .map)
    }

    @Test func olderAndNewerSourcesDecode() throws {
        let decoder = JSONDecoder()
        for source in ["estimated", "device", "searched", "map"] {
            let json = Data(#"{"latitude":43.04,"longitude":-87.91,"source":"\#(source)"}"#.utf8)
            #expect(try decoder.decode(SolarHomeLocation.self, from: json).source.rawValue == source)
        }
        let legacy = Data(#"{"latitude":43.04,"longitude":-87.91}"#.utf8)
        #expect(try decoder.decode(SolarHomeLocation.self, from: legacy).source == .device)
        #expect(SolarLocationSource.searched.isExact)
        #expect(SolarLocationSource.map.isExact)
        #expect(!SolarLocationSource.estimated.isExact)
    }
}

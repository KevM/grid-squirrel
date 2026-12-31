import Foundation
import MapKit
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
struct TripMapPlaceTests {
    private func stop(id: String? = nil, name: String? = nil) throws -> EvTransientMapStop {
        var fields: [String: Any] = [
            "eventUidHash": "event", "vehicleJobId": "car", "date": "2026-12-31",
            "title": "Private calendar title", "latitude": 35.5, "longitude": -98.25
        ]
        fields["applePlaceId"] = id
        fields["applePlaceName"] = name
        return try JSONDecoder().decode(EvTransientMapStop.self, from: JSONSerialization.data(withJSONObject: fields))
    }

    @Test func optionalPlaceIdentityDoesNotChangeTheTripKey() throws {
        let original = try stop()
        let identified = try stop(id: "place-123")
        #expect(identified.applePlaceId == "place-123")
        #expect(original.applePlaceId == nil)
        #expect(original.id == identified.id)
    }

    @Test(arguments: ["Market", "123 Main St"])
    func coordinateFallbackUsesProviderLabel(_ name: String) async throws {
        let destination = try stop(name: name)
        let item = await TripMapPlace.stop(destination).item()
        #expect(item.name == name)
    }

    @Test(arguments: [nil, "  ", "Unknown Location"] as [String?])
    func coordinateFallbackOmitsCalendarTitle(_ name: String?) async throws {
        let destination = try stop(name: name)
        let item = await TripMapPlace.stop(destination).item()
        #expect(item.placemark.coordinate.latitude == destination.latitude)
        #expect(item.placemark.coordinate.longitude == destination.longitude)
        #expect(item.name == "Trip destination")
        #expect(item.name != destination.title)
    }
}

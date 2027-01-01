import MapKit
import Observation
import PWUsageCore

/// One drive between two places on the trips map.
struct EvRouteLeg: Hashable {
    let fromLatitude: Double
    let fromLongitude: Double
    let toLatitude: Double
    let toLongitude: Double

    init(from: EvLatLng, to: EvLatLng) {
        fromLatitude = from.latitude
        fromLongitude = from.longitude
        toLatitude = to.latitude
        toLongitude = to.longitude
    }

    /// The drives of these trips in order, starting from home. A trip on its own is the way there only, because
    /// the way back would run over it. Combined trips go from stop to stop and then home, which is a loop.
    /// A stop without a place on the map is passed over, and the same drive is listed once.
    static func legs(groups: [[EvTransientMapStop]], home: EvLatLng?) -> [EvRouteLeg] {
        guard let home else { return [] }
        var legs: [EvRouteLeg] = []
        for stops in groups {
            var places = [home] + stops.map { EvLatLng(latitude: $0.latitude, longitude: $0.longitude) }
            if stops.count > 1 { places.append(home) }
            for (from, to) in zip(places, places.dropFirst()) where !SmartShiftTripFraming.sharePlace(from, to) {
                let leg = EvRouteLeg(from: from, to: to)
                if !legs.contains(leg) { legs.append(leg) }
            }
        }
        return legs
    }
}

/// Apple Maps routes for the selected day or outing. Requests run serially and results stay in memory only.
@MainActor @Observable
final class EvTripRoutes {
    typealias Route = (line: MKPolyline, seconds: TimeInterval)
    typealias Fetch = @MainActor (EvRouteLeg) async throws -> Route?

    private(set) var travelTimes: [EvRouteLeg: TimeInterval] = [:]

    private(set) var lines: [EvRouteLeg: MKPolyline] = [:]
    /// The one request on the wire, whichever pick asked for it.
    @ObservationIgnored private var running: (leg: EvRouteLeg, task: Task<Void, Never>)?
    @ObservationIgnored private let fetch: Fetch

    init(fetch: @escaping Fetch = EvTripRoutes.drivingRoute) {
        self.fetch = fetch
    }

    /// Asks for the drives not known yet, one at a time across every pick. When the person has moved on (the
    /// caller is cancelled) no further ones are asked for, but the one on the wire is kept for when they come back,
    /// and the next pick waits for it. One that failed is asked for again the next time it is picked.
    func load(_ legs: [EvRouteLeg]) async {
        for leg in legs {
            var isAnswered = lines[leg] != nil
            while !isAnswered, let running {
                await running.task.value
                guard !Task.isCancelled else { return }
                isAnswered = running.leg == leg || lines[leg] != nil
            }
            guard !Task.isCancelled else { return }
            guard !isAnswered else { continue }
            let task = Task {
                if let route = try? await fetch(leg) {
                    lines[leg] = route.line
                    travelTimes[leg] = route.seconds
                }
                running = nil
            }
            running = (leg, task)
            await task.value
        }
    }

    /// The lines to draw for these drives: those that have arrived.
    func drawn(_ legs: [EvRouteLeg]) -> [(leg: EvRouteLeg, line: MKPolyline)] {
        legs.compactMap { leg in lines[leg].map { (leg, $0) } }
    }

    private static func drivingRoute(_ leg: EvRouteLeg) async throws -> Route? {
        func item(_ latitude: Double, _ longitude: Double) -> MKMapItem {
            MKMapItem(placemark: MKPlacemark(coordinate: SmartShiftTripPins.coordinate(latitude, longitude)))
        }
        let request = MKDirections.Request()
        request.source = item(leg.fromLatitude, leg.fromLongitude)
        request.destination = item(leg.toLatitude, leg.toLongitude)
        request.transportType = .automobile
        guard let route = try await MKDirections(request: request).calculate().routes.first else { return nil }
        return (route.polyline, route.expectedTravelTime)
    }
}

extension MKPolyline {
    var routeCorners: [EvLatLng] {
        let bounds = boundingMapRect
        guard !bounds.isNull else { return [] }
        return [MKMapPoint(x: bounds.minX, y: bounds.minY), MKMapPoint(x: bounds.maxX, y: bounds.maxY)].map {
            EvLatLng(latitude: $0.coordinate.latitude, longitude: $0.coordinate.longitude)
        }
    }
}

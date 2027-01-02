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

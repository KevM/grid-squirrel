import PWUsageCore

/// What each stop is drawn as. With nothing in focus every trip is a pin. Otherwise only the trips in focus
/// are, and the rest are small dots, which keep their place on the map without competing.
struct TripPinLayers: Equatable {
    var pins: [EvTransientMapStop] = []
    var dots: [EvTransientMapStop] = []
    var picked: EvTransientMapStop?
    var showsHome = false

    /// `focus` holds the keys of the trips in focus, or nil for all of them, which is also what a focus with no
    /// stop on the map gets. `pick` is the one picked trip.
    ///
    /// MapKit draws its own pins above custom annotations, so a pin at the picked trip's place (another trip,
    /// or home) is left out and the picked trip is drawn there as an annotation, which MapKit doesn't thin out
    /// where pins collide. A trip at home is not drawn over the Home pin, which would otherwise carry its
    /// name, and a dot is left out where a pin already stands.
    init(stops: [EvTransientMapStop], home: EvLatLng?, focus: Set<String>?, pick: String?) {
        func isTaken(_ stop: EvTransientMapStop, by others: [EvTransientMapStop]) -> Bool {
            others.contains { SmartShiftTripFraming.sharePlace(Self.place($0), Self.place(stop)) }
        }
        let focus = focus.flatMap { $0.isDisjoint(with: stops.map(\.id)) ? nil : $0 }
        picked = stops.first { $0.id == pick }
        let pickedOnly = picked.map { [$0] } ?? []
        showsHome = home.map { home in
            !pickedOnly.contains { SmartShiftTripFraming.sharePlace(Self.place($0), home) }
        } ?? false
        let away = stops.filter { stop in
            stop.id != pick && !(home.map { SmartShiftTripFraming.sharePlace(Self.place(stop), $0) } ?? false)
                && !isTaken(stop, by: pickedOnly)
        }
        pins = away.filter { focus?.contains($0.id) ?? true }
        if let focus {
            dots = away.filter { !focus.contains($0.id) && !isTaken($0, by: pins) }
        }
    }

    private static func place(_ stop: EvTransientMapStop) -> EvLatLng {
        EvLatLng(latitude: stop.latitude, longitude: stop.longitude)
    }
}

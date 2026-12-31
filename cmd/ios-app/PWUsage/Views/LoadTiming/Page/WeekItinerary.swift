import MapKit
import PWUsageCore

/// The number belongs to an occurrence of a drive. Several drives can use one cached polyline.
struct WeekDrive: Identifiable {
    let id: Int
    let from: String
    let to: String
    let tripKey: String
    let leg: EvRouteLeg?
    let highlighted: Bool

    var title: String { "\(from) → \(to)" }
}

struct WeekItinerary {
    let drives: [WeekDrive]
    let trips: [EvTripForecast]
    let focusedKeys: Set<String>
    let incomplete: Bool

    init(week: SmartShiftWeek, day: String?, selected: String?) {
        let choice = week.trips.first { $0.stableKey == selected }
        let date = day ?? choice?.date
        let visible = week.trips.filter { $0.date == date }
        let planned = visible.filter { $0.skipReason == nil }
        let focus = choice.map { TimelineTripChain(trip: $0, ordered: planned).trips } ?? planned
        let keys = Set(focus.map(\.stableKey))
        focusedKeys = keys
        trips = planned
        incomplete = planned.count != visible.count || planned.first?.chainedFromPrevious == true
        var result: [WeekDrive] = []

        func add(_ start: EvTripForecast?, _ end: EvTripForecast?) {
            guard let trip = end ?? start else { return }
            let key = trip.stableKey
            let from = Self.location(start, week: week)
            let to = Self.location(end, week: week)
            if let from, from == to { return }
            let leg = from.flatMap { origin in to.map { EvRouteLeg(from: origin, to: $0) } }
            result.append(WeekDrive(id: result.count + 1, from: start?.displayTitle ?? "Home",
                                    to: end?.displayTitle ?? "Home", tripKey: key, leg: leg,
                                    highlighted: keys.contains(key)))
        }
        for (index, trip) in planned.enumerated() {
            if !trip.chainedFromPrevious {
                add(nil, trip)
            } else if index > 0 {
                add(planned[index - 1], trip)
            }
            if index + 1 == planned.count || !planned[index + 1].chainedFromPrevious {
                add(trip, nil)
            }
        }
        drives = day == nil ? result.filter(\.highlighted) : result
    }

    private static func location(_ trip: EvTripForecast?, week: SmartShiftWeek) -> EvLatLng? {
        guard let trip else { return week.home }
        guard let stop = week.stops.first(where: { $0.id == trip.stableKey }) else { return nil }
        return EvLatLng(latitude: stop.latitude, longitude: stop.longitude)
    }

    var requests: [EvRouteLeg] {
        var seen = Set<EvRouteLeg>()
        return (drives.filter(\.highlighted) + drives.filter { !$0.highlighted })
            .compactMap(\.leg).filter { seen.insert($0).inserted }
    }

    func summary(points: [EvTimeline.Point]) -> String {
        var parts = [drives.count == 1 ? "1 drive" : "\(drives.count) drives"]
        guard !incomplete, !trips.isEmpty else { return parts[0] }
        let miles = trips.compactMap(\.distanceMiles)
        if miles.count == trips.count {
            let distance = miles.reduce(0, +).formatted(.number.precision(.fractionLength(0 ... 1)))
            parts.append("\(distance) mi")
        }
        let drops = trips.compactMap { trip -> Double? in
            guard let point = points.first(where: { $0.tripId == trip.id }),
                  let start = point.beforePct, let end = point.afterPct, start >= end else { return nil }
            return start - end
        }
        if drops.count == trips.count {
            parts.append("~\(Int(drops.reduce(0, +).rounded()))% battery")
        }
        return parts.joined(separator: " · ")
    }
}

/// Measure along the road instead of picking the middle vertex. The return marker lands on the
/// opposite part of the road even when Maps uses the same streets in reverse.
struct DriveMarker {
    let coordinate: CLLocationCoordinate2D
    let degrees: Double

    init?(line: MKPolyline, fraction: Double = 0.36) {
        guard line.pointCount > 1 else { return nil }
        let points = line.points()
        let length = (1 ..< line.pointCount).reduce(0.0) { $0 + points[$1 - 1].distance(to: points[$1]) }
        var remaining = length * fraction
        for index in 1 ..< line.pointCount {
            let from = points[index - 1]
            let to = points[index]
            let distance = from.distance(to: to)
            guard distance > 0 else { continue }
            if remaining <= distance {
                let deltaX = to.x - from.x
                let deltaY = to.y - from.y
                coordinate = MKMapPoint(x: from.x + deltaX * remaining / distance,
                                        y: from.y + deltaY * remaining / distance).coordinate
                degrees = atan2(deltaY, deltaX) * 180 / .pi
                return
            }
            remaining -= distance
        }
        return nil
    }
}

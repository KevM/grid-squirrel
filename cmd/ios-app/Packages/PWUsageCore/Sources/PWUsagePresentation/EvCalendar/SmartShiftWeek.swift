import Foundation
import PWUsageCore

struct WeekPin: Identifiable {
    struct Visit {
        let number: Int
        let stop: EvTransientMapStop
    }

    let id: String
    let location: EvLatLng
    var visits: [Visit]

    func next(after key: String?) -> String {
        guard let index = visits.firstIndex(where: { $0.stop.id == key }) else { return id }
        return visits[(index + 1) % visits.count].stop.id
    }

    static func groups(keys: [String], stops: [EvTransientMapStop],
                       samePlace: (EvLatLng, EvLatLng) -> Bool = SmartShiftTripFraming.sharePlace) -> [WeekPin] {
        var pins: [WeekPin] = []
        for (offset, key) in keys.enumerated() {
            guard let stop = stops.first(where: { $0.id == key }) else { continue }
            let place = EvLatLng(latitude: stop.latitude, longitude: stop.longitude)
            let visit = Visit(number: offset + 1, stop: stop)
            if let index = pins.firstIndex(where: { samePlace(place, $0.location) }) {
                pins[index].visits.append(visit)
            } else {
                pins.append(WeekPin(id: key, location: place, visits: [visit]))
            }
        }
        return pins
    }
}

struct SmartShiftWeek {
    let dates: [String]
    let trips: [EvTripForecast]
    let listTrips: [EvTripForecast]
    let stops: [EvTransientMapStop]
    let home: EvLatLng?

    var keys: [String] { trips.map(\.stableKey) }
    var pins: [WeekPin] { WeekPin.groups(keys: keys, stops: stops) }

    init(now: Date, zone: TimeZone, trips: [EvTripForecast], map: EvMapStops?, day: String?) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let style = Date.ISO8601FormatStyle(timeZone: zone).year().month().day()
        let start = calendar.startOfDay(for: now)
        let days = (0 ..< 7).compactMap { calendar.date(byAdding: .day, value: $0, to: start)?.formatted(style) }
        dates = days
        // Keep excluded and skipped trips editable without numbering them as planned drives.
        listTrips = trips.filter {
            days.contains($0.date) && (day == nil || day == $0.date)
                && (EvTimeline.instant($0.endAt) ?? .distantPast) > now
        }
        let visible = listTrips.filter {
            !$0.excluded
                && ($0.skipReason == nil || ["location_not_found", "geocode_failed"].contains($0.skipReason ?? ""))
        }
        self.trips = visible
        stops = SmartShiftTripFraming.stops(for: visible.filter { $0.skipReason == nil }.map(\.stableKey),
                                            in: map?.stops ?? [])
        home = map?.home
    }

    /// Only adjacent linked stops get a connector. A missing place breaks the chain.
    var links: [EvRouteLeg] {
        zip(trips, trips.dropFirst()).compactMap { first, second in
            guard second.chainedFromPrevious, first.date == second.date,
                  let from = stops.first(where: { $0.id == first.stableKey }),
                  let to = stops.first(where: { $0.id == second.stableKey }) else { return nil }
            let origin = EvLatLng(latitude: from.latitude, longitude: from.longitude)
            let destination = EvLatLng(latitude: to.latitude, longitude: to.longitude)
            guard !SmartShiftTripFraming.sharePlace(origin, destination) else { return nil }
            return EvRouteLeg(from: origin, to: destination)
        }
    }
}

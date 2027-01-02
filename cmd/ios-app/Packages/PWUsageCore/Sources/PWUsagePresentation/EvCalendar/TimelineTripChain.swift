import Foundation
import PWUsageCore

/// Calendar order matches EvTripsModel. Only the planner's direct links join stops.
struct TimelineTripChain {
    let trips: [EvTripForecast]
    let index: Int

    init(trip: EvTripForecast, ordered: [EvTripForecast]) {
        let day = ordered.filter {
            $0.vehicleJobId == trip.vehicleJobId && $0.date == trip.date && !$0.excluded && $0.skipReason == nil
        }
        guard let selected = day.firstIndex(where: { $0.stableKey == trip.stableKey }) else {
            trips = [trip]
            index = 0
            return
        }
        var first = selected
        var last = selected
        while first > 0, day[first].chainedFromPrevious { first -= 1 }
        while last + 1 < day.count, day[last + 1].chainedFromPrevious { last += 1 }
        trips = Array(day[first ... last])
        index = selected - first
    }

    var linked: Bool { trips.count > 1 }
    var position: String { "Stop \(index + 1) of \(trips.count)" }

    func incomingLeg(in stops: [EvTransientMapStop]) -> EvRouteLeg? {
        guard index > 0,
              let previous = stops.first(where: { $0.id == trips[index - 1].stableKey }),
              let current = stops.first(where: { $0.id == trips[index].stableKey }) else { return nil }
        let from = EvLatLng(latitude: previous.latitude, longitude: previous.longitude)
        let to = EvLatLng(latitude: current.latitude, longitude: current.longitude)
        guard !SmartShiftTripFraming.sharePlace(from, to) else { return nil }
        return EvRouteLeg(from: from, to: to)
    }

    func pins(in stops: [EvTransientMapStop]) -> [WeekPin] {
        WeekPin.groups(keys: trips.map(\.stableKey), stops: stops, samePlace: { $0 == $1 })
    }

    /// Consecutive visit numbers only. Missing locations must never turn 1 → 2 → 3 into 1 → 3.
    static func legs(_ pins: [WeekPin]) -> [EvRouteLeg] {
        var places: [Int: EvLatLng] = [:]
        for pin in pins {
            for visit in pin.visits { places[visit.number] = pin.location }
        }
        var seen = Set<EvRouteLeg>()
        return places.keys.sorted().compactMap { number in
            guard let from = places[number], let to = places[number + 1], from != to else { return nil }
            let leg = EvRouteLeg(from: from, to: to)
            return seen.insert(leg).inserted ? leg : nil
        }
    }

    func distance(returnsHome: Bool) -> String? {
        guard let miles = trips[index].distanceMiles else { return nil }
        let amount = "\(miles.formatted(.number.precision(.fractionLength(0 ... 1)))) mi"
        if !linked, !trips[index].chainedFromPrevious { return returnsHome ? "\(amount) round trip" : amount }
        if index == 0, trips[index].chainedFromPrevious, !returnsHome { return amount }
        if returnsHome { return "\(amount) including the drive home" }
        return index == 0 ? "\(amount) from home" : "\(amount) from the previous stop"
    }
}

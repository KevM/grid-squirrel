import MapKit
import PWUsageCore
import SwiftUI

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

    func pins(in stops: [EvTransientMapStop]) -> [WeekPin] {
        WeekPin.groups(keys: trips.map(\.stableKey), stops: stops)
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

struct SmartShiftStopMap: View {
    let chain: TimelineTripChain
    let stops: [EvTransientMapStop]
    let openMap: () -> Void

    private var selected: EvTripForecast { chain.trips[chain.index] }

    var body: some View {
        let pins = chain.pins(in: stops)
        if let stop = stops.first(where: { $0.id == selected.stableKey }) {
            if let name = stop.applePlaceName, name != selected.displayTitle {
                Label(name, systemImage: "mappin").font(.caption)
            }
            Button(action: openMap) {
                preview(pins)
                    .allowsHitTesting(false)
                    .frame(height: 190)
                    .overlay(alignment: .topTrailing) {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .padding(9).background(.regularMaterial, in: Circle()).padding(8)
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 10))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Show \(selected.displayTitle) on the week map")
        } else {
            Text("No map available for this trip.").font(.caption).foregroundStyle(.secondary)
        }
    }

    /// Frame destinations only. Including home can hide the difference between two nearby stops.
    static func region(_ pins: [WeekPin]) -> MKCoordinateRegion? {
        guard let fit = EvMapFit.region(home: nil, stops: pins.map(\.location)) else { return nil }
        let center = CLLocation(latitude: fit.center.latitude, longitude: fit.center.longitude)
        let radius = pins.map { pin in
            center.distance(from: CLLocation(latitude: pin.location.latitude, longitude: pin.location.longitude))
        }.max() ?? 0
        let width = max(1600, radius * 3.5)
        return MKCoordinateRegion(center: center.coordinate, latitudinalMeters: width, longitudinalMeters: width)
    }

    /// Combine only the card's annotations. Keep the original places and route for the week map.
    static func markers(_ pins: [WeekPin], in region: MKCoordinateRegion) -> [WeekPin] {
        var groups: [WeekPin] = []
        for pin in pins {
            let point = pin.location
            if let index = groups.firstIndex(where: { group in
                let latitude = abs(point.latitude - group.location.latitude) / region.span.latitudeDelta
                let longitude = abs(point.longitude - group.location.longitude)
                let width = 36 + 15 * (group.visits.count + pin.visits.count - 2)
                let horizontal = min(longitude, 360 - longitude) / region.span.longitudeDelta
                return latitude * 190 < 36 && horizontal * 190 < Double(width)
            }) {
                groups[index].visits += pin.visits
                groups[index].visits.sort { $0.number < $1.number }
            } else {
                groups.append(pin)
            }
        }
        return groups
    }

    private func preview(_ pins: [WeekPin]) -> some View {
        let region = Self.region(pins)
        let position = region.map { MapCameraPosition.region($0) } ?? .automatic
        let markers = region.map { Self.markers(pins, in: $0) } ?? pins
        return Map(position: .constant(position), interactionModes: []) {
            ForEach(chain.trips.indices.dropFirst(), id: \.self) { index in
                if let from = pins.first(where: { $0.visits.contains { $0.number == index } }),
                   let to = pins.first(where: { $0.visits.contains { $0.number == index + 1 } }),
                   from.id != to.id {
                    MapPolyline(coordinates: [coordinate(from), coordinate(to)])
                        .stroke(Color.emphasis, style: StrokeStyle(lineWidth: 3, lineCap: .round, dash: [1, 6]))
                }
            }
            ForEach(markers) { pin in
                let active = pin.visits.first { $0.stop.id == selected.stableKey }?.stop
                let location = active.map { SmartShiftTripPins.coordinate($0.latitude, $0.longitude) }
                Annotation("", coordinate: location ?? coordinate(pin)) {
                    marker(pin)
                }
                .annotationTitles(.hidden)
            }
        }
        .mapStyle(.standard(elevation: .flat))
    }

    private func coordinate(_ pin: WeekPin) -> CLLocationCoordinate2D {
        SmartShiftTripPins.coordinate(pin.location.latitude, pin.location.longitude)
    }

    private func marker(_ pin: WeekPin) -> some View {
        let current = pin.visits.contains { $0.stop.id == selected.stableKey }
        return HStack(spacing: 2) {
            if chain.linked {
                ForEach(pin.visits, id: \.number) { visit in
                    Text("\(visit.number)").font(.subheadline.bold())
                        .frame(width: 28, height: 28)
                        .foregroundStyle(visit.stop.id == selected.stableKey ? Color.white : Color.primary)
                        .background(visit.stop.id == selected.stableKey ? Color.blue : Color.clear, in: Circle())
                }
            } else {
                Image(systemName: "mappin.circle.fill").font(.title).foregroundStyle(.blue)
            }
        }
        .padding(2).background(.background, in: Capsule())
        .shadow(color: .black.opacity(current ? 0.35 : 0.2), radius: 3, y: 1)
    }
}

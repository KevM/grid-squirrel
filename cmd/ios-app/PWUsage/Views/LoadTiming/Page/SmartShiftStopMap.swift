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
        WeekPin.groups(keys: trips.map(\.stableKey), stops: stops, samePlace: { $0 == $1 })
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
    let selectStop: (EvTripForecast) -> Void
    let openMap: () -> Void

    @Environment(\.tripCalendars) private var calendars
    @State private var feature: MapFeature?
    @State private var destination: MKMapItem?
    @State private var resolving = false
    @State private var visibleRect: MKMapRect?

    private var selected: EvTripForecast { chain.trips[chain.index] }

    var body: some View {
        let pins = chain.pins(in: stops)
        if let stop = stops.first(where: { $0.id == selected.stableKey }) {
            if let name = stop.applePlaceName, name != selected.displayTitle {
                Label(name, systemImage: "mappin").font(.caption)
            }
            preview(pins)
                .frame(height: 190)
                .overlay(alignment: .topTrailing) {
                    Button(action: openMap) {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .padding(9).background(.regularMaterial, in: Circle())
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(6)
                    .accessibilityLabel("Show \(selected.displayTitle) on the day map")
                }
                .clipShape(RoundedRectangle(cornerRadius: 10))
                .mapItemDetailSheet(item: $destination)
                .task(id: resolving) {
                    guard resolving else { return }
                    defer { resolving = false }
                    let item = await TripMapPlace.stop(stop).item()
                    guard !Task.isCancelled, feature == nil else { return }
                    destination = item
                }
                .onChange(of: selected.stableKey) { feature = nil; resolving = false; destination = nil }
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

    private func preview(_ pins: [WeekPin]) -> some View {
        let region = Self.region(pins)
        let position = region.map { MapCameraPosition.region($0) } ?? .automatic
        return Map(position: .constant(position), interactionModes: [], selection: $feature) {
            if !chain.linked, let pin = pins.first {
                Annotation("", coordinate: coordinate(pin)) { marker(pin) }
                    .annotationTitles(.hidden)
            }
            ForEach(chain.trips.indices.dropFirst(), id: \.self) { index in
                if let from = pins.first(where: { $0.visits.contains { $0.number == index } }),
                   let to = pins.first(where: { $0.visits.contains { $0.number == index + 1 } }),
                   from.id != to.id {
                    MapPolyline(coordinates: [coordinate(from), coordinate(to)])
                        .stroke(Color.emphasis, style: StrokeStyle(lineWidth: 3, lineCap: .round, dash: [1, 6]))
                }
            }
        }
        .mapStyle(.standard(elevation: .flat))
        .mapFeatureSelectionDisabled { $0.kind != .pointOfInterest }
        .mapFeatureSelectionAccessory(.sheet)
        .onMapCameraChange { visibleRect = $0.rect }
        .overlay {
            if chain.linked, let visibleRect {
                GeometryReader { proxy in
                    badges(pins, rect: visibleRect, size: proxy.size)
                }
            }
        }
    }

    private func badges(_ pins: [WeekPin], rect: MKMapRect, size: CGSize) -> some View {
        let anchors = pins.map { pin in
            let point = MKMapPoint(coordinate(pin))
            var offsetX = point.x - rect.midX
            offsetX -= (offsetX / MKMapSize.world.width).rounded() * MKMapSize.world.width
            return CGPoint(x: (0.5 + offsetX / rect.width) * size.width,
                           y: (point.y - rect.minY) / rect.height * size.height)
        }
        let layout = StopPinLayout(anchors: anchors, widths: pins.map { CGFloat($0.visits.count * 30 + 2) },
                                   size: size)
        return ZStack {
            ForEach(pins.indices, id: \.self) { index in
                let anchor = anchors[index]
                let center = layout.centers[index]
                if center != anchor {
                    let color = tint(pins[index])
                    Path { path in
                        path.move(to: anchor)
                        path.addLine(to: center)
                    }
                    .stroke(color, lineWidth: 1.5)
                    .allowsHitTesting(false)
                    Circle().fill(color).stroke(.white, lineWidth: 1.5)
                        .frame(width: 8, height: 8).position(anchor)
                        .allowsHitTesting(false)
                }
            }
            ForEach(pins.indices, id: \.self) { index in
                marker(pins[index]).position(layout.centers[index])
            }
        }
    }

    private func tint(_ pin: WeekPin) -> Color {
        if pin.visits.contains(where: { $0.stop.id == selected.stableKey }) { return .blue }
        return tintForVisit(pin.visits[0])
    }

    private func tintForVisit(_ visit: WeekPin.Visit) -> Color {
        let id = chain.trips[visit.number - 1].subscriptionId
        return calendars.first { $0.id == id }.map { EvCalendarColor($0).tint } ?? .mint
    }

    private func coordinate(_ pin: WeekPin) -> CLLocationCoordinate2D {
        SmartShiftTripPins.coordinate(pin.location.latitude, pin.location.longitude)
    }

    private func marker(_ pin: WeekPin) -> some View {
        let current = pin.visits.contains { $0.stop.id == selected.stableKey }
        return HStack(spacing: 2) {
            if chain.linked {
                ForEach(pin.visits, id: \.number) { visit in
                    let active = visit.stop.id == selected.stableKey
                    Button {
                        feature = nil
                        selectStop(chain.trips[visit.number - 1])
                    } label: {
                        Text("\(visit.number)").font(.system(size: 15, weight: .bold))
                            .frame(width: 28, height: 28)
                            .foregroundStyle(active ? Color.white : Color.black)
                            .background(active ? Color.blue : tintForVisit(visit), in: Circle())
                            .contentShape(Rectangle().inset(by: pin.visits.count == 1 ? -8 : -1))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Stop \(visit.number), \(chain.trips[visit.number - 1].displayTitle)")
                    .accessibilityAddTraits(active ? .isSelected : [])
                }
            } else {
                Button { resolving = true } label: {
                    if resolving {
                        ProgressView().frame(width: 28, height: 28)
                    } else {
                        Image(systemName: "mappin.circle.fill").font(.title).foregroundStyle(.blue)
                            .contentShape(Rectangle().inset(by: -8))
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Show place details for \(selected.displayTitle)")
            }
        }
        .padding(2).background(.background, in: Capsule())
        .shadow(color: .black.opacity(current ? 0.35 : 0.2), radius: 3, y: 1)
    }
}

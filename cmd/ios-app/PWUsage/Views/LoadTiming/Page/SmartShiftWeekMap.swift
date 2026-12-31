import MapKit
import PWUsageCore
import SwiftUI

struct WeekMapRoute: Identifiable {
    let id = UUID()
    let ready: EvTimelineModel.Ready
    let initialKey: String?
}

struct SmartShiftWeekMap: View {
    let route: WeekMapRoute
    let stops: EvMapStops?
    let close: (String?) -> Void
    @State private var feature: MapFeature?
    @State private var day: String?
    @State private var selected: String?
    @State private var map = SmartShiftTripMapState()
    @State private var refits = 0
    @Environment(\.tripCalendars) private var calendars
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    init(route: WeekMapRoute, stops: EvMapStops?, close: @escaping (String?) -> Void) {
        self.route = route
        self.stops = stops
        self.close = close
        _selected = State(initialValue: route.initialKey)
    }

    private var week: SmartShiftWeek {
        let wire = route.ready.wire
        return SmartShiftWeek(now: EvTimeline.instant(wire.asOf) ?? .now,
                              zone: TimeZone(identifier: wire.timeZone) ?? .gmt,
                              trips: route.ready.editor.trips, map: stops, day: day)
    }

    var body: some View {
        let data = week
        NavigationStack {
            VStack(spacing: 0) {
                filters(data)
                GeometryReader { proxy in
                    let wide = proxy.size.width >= 680 || proxy.size.height < 320
                    let height: CGFloat = typeSize.isAccessibilitySize ? 300 : 214
                    let layout = wide ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
                    layout {
                        if data.stops.isEmpty {
                            ContentUnavailableView("No mapped trips", systemImage: "map")
                        } else {
                            mapView(data, wide: wide)
                        }
                        carousel(data)
                            .frame(width: wide ? min(340, proxy.size.width * 0.44) : nil,
                                   height: wide ? nil : min(proxy.size.height * 0.48, height))
                    }
                }
            }
            .navigationTitle("Week map")
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Fit", systemImage: "scope") {
                        feature = nil
                        selected = nil
                        refits += 1
                    }
                    .disabled(data.stops.isEmpty)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { close(selected) }
                }
            }
        }
        .onChange(of: selected) { feature = nil }
        .onChange(of: data.keys, initial: true) { _, keys in
            if let selected, !keys.contains(selected) { self.selected = nil }
        }
    }

    private func filters(_ data: SmartShiftWeek) -> some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                filter(nil, title: "Week")
                ForEach(data.dates, id: \.self) { date in
                    filter(date, title: EvCalendarDateFormatting.coveredThrough(date, locale: .current) ?? date)
                }
            }.padding(.horizontal)
        }
        .scrollIndicators(.hidden)
    }

    private func filter(_ date: String?, title: String) -> some View {
        Button(title) {
            guard day != date else { return }
            feature = nil
            day = date
            if let selected, !week.keys.contains(selected) { self.selected = nil }
        }
        .font(.subheadline.weight(.medium))
        .padding(.horizontal, 12).frame(minHeight: 44)
        .background(day == date ? Color.accentColor.opacity(0.16) : Color.clear, in: Capsule())
        .accessibilityAddTraits(day == date ? .isSelected : [])
    }

    private func mapView(_ data: SmartShiftWeek, wide: Bool) -> some View {
        let colors = SmartShiftTripPins.colors(
            calendars: calendars, trips: data.trips.map { ($0.stableKey, $0.subscriptionId) })
        return GeometryReader { proxy in
            Map(position: $map.camera, selection: $feature) {
                ForEach(Array(data.links.enumerated()), id: \.offset) { _, link in
                    MapPolyline(coordinates: [
                        SmartShiftTripPins.coordinate(link.fromLatitude, link.fromLongitude),
                        SmartShiftTripPins.coordinate(link.toLatitude, link.toLongitude)
                    ])
                    .stroke(Color.emphasis, style: StrokeStyle(lineWidth: 3, lineCap: .round, dash: [1, 7]))
                }
                if let home = data.home {
                    Marker("Home", systemImage: "house.fill",
                           coordinate: SmartShiftTripPins.coordinate(home.latitude, home.longitude)).tint(.gray)
                }
                ForEach(data.pins) { pin in
                    let place = pin.location
                    Annotation("", coordinate: SmartShiftTripPins.coordinate(place.latitude, place.longitude)) {
                        pinButton(pin, colors: colors)
                    }
                    .annotationTitles(.hidden)
                }
            }
            .tripPlaceCallouts()
            .mapControls { MapCompass() }
            .safeAreaPadding(.vertical, 24)
            .task(id: fit(data, wide: wide, size: proxy.size)) {
                apply(fit(data, wide: wide, size: proxy.size))
            }
        }
    }

    private func pinButton(_ pin: WeekPin, colors: [String: Color]) -> some View {
        let picked = pin.visits.first { $0.stop.id == selected }
        let visit = picked ?? pin.visits[0]
        let count = pin.visits.count
        return Button { selected = pin.next(after: selected) } label: {
            Text("\(visit.number)").font(.subheadline.bold()).foregroundStyle(.black)
                .frame(width: 32, height: 32)
                .background(colors[visit.stop.id] ?? .mint, in: Circle())
                .overlay { Circle().stroke(.white, lineWidth: 2) }
                .overlay { if picked != nil { Circle().stroke(.primary, lineWidth: 3).padding(-3) } }
                .overlay(alignment: .topTrailing) {
                    if count > 1 {
                        Text("×\(count)").font(.caption2.bold()).padding(3)
                            .background(.regularMaterial, in: Capsule()).offset(x: 12, y: -8)
                    }
                }
                .shadow(radius: 2).frame(minWidth: 44, minHeight: 44)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Stop \(visit.number), \(visit.stop.title)")
        .accessibilityHint(count > 1 ? "Cycles through \(count) visits" : "Selects this trip")
        .accessibilityAddTraits(picked != nil ? .isSelected : [])
    }

    private struct Fit: Equatable {
        let key: String
        let region: EvMapRegion?
        let wide: Bool
        let size: CGSize
    }

    private func fit(_ data: SmartShiftWeek, wide: Bool, size: CGSize) -> Fit {
        let key = "\(day ?? "week")/\(selected ?? "all")/\(refits)"
        let region = SmartShiftTripFraming.region(selection: .init(tripKey: selected), shown: data.keys,
                                                  stops: data.stops, home: data.home)
        return Fit(key: key, region: region, wide: wide, size: size)
    }

    private func apply(_ fit: Fit) {
        map.selection.tripKey = fit.key
        guard let step = map.nextFit(region: fit.region, layout: fit.wide ? .wide : .stacked,
                                     cameraMovedByUser: map.camera.positionedByUser, keepsDraggedCamera: true,
                                     viewport: fit.size, preservePanOnRefresh: true) else { return }
        let region = step.region
        let camera = MKCoordinateRegion(
            center: SmartShiftTripPins.coordinate(region.center.latitude, region.center.longitude),
            span: MKCoordinateSpan(latitudeDelta: region.latitudeDelta, longitudeDelta: region.longitudeDelta))
        withAnimation(step.animated && !reduceMotion ? .easeInOut(duration: 0.35) : nil) {
            map.camera = .region(camera)
        }
    }

    private func carousel(_ data: SmartShiftWeek) -> some View {
        let page = Binding<String>(
            get: { selected ?? "" },
            set: { key in
                if key.isEmpty || data.keys.contains(key) { selected = key.isEmpty ? nil : key }
            })
        return TabView(selection: page) {
            VStack(spacing: 8) {
                Text(data.trips.isEmpty ? "No upcoming trips" : "\(data.trips.count) upcoming trips").font(.headline)
                if let first = data.keys.first {
                    Button("Explore trips") { selected = first }.buttonStyle(.bordered)
                }
                if !data.links.isEmpty { Text("Dotted lines connect linked stops.").font(.caption) }
            }.tag("")
            ForEach(Array(data.trips.enumerated()), id: \.element.stableKey) { index, trip in
                card(trip, index: index, data: data).tag(trip.stableKey)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .id(day)
    }

    private func card(_ trip: EvTripForecast, index: Int, data: SmartShiftWeek) -> some View {
        let stop = data.stops.first { $0.id == trip.stableKey }
        let wire = route.ready.wire
        let charging = wire.needsChargingStop && wire.points.contains {
            $0.tripId == trip.id && $0.startAt == wire.firstShortfallAt
        }
        return ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    EvCalendarMarker(subscriptionID: trip.subscriptionId)
                    Text("Stop \(index + 1) of \(data.trips.count)").font(.caption)
                }
                Text(trip.displayTitle).font(.headline)
                Text(EvCalendarDateFormatting.shortSessionTime(
                    trip.startAt, timeZoneID: route.ready.wire.timeZone, locale: .current))
                if charging {
                    Text("Plan a charging stop before departure.").font(.caption.bold())
                }
                if let stop {
                    OpenInMapsButton(place: .stop(stop))
                    if charging, let url = chargingSearch(stop) {
                        Link("Search Maps for fast charging", destination: url).frame(minHeight: 44)
                    }
                } else {
                    Text("No map location for this trip.").foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding()
        }.scrollBounceBehavior(.basedOnSize)
    }

    private func chargingSearch(_ stop: EvTransientMapStop) -> URL? {
        let coordinates = "\(stop.latitude),\(stop.longitude)"
        var url = URLComponents(string: "https://maps.apple.com/")
        url?.queryItems = [
            URLQueryItem(name: "ll", value: coordinates),
            URLQueryItem(name: "q", value: "EV fast charging")
        ]
        return url?.url
    }
}

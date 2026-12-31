import MapKit
import PWUsageCore
import SwiftUI

struct WeekMapRoute: Identifiable {
    let id = UUID()
    let ready: EvTimelineModel.Ready
    let initialKey: String?
    var showsList = false

    @MainActor var initialDay: String? {
        guard !showsList, let initialKey else { return nil }
        return ready.editor.trips.first { $0.stableKey == initialKey }?.date
    }
}

struct SmartShiftWeekMap: View {
    let route: WeekMapRoute
    let stops: EvMapStops?
    let close: (String?) -> Void
    @State private var panel = WeekPanelSize.card
    @State private var showsList: Bool
    @State private var feature: MapFeature?
    @State private var day: String?
    @State private var selected: String?
    @State private var map = SmartShiftTripMapState()
    @State private var routes = EvTripRoutes()
    @State private var heading = 0.0
    @State private var loading = false
    @State private var refits = 0
    @Environment(\.tripCalendars) private var calendars
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    init(route: WeekMapRoute, stops: EvMapStops?, close: @escaping (String?) -> Void) {
        self.route = route
        self.stops = stops
        self.close = close
        _showsList = State(initialValue: route.showsList)
        _day = State(initialValue: route.initialDay)
        _selected = State(initialValue: route.initialKey)
    }

    private func week(for day: String?) -> SmartShiftWeek {
        let wire = route.ready.wire
        return SmartShiftWeek(now: EvTimeline.instant(wire.asOf) ?? .now,
                              zone: TimeZone(identifier: wire.timeZone) ?? .gmt,
                              trips: route.ready.editor.trips, map: stops, day: day)
    }

    var body: some View {
        if showsList {
            tripList(week(for: nil))
        } else {
            tripMap(week(for: day))
        }
    }

    private func tripMap(_ data: SmartShiftWeek) -> some View {
        let itinerary = WeekItinerary(week: data, day: day, selected: selected)
        return GeometryReader { proxy in
            let wide = proxy.size.width >= 680 || proxy.size.height < 390
            let width = wide ? min(340, proxy.size.width * 0.44) : proxy.size.width - 24
            let available = max(120, proxy.size.height - 84)
            let height = panel.height(available: available, accessible: typeSize.isAccessibilitySize)
            ZStack(alignment: .top) {
                if data.stops.isEmpty {
                    ContentUnavailableView("No mapped trips", systemImage: "map")
                        .padding(wide ? .trailing : .bottom, wide ? width : height)
                } else {
                    mapView(data, itinerary: itinerary, wide: wide,
                            inset: wide ? width + 24 : height + 24)
                }
                HStack(spacing: 10) {
                    filters(data)
                        .padding(.horizontal, 6)
                        .background(.regularMaterial, in: Capsule())
                    Button("Done") { close(selected) }
                        .font(.body.weight(.semibold))
                        .fixedSize()
                        .padding(.horizontal, 14).frame(minHeight: 44)
                        .background(.regularMaterial, in: Capsule())
                }
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .padding(.horizontal, 12).padding(.top, 8)
                WeekTripPanel(size: $panel, available: available) {
                    WeekTripCards(ready: route.ready, data: data, itinerary: itinerary, lines: routes.lines,
                                  loading: loading, day: day, selected: $selected, size: panel,
                                  showTrips: { showsList = true })
                }
                .frame(width: width)
                .padding(12)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: wide ? .bottomTrailing : .bottom)
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
        .task(id: itinerary.requests) {
            loading = true
            await routes.load(itinerary.requests)
            if !Task.isCancelled { loading = false }
        }
        .onChange(of: selected) { feature = nil }
        .onChange(of: data.keys, initial: true) { _, keys in
            if let selected, !keys.contains(selected) { self.selected = nil }
        }
    }

    private func filters(_ data: SmartShiftWeek) -> some View {
        HStack(spacing: 2) {
            Button {
                feature = nil
                selected = nil
                panel = .card
                refits += 1
            } label: {
                Image(systemName: "scope").frame(width: 44, height: 44)
            }
            .accessibilityLabel("Fit map")
            .disabled(data.stops.isEmpty)
            filter(nil, title: "Week")
            ScrollViewReader { reader in
                ScrollView(.horizontal) {
                    HStack(spacing: 6) {
                        ForEach(data.dates, id: \.self) { date in
                            filter(date, title: date == data.dates.first ? "Today" : shortDate(date))
                                .id(date)
                        }
                    }
                }
                .scrollIndicators(.hidden)
                .onChange(of: day, initial: true) { _, date in
                    if let date { reader.scrollTo(date, anchor: .center) }
                }
            }
        }
    }

    private func shortDate(_ date: String) -> String {
        guard let instant = EvTimeline.instant(date + "T12:00:00Z") else { return date }
        return instant.formatted(Date.FormatStyle(timeZone: .gmt).weekday(.abbreviated).day())
    }

    private func filter(_ date: String?, title: String) -> some View {
        Button(title) {
            feature = nil
            day = date
        }
        .font(.subheadline.weight(.medium))
        .padding(.horizontal, 12).frame(minHeight: 44)
        .background(day == date ? Color.accentColor.opacity(0.16) : Color.clear, in: Capsule())
        .accessibilityAddTraits(day == date ? .isSelected : [])
    }

    private func mapView(_ data: SmartShiftWeek, itinerary: WeekItinerary, wide: Bool, inset: CGFloat) -> some View {
        let colors = SmartShiftTripPins.colors(
            calendars: calendars, trips: data.trips.map { ($0.stableKey, $0.subscriptionId) })
        return GeometryReader { proxy in
            let target = fit(data, itinerary, wide: wide, size: viewport(proxy.size, wide: wide, inset: inset))
            Map(position: $map.camera, selection: $feature) {
                WeekDriveMap(drives: itinerary.drives, lines: routes.lines, heading: heading)
                let links = day == nil && selected == nil ? data.links : []
                ForEach(Array(links.enumerated()), id: \.offset) { _, link in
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
                ForEach(data.pins.filter { pin in
                    day != nil || selected == nil || pin.visits.contains { itinerary.focusedKeys.contains($0.stop.id) }
                }) { pin in
                    let place = pin.location
                    Annotation("", coordinate: SmartShiftTripPins.coordinate(place.latitude, place.longitude)) {
                        pinButton(pin, colors: colors)
                    }
                    .annotationTitles(.hidden)
                }
            }
            .tripPlaceCallouts()
            .mapControls { MapCompass() }
            .onMapCameraChange { heading = $0.camera.heading }
            .safeAreaPadding(.top, 74)
            .safeAreaPadding(wide ? .trailing : .bottom, inset)
            .ignoresSafeArea()
            .task(id: target) { apply(target) }
        }
    }

    private func viewport(_ size: CGSize, wide: Bool, inset: CGFloat) -> CGSize {
        CGSize(width: size.width - (wide ? inset : 0), height: size.height - (wide ? 0 : inset))
    }

    private func pinButton(_ pin: WeekPin, colors: [String: Color]) -> some View {
        let picked = pin.visits.first { $0.stop.id == selected }
        let visit = picked ?? pin.visits[0]
        let count = pin.visits.count
        return Button {
            selected = pin.next(after: selected)
            panel = .card
        } label: {
            Text("\(visit.number)").font(.subheadline.bold()).foregroundStyle(picked == nil ? Color.black : .white)
                .frame(width: 32, height: 32)
                .background(picked == nil ? (colors[visit.stop.id] ?? .mint) : .blue, in: Circle())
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

    private func fit(_ data: SmartShiftWeek, _ itinerary: WeekItinerary, wide: Bool, size: CGSize) -> Fit {
        let key = "\(day ?? "week")/\(selected ?? "all")/\(refits)"
        var places = data.stops.filter { selected == nil || itinerary.focusedKeys.contains($0.id) }
            .map { EvLatLng(latitude: $0.latitude, longitude: $0.longitude) }
        for drive in itinerary.drives where drive.highlighted {
            guard let leg = drive.leg, let bounds = routes.lines[leg]?.boundingMapRect else { continue }
            for corner in [MKMapPoint(x: bounds.minX, y: bounds.minY), MKMapPoint(x: bounds.maxX, y: bounds.maxY)] {
                places.append(EvLatLng(latitude: corner.coordinate.latitude, longitude: corner.coordinate.longitude))
            }
        }
        let region = places.isEmpty ? nil : EvMapFit.region(home: data.home, stops: places)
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

    private func tripList(_ data: SmartShiftWeek) -> some View {
        NavigationStack {
            EvTripsList(model: route.ready.editor, timeZoneID: route.ready.wire.timeZone,
                        browsing: TripListSelection(
                            day: nil, key: selected, week: data,
                            selectDay: { showDay($0, key: nil) },
                            selectTrip: { showDay($0.date, key: $0.stableKey) }))
                .navigationTitle("All Trips")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Map", systemImage: "map") { showsList = false }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { close(selected) }
                    }
                }
        }
    }

    private func showDay(_ date: String, key: String?) {
        day = date
        selected = key
        panel = .card
        feature = nil
        showsList = false
    }
}

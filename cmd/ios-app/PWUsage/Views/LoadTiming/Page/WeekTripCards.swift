import MapKit
import PWUsageCore
import SwiftUI

struct WeekTripCards: View {
    let ready: EvTimelineModel.Ready
    let data: SmartShiftWeek
    let itinerary: WeekItinerary
    let lines: [EvRouteLeg: MKPolyline]
    let loading: Bool
    let day: String?
    @Binding var selected: String?
    let size: WeekPanelSize
    let showTrips: () -> Void
    @State private var ignoring: EvTripForecast?

    var body: some View {
        VStack(spacing: 0) {
            if let error = ready.editor.mutationError {
                Text(error).font(.caption).foregroundStyle(.red).padding(.horizontal)
            }
            pages
                .overlay(alignment: .bottom) { TripUndoBanner(model: ready.editor) }
            controls
        }
        .alert("Ignore this place?", isPresented: Binding(
            get: { ignoring != nil }, set: { if !$0 { ignoring = nil } }), presenting: ignoring) { trip in
                Button("Ignore Place", role: .destructive) { ready.editor.ignorePlace(trip) }
                Button("Cancel", role: .cancel) {}
        } message: { trip in
            Text("Trips at \(trip.displayTitle) will be left out of your plan. "
                + "You can bring the place back in EV Calendars.")
        }
    }

    private var controls: some View {
        let index = selected.flatMap { data.keys.firstIndex(of: $0) }.map { $0 + 1 } ?? 0
        let count = data.keys.count + 1
        let first = max(0, min(index - 3, count - 7))
        return HStack {
            Button("All Trips", systemImage: "list.bullet", action: showTrips)
                .font(.subheadline.weight(.medium)).frame(minHeight: 44)
            Spacer()
            if count > 1 {
                HStack(spacing: 0) {
                    ForEach(first ..< min(count, first + 7), id: \.self) { page in
                        Button {
                            withAnimation { selected = page == 0 ? nil : data.keys[page - 1] }
                        } label: {
                            Circle().fill(page == index ? Color.accentColor : Color.secondary.opacity(0.4))
                                .frame(width: 7, height: 7)
                                .frame(width: 18, height: 44).contentShape(Rectangle())
                        }
                        .accessibilityLabel(page == 0 ? "Overview" : data.trips[page - 1].displayTitle)
                        .accessibilityAddTraits(page == index ? .isSelected : [])
                    }
                }
            }
        }
        .padding(.horizontal, 20)
    }

    private var pages: some View {
        let page = Binding<String?>(
            get: { selected ?? "" },
            set: { key in
                guard let key, key.isEmpty || data.keys.contains(key) else { return }
                selected = key.isEmpty ? nil : key
            })
        return GeometryReader { proxy in
            ScrollView(.horizontal) {
                LazyHStack(spacing: 8) {
                    ForEach([""] + data.keys, id: \.self) { key in
                        pageContent(key)
                            .frame(width: max(1, proxy.size.width - 48), height: proxy.size.height)
                            .background(.background.opacity(0.8), in: RoundedRectangle(cornerRadius: 16))
                            .clipShape(RoundedRectangle(cornerRadius: 16))
                    }
                }
                .scrollTargetLayout()
            }
            .safeAreaPadding(.horizontal, 24)
            .scrollIndicators(.hidden)
            .scrollTargetBehavior(.viewAligned(limitBehavior: .alwaysByOne))
            .scrollPosition(id: page, anchor: .center)
            .id(day)
        }
    }

    @ViewBuilder private func pageContent(_ key: String) -> some View {
        if let index = data.keys.firstIndex(of: key) {
            let trip = data.trips[index]
            if size == .compact {
                HStack {
                    WeekStopBadge(number: index + 1, trip: trip, selected: key == selected)
                    VStack(alignment: .leading) {
                        Text(trip.displayTitle).font(.headline).lineLimit(1)
                        Text(time(trip.startAt)).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                }.padding(.horizontal)
            } else {
                card(trip, index: index, data: data)
            }
        } else if size == .compact {
            Text(day == nil ? "Week overview" : "Day overview").font(.headline)
        } else if day != nil, !itinerary.drives.isEmpty {
            let points = ready.editor.trips == ready.joined ? ready.wire.points : []
            WeekDriveList(itinerary: itinerary, points: points, lines: lines,
                          loading: loading) { selected = $0 }.padding(.vertical, 10)
        } else {
            overview(data)
        }
    }

    private func time(_ value: String) -> String {
        EvCalendarDateFormatting.shortSessionTime(value, timeZoneID: ready.wire.timeZone, locale: .current)
    }

    private func overview(_ data: SmartShiftWeek) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(day == nil ? "Week overview" : "Day overview").font(.headline)
                    Spacer()
                    if let first = data.keys.first {
                        Button("First trip") { selected = first }.frame(minHeight: 44)
                    }
                }
                Text(data.trips.count == 1 ? "1 upcoming trip" : "\(data.trips.count) upcoming trips")
                if !data.links.isEmpty { Text("Dotted lines connect linked stops.").font(.caption) }
            }.padding(.horizontal)
        }.scrollBounceBehavior(.basedOnSize)
    }

    private func card(_ trip: EvTripForecast, index: Int, data: SmartShiftWeek) -> some View {
        let stop = data.stops.first { $0.id == trip.stableKey }
        let wire = ready.wire
        let current = ready.editor.trips == ready.joined
        let charging = current && wire.needsChargingStop && wire.points.contains {
            $0.tripId == trip.id && $0.startAt == wire.firstShortfallAt
        }
        return ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    WeekStopBadge(number: index + 1, trip: trip, selected: selected == trip.stableKey)
                    Text(time(trip.startAt)).font(.subheadline)
                    Spacer()
                    EvTripActionMenu(
                        trip: trip, previousTripTitle: ready.editor.previousActiveTrip(before: trip)?.displayTitle,
                        onToggleExcluded: { ready.editor.toggleExcluded(trip) },
                        onToggleCombined: { ready.editor.toggleCombined(trip) },
                        onIgnorePlace: { ignoring = trip })
                }
                Text(trip.displayTitle).font(.headline)
                HStack {
                    if current, let level = wire.points.first(where: { $0.tripId == trip.id })?.afterPct {
                        Label("\(Int(level.rounded()))%", systemImage: "bolt.fill")
                    }
                    if let miles = trip.distanceMiles {
                        Text("\(miles.formatted(.number.precision(.fractionLength(0 ... 1)))) mi")
                    }
                    if let name = stop?.applePlaceName, name != trip.displayTitle {
                        Text(name).foregroundStyle(.secondary)
                    }
                }.font(.subheadline)
                if size == .details {
                    details(trip, point: current ? wire.points.first { $0.tripId == trip.id } : nil)
                }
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
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal)
        }.scrollBounceBehavior(.basedOnSize)
    }

    private func details(_ trip: EvTripForecast, point: EvTimeline.Point?) -> some View {
        let chain = TimelineTripChain(trip: trip, ordered: ready.editor.trips)
        return VStack(alignment: .leading, spacing: 8) {
            Divider()
            if let point, let departure = EvTimeline.instant(point.startAt),
               let start = EvTimeline.instant(trip.startAt), departure < start {
                LabeledContent("Leave by", value: time(point.startAt))
            }
            LabeledContent("Event starts", value: time(trip.startAt))
            LabeledContent("Event ends", value: time(trip.endAt))
            if let point {
                if let end = point.endAt, point.endpoint == .home {
                    LabeledContent("Back home", value: time(end))
                }
                if let before = point.beforePct, let after = point.afterPct {
                    LabeledContent("Battery", value: "\(Int(before.rounded()))% → \(Int(after.rounded()))%")
                }
            }
            let drives = itinerary.drives.filter { drive in chain.trips.contains { $0.stableKey == drive.tripKey } }
            if !drives.isEmpty {
                Divider()
                Text(chain.linked ? chain.position : "Route").font(.subheadline.bold())
            }
            ForEach(drives) { drive in
                HStack {
                    Text("\(drive.id)").font(.caption.bold()).foregroundStyle(.white)
                        .frame(width: 24, height: 24).background(.blue, in: Circle())
                    Text(drive.title)
                }
            }
        }.font(.subheadline)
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

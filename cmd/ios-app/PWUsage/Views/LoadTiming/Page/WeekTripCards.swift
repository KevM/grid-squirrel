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
    let expand: () -> Void
    @State private var ignoring: EvTripForecast?

    var body: some View {
        VStack(spacing: 0) {
            if let error = ready.editor.mutationError {
                Text(error).font(.caption).foregroundStyle(.red).padding(.horizontal)
            } else if ready.editor.undoTitle != nil {
                Button("Undo trip change") { ready.editor.undoChange() }.font(.callout)
            }
            pages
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
        let index = data.keys.firstIndex { $0 == selected } ?? -1
        return HStack(spacing: 2) {
            Button(day == nil ? "All Trips" : "Trip list", systemImage: "list.bullet", action: expand)
                .frame(minHeight: 44)
            Spacer()
            if !data.keys.isEmpty {
                Button {
                    selected = index > 0 ? data.keys[index - 1] : nil
                } label: { Image(systemName: "chevron.left").frame(width: 44, height: 44) }
                    .disabled(index < 0)
                    .accessibilityLabel(index == 0 ? "Overview" : "Previous trip")
                Text(index < 0 ? "Explore" : "\(index + 1) of \(data.keys.count)")
                    .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                Button {
                    selected = data.keys.dropFirst(index + 1).first
                } label: { Image(systemName: "chevron.right").frame(width: 44, height: 44) }
                    .disabled(index + 1 >= data.keys.count)
                    .accessibilityLabel("Next trip")
            }
        }
        .font(.subheadline.weight(.medium))
        .padding(.horizontal).padding(.bottom, 6)
    }

    private var pages: some View {
        let page = Binding<String>(
            get: { selected ?? "" },
            set: { key in
                if key.isEmpty || data.keys.contains(key) { selected = key.isEmpty ? nil : key }
            })
        return TabView(selection: page) {
            if day != nil, !itinerary.drives.isEmpty {
                let points = ready.editor.trips == ready.joined ? ready.wire.points : []
                WeekDriveList(itinerary: itinerary, points: points, lines: lines,
                              loading: loading) { selected = $0 }.tag("")
            } else {
                overview(data).tag("")
            }
            ForEach(Array(data.trips.enumerated()), id: \.element.stableKey) { index, trip in
                card(trip, index: index, data: data).tag(trip.stableKey)
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .id(day)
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
                    WeekStopBadge(number: index + 1, trip: trip, selected: true)
                    Text(EvCalendarDateFormatting.shortSessionTime(
                        trip.startAt, timeZoneID: wire.timeZone, locale: .current)).font(.subheadline)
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

import PWUsageCore
import SwiftUI

extension DestinationHour {
    var visiblePrecipitationChance: Double? {
        let percent = (chance * 100).rounded()
        return percent > 0 ? percent / 100 : nil
    }

    func formattedTemperature(locale: Locale) -> String {
        temperature.formatted(.measurement(width: .abbreviated, usage: .weather,
                                           numberFormatStyle: .number.precision(.fractionLength(0))).locale(locale))
    }
}

private struct TripConditions: View {
    @Environment(\.locale) private var locale
    let hour: DestinationHour

    var body: some View {
        let temperature = hour.formattedTemperature(locale: locale)
        HStack(spacing: 4) {
            Image(systemName: hour.symbol).symbolRenderingMode(.monochrome)
            Text(temperature)
        }
        .font(.caption.weight(.medium))
        .foregroundStyle(.secondary)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(hour.condition), \(temperature)")
    }
}

struct SmartShiftTripCard: View {
    @Environment(\.pinTimelineTrip) private var pinTrip
    @Environment(\.tripWeather) private var weather
    let trip: EvTripForecast
    let editor: EvTripsModel
    let point: EvTimeline.Point
    let minimum: Double
    let preview: EvTimeline.Point?
    let expanded: Bool
    let chain: TimelineTripChain
    @Environment(\.tripCalendars) private var calendars
    let first: Bool
    let last: Bool
    let toggle: () -> Void
    @State private var ignoring = false
    @State private var actionsVisible = false

    private var previous: String? { editor.previousActiveTrip(before: trip)?.displayTitle }
    private var actions: EvTripActionItems {
        EvTripActionItems(trip: trip, previousTripTitle: previous, onToggleExcluded: exclude,
                          onToggleCombined: combine, onIgnorePlace: { ignoring = true })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            header
                .gaugeMark(point.key, (preview ?? point).afterPct)
                .contextMenu { actions }
                .simultaneousGesture(DragGesture(minimumDistance: 26).onEnded { value in
                    if Self.isSwipe(value.translation) { actionsVisible = value.translation.width < 0 }
                })
            if actionsVisible {
                VStack(alignment: .leading, spacing: 8) { actions }
                    .buttonStyle(.bordered).font(.caption)
            }
        }
        .padding(.vertical, 12)
        .timelineTripTop(trip.stableKey)
        .background {
            if chain.linked, expanded {
                RoundedRectangle(cornerRadius: 10).fill(Color.blue.opacity(0.08)).padding(.horizontal, -6)
                    .padding(.vertical, 3)
            }
        }
        .overlay(alignment: .bottom) {
            if !last { Divider().padding(.leading, 32) }
        }
        .background(alignment: .topLeading) {
            if !last {
                Rectangle().fill(tint.opacity(0.5)).frame(width: 2)
                    .padding(.leading, 11).padding(.top, 40)
            }
            if !first {
                Rectangle().fill(tint.opacity(0.5)).frame(width: 2, height: 8).padding(.leading, 11)
            }
        }
        .alert("Ignore this place?", isPresented: $ignoring) {
            Button("Ignore Place", role: .destructive) { editor.ignorePlace(trip) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Trips at \(trip.displayTitle) will be left out of your plan. "
                + "You can bring the place back in EV Calendars.")
        }
    }

    static func isSwipe(_ translation: CGSize) -> Bool {
        abs(translation.width) > max(36, 2 * abs(translation.height))
    }

    private func exclude() {
        actionsVisible = false
        editor.toggleExcluded(trip)
    }

    private func combine() {
        actionsVisible = false
        pinTrip(trip.stableKey)
        editor.toggleCombined(trip)
    }

    private var time: some View {
        HStack {
            if !chain.linked { EvCalendarMarker(subscriptionID: trip.subscriptionId) }
            if let start = EvTimeline.instant(trip.startAt) {
                Text(start, style: .time).font(.caption).foregroundStyle(.secondary)
            }
            if !chain.linked {
                Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.caption2)
            }
        }
    }

    @ViewBuilder private var tripHeading: some View {
        let title = Text(trip.displayTitle).font(.subheadline.bold()).multilineTextAlignment(.leading)
        if let hour = weather[trip.stableKey] {
            let conditions = TripConditions(hour: hour)
            ViewThatFits(in: .horizontal) {
                VStack(alignment: .leading, spacing: 5) {
                    time
                    HStack(spacing: 8) {
                        title
                        conditions
                    }
                }
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 8) {
                        time
                        conditions
                    }
                    title
                }
                VStack(alignment: .leading, spacing: 5) {
                    time
                    title
                    conditions
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 5) {
                time
                title
            }
        }
    }

    private var tint: Color {
        calendars.first { $0.id == trip.subscriptionId }.map { EvCalendarColor($0).tint } ?? .mint
    }

    private var badge: some View {
        Text("\(chain.index + 1)")
            .font(.system(size: 14, weight: .bold)).foregroundStyle(expanded ? Color.white : .black)
            .frame(width: 24, height: 24)
            .background(expanded ? Color.blue : tint, in: Circle())
            .accessibilityLabel(chain.position)
    }

    // The original label owns the row height even when a preview adds a low-battery warning.
    private var battery: some View {
        TimelineLevel(point: point, minimum: minimum)
            .frame(maxWidth: .infinity, alignment: .leading)
            .opacity(preview == nil ? 1 : 0)
            .overlay(alignment: .leading) {
                if let preview {
                    TimelineLevel(point: preview, minimum: minimum, isPreview: true)
                        .lineLimit(1).minimumScaleFactor(0.8)
                        .foregroundStyle((preview.afterPct ?? 100) < minimum ? Color.red : Color.primary)
                }
            }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 0) {
            Button(action: toggle) {
                HStack(alignment: .top, spacing: 8) {
                    if chain.linked { badge }
                    VStack(alignment: .leading, spacing: 5) {
                        tripHeading
                        battery
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(expanded ? .isSelected : [])
            .accessibilityHint(expanded ? "Hide trip details" : "Show trip details")
            EvTripActionMenu(trip: trip, previousTripTitle: previous, onToggleExcluded: exclude,
                             onToggleCombined: combine, onIgnorePlace: { ignoring = true })
        }
    }
}

struct TimelineOutingCard: View {
    @Environment(\.tripWeather) private var weather
    let points: [EvTimeline.Point]
    let editor: EvTripsModel
    let minimum: Double
    let simulation: EvSimulationModel
    let selected: String?
    let stops: [EvTransientMapStop]
    let toggle: (String) -> Void
    let openMap: (String) -> Void

    private func preview(_ point: EvTimeline.Point) -> EvTimeline.Point? {
        simulation.candidate?.timeline?.points.first {
            $0.tripId == point.tripId && ($0.beforePct != point.beforePct || $0.afterPct != point.afterPct)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(points, id: \.key) { point in
                if let trip = editor.trips.first(where: { $0.id == point.tripId }) {
                    SmartShiftTripCard(trip: trip, editor: editor, point: point,
                                       minimum: minimum, preview: preview(point),
                                       expanded: selected == point.key,
                                       chain: TimelineTripChain(trip: trip, ordered: editor.trips),
                                       first: point.key == points.first?.key, last: point.key == points.last?.key,
                                       toggle: { toggle(point.key) })
                        .id(point.key)
                }
            }
            if let point = points.first(where: { $0.key == selected }),
               let trip = editor.trips.first(where: { $0.id == point.tripId }) {
                let last = points.last ?? point
                destination(trip, point: point)
                    .padding(.bottom, 12)
                    .transition(.opacity)
                    .gaugeMark(last.key, (preview(last) ?? last).afterPct, tail: true)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 12)
        .clipped()
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
    }

    private func destination(_ trip: EvTripForecast, point: EvTimeline.Point) -> some View {
        let chain = TimelineTripChain(trip: trip, ordered: editor.trips)
        return VStack(alignment: .leading, spacing: 6) {
            if let chance = weather[trip.stableKey]?.visiblePrecipitationChance {
                Text("\(chance.formatted(.percent)) chance of precipitation")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if stops.contains(where: { $0.id == trip.stableKey }),
               let distance = chain.distance(returnsHome: point.endpoint == .home) {
                Text(distance).font(.caption)
            }
            if point.endpoint != .unknown, let time = point.endAt.flatMap(EvTimeline.instant) {
                Text("\(point.endpoint == .home ? "Back home" : "At this stop") · \(time, style: .time)")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if let stop = stops.first(where: { $0.id == trip.stableKey }) {
                if let name = stop.applePlaceName, name != trip.displayTitle {
                    Label(name, systemImage: "mappin").font(.caption)
                }
                RoundedRectangle(cornerRadius: 10).fill(.quaternary)
                    .frame(height: 190)
                    .anchorPreference(key: TimelineMapSlot.self, value: .bounds) { bounds in
                        TimelineMapSlot(key: trip.stableKey, bounds: bounds, select: { stop in
                            guard stop.id != trip.id else { return }
                            if let target = points.first(where: { $0.tripId == stop.id }) {
                                toggle(target.key)
                            } else {
                                openMap(stop.stableKey)
                            }
                        }, open: { openMap(trip.stableKey) })
                    }
            } else {
                Text("No map available for this trip.").font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}

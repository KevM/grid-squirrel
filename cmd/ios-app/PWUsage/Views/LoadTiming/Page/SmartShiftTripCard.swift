import MapKit
import PWUsageCore
import SwiftUI

struct SmartShiftTripCard: View {
    let trip: EvTripForecast
    let editor: EvTripsModel
    let point: EvTimeline.Point
    let level: TimelineLevel
    let expanded: Bool
    let stop: EvTransientMapStop?
    let toggle: () -> Void
    let openMap: () -> Void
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
                .gaugeMark(point.key, point.afterPct)
                .contextMenu { actions }
                .simultaneousGesture(DragGesture(minimumDistance: 26).onEnded { value in
                    if Self.isSwipe(value.translation) { actionsVisible = value.translation.width < 0 }
                })
            if actionsVisible {
                VStack(alignment: .leading, spacing: 8) { actions }
                    .buttonStyle(.bordered).font(.caption)
            }
            if expanded { destination.gaugeMark(point.key, point.afterPct, tail: true) }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(12)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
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
        editor.toggleCombined(trip)
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 0) {
            Button(action: toggle) {
                VStack(alignment: .leading, spacing: 5) {
                    if trip.chainedFromPrevious, let previous {
                        Label("Direct from \(previous)", systemImage: "arrow.turn.down.right")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    HStack {
                        EvCalendarMarker(subscriptionID: trip.subscriptionId)
                        if let start = EvTimeline.instant(trip.startAt) {
                            Text(start, style: .time).font(.caption).foregroundStyle(.secondary)
                        }
                        Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.caption2)
                    }
                    Text(trip.displayTitle).font(.subheadline.bold()).multilineTextAlignment(.leading)
                    level
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            EvTripActionMenu(trip: trip, previousTripTitle: previous, onToggleExcluded: exclude,
                             onToggleCombined: combine, onIgnorePlace: { ignoring = true })
        }
    }

    private var destination: some View {
        VStack(alignment: .leading, spacing: 6) {
            if point.endpoint != .unknown, let time = point.endAt.flatMap(EvTimeline.instant) {
                Text("\(point.endpoint == .home ? "Back home" : "At this stop") · \(time, style: .time)")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if let stop {
                Button(action: openMap) {
                    Map(interactionModes: []) {
                        Marker(stop.title, coordinate: SmartShiftTripPins.coordinate(stop.latitude, stop.longitude))
                    }
                    .allowsHitTesting(false)
                    .frame(height: 190)
                    .overlay(alignment: .topLeading) {
                        if let miles = trip.distanceMiles {
                            Text("\(miles.formatted(.number.precision(.fractionLength(0 ... 1)))) mi")
                                .font(.caption.bold()).padding(7).background(.regularMaterial, in: Capsule())
                                .padding(8)
                        }
                    }
                    .overlay(alignment: .topTrailing) {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .padding(9).background(.regularMaterial, in: Circle()).padding(8)
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                }
                .buttonStyle(.plain).accessibilityLabel("Show \(trip.displayTitle) on the map")
            } else {
                Text("No map available for this trip.").font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}

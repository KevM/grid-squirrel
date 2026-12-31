import PWUsageCore
import SwiftUI

struct SmartShiftTripCard: View {
    let trip: EvTripForecast
    let editor: EvTripsModel
    let point: EvTimeline.Point
    let level: TimelineLevel
    let expanded: Bool
    let stops: [EvTransientMapStop]
    let chain: TimelineTripChain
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

    private var time: some View {
        HStack {
            EvCalendarMarker(subscriptionID: trip.subscriptionId)
            if let start = EvTimeline.instant(trip.startAt) {
                Text(start, style: .time).font(.caption).foregroundStyle(.secondary)
            }
            Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.caption2)
        }
    }

    @ViewBuilder private var position: some View {
        if chain.linked {
            Label(chain.position, systemImage: "link")
                .font(.caption.weight(.semibold)).foregroundStyle(Color.emphasis)
                .padding(.horizontal, 7).padding(.vertical, 3)
                .background(Color.emphasis.opacity(0.1), in: Capsule())
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 0) {
            Button(action: toggle) {
                VStack(alignment: .leading, spacing: 5) {
                    ViewThatFits(in: .horizontal) {
                        HStack { time; position }.fixedSize(horizontal: true, vertical: false)
                        VStack(alignment: .leading, spacing: 4) { time; position }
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
            if chain.index > 0 {
                Text("Direct from \(chain.trips[chain.index - 1].displayTitle)").font(.caption)
            }
            if chain.index + 1 < chain.trips.count {
                Text("Next stop · \(chain.trips[chain.index + 1].displayTitle)").font(.caption)
            }
            if stops.contains(where: { $0.id == trip.stableKey }),
               let distance = chain.distance(returnsHome: point.endpoint == .home) {
                Text(distance).font(.caption)
            }
            if point.endpoint != .unknown, let time = point.endAt.flatMap(EvTimeline.instant) {
                Text("\(point.endpoint == .home ? "Back home" : "At this stop") · \(time, style: .time)")
                    .font(.caption).foregroundStyle(.secondary)
            }
            SmartShiftStopMap(chain: chain, stops: stops, openMap: openMap)
        }
    }
}

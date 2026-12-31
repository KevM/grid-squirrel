import PWUsageCore
import SwiftUI

/// The card owns its layout. Only the expanded stop supplies a location for the timeline's map.
struct TimelineMapSlot: PreferenceKey {
    let key: String
    let bounds: Anchor<CGRect>
    let select: (EvTripForecast) -> Void
    let open: () -> Void

    static var defaultValue: TimelineMapSlot? { nil }

    static func reduce(value: inout TimelineMapSlot?, nextValue: () -> TimelineMapSlot?) {
        value = nextValue() ?? value
    }
}

extension View {
    func timelineMap(editor: EvTripsModel, stops: [EvTransientMapStop]) -> some View {
        overlayPreferenceValue(TimelineMapSlot.self) { slot in
            TimelineMapHost(slot: slot, trips: editor.trips, stops: stops, routes: editor.routes)
        }
    }
}

private struct TimelineMapHost: View {
    let slot: TimelineMapSlot?
    let trips: [EvTripForecast]
    let stops: [EvTransientMapStop]
    let routes: EvTripRoutes
    @State private var lastKey: String?
    @State private var lastFrame = CGRect.zero

    var body: some View {
        GeometryReader { proxy in
            let frame = slot.map { proxy[$0.bounds] } ?? lastFrame
            // Reveal the map with the card without resizing MapKit or flying it between rows.
            ZStack {
                if let lastKey, let trip = trips.first(where: { $0.stableKey == (slot?.key ?? lastKey) }),
                   let stop = stops.first(where: { $0.id == trip.stableKey }) {
                    SmartShiftStopMap(chain: TimelineTripChain(trip: trip, ordered: trips), stops: stops,
                                      stop: stop, active: slot != nil, routes: routes,
                                      selectStop: { slot?.select($0) },
                                      openMap: { slot?.open() })
                } else if slot != nil {
                    ProgressView().accessibilityLabel("Loading map")
                }
            }
            .frame(width: frame.width, height: frame.height)
            .transaction { $0.animation = nil }
            .frame(height: slot == nil ? 0 : frame.height, alignment: .top)
            .clipped()
            .opacity(slot == nil ? 0 : 1)
            .animation(nil) { $0.offset(x: frame.minX, y: frame.minY) }
            .allowsHitTesting(slot != nil)
            .accessibilityHidden(slot == nil)
            Color.clear.allowsHitTesting(false)
                .onChange(of: frame, initial: true) { if slot != nil { lastFrame = frame } }
                .task(id: slot?.key) {
                    guard let key = slot?.key else { return }
                    // Let the details lay out before paying MapKit's first-use cost.
                    if lastKey == nil { await Task.yield() }
                    if !Task.isCancelled { lastKey = key }
                }
        }
    }
}

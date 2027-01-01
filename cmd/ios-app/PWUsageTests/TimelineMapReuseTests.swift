#if DEBUG
    import Foundation
    import MapKit
    @testable import PWUsage
    import PWUsageCore
    import SwiftUI
    import Testing

    @MainActor
    struct TimelineMapReuseTests {
        @Observable final class Selection {
            var key: String?
        }

        private struct Cards: View {
            let selection: Selection
            let ready = TimelineExample.busy.ready
            let stops = TimelineExample.trips.map { trip in
                EvTransientMapStop(eventUidHash: trip.eventUidHash, vehicleJobId: trip.vehicleJobId,
                                   date: trip.date, title: trip.displayTitle, latitude: 43 + Double(trip.id) / 100,
                                   longitude: -87)
            }

            var body: some View {
                VStack {
                    ForEach([0, 3], id: \.self) { id in
                        let points = ready.wire.points.filter { $0.tripId == id }
                        TimelineOutingCard(points: points, editor: ready.editor, minimum: 10,
                                           simulation: EvSimulationModel(), selected: selection.key,
                                           stops: stops, toggle: { _ in }, openMap: { _ in })
                    }
                }
                .timelineMap(editor: ready.editor, stops: stops)
            }
        }

        private func map(in view: UIView) -> MKMapView? {
            if let map = view as? MKMapView { return map }
            return view.subviews.lazy.compactMap { map(in: $0) }.first
        }

        @Test func expandedChainFitsTheLoadedRoadAndReusesIt() async throws {
            let trips = TimelineExample.trips
            let chain = TimelineTripChain(trip: trips[1], ordered: trips)
            let stops = Cards(selection: Selection()).stops
            let stop = try #require(stops.first { $0.id == trips[1].stableKey })
            let legs = TimelineTripChain.legs(chain.pins(in: stops))
            let leg = try #require(legs.first)
            var requests: [EvRouteLeg] = []
            let routes = EvTripRoutes { drive in
                requests.append(drive)
                let path = [CLLocationCoordinate2D(latitude: drive.fromLatitude, longitude: drive.fromLongitude),
                            CLLocationCoordinate2D(latitude: 43.015, longitude: -86.90),
                            CLLocationCoordinate2D(latitude: drive.toLatitude, longitude: drive.toLongitude)]
                return (MKPolyline(coordinates: path, count: path.count), 600)
            }
            let view = SmartShiftStopMap(chain: chain, stops: stops, stop: stop, active: true, routes: routes,
                                         selectStop: { _ in }, openMap: {})
                .frame(width: 280, height: 190)
            let host = UIHostingController(rootView: view)
            let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = host
            window.isHidden = false
            defer { window.isHidden = true; window.rootViewController = nil }
            window.layoutIfNeeded()
            try await eventually { routes.lines[leg] != nil }
            let mapView = try #require(map(in: host.view))
            try await eventually { abs(mapView.centerCoordinate.longitude + 86.95) < 0.002 }
            await routes.load(legs)
            #expect(requests == [leg])
        }

        @Test(arguments: [false, true])
        func reusesMapAcrossCollapseAndDifferentDestinations(reduceMotion: Bool) async throws {
            let selection = Selection()
            func tap(_ key: String) {
                let motion = SmartShiftTimeline.disclosureMotion(from: selection.key, tapping: key,
                                                                 reduceMotion: reduceMotion)
                #expect((motion == nil) == reduceMotion)
                withAnimation(motion) { selection.key = selection.key == key ? nil : key }
            }
            let cards = Cards(selection: selection)
            let host = UIHostingController(rootView: cards)
            let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = host
            window.isHidden = false
            defer {
                window.isHidden = true
                window.rootViewController = nil
            }
            window.layoutIfNeeded()
            #expect(map(in: host.view) == nil)
            tap("trip-0")
            try await eventually { map(in: host.view) != nil }
            let first = try #require(map(in: host.view))
            try await eventually { abs(first.centerCoordinate.latitude - 43) < 0.001 }
            let point = first.convert(CGPoint(x: 50, y: 50), to: window)
            try await eventually { window.hitTest(point, with: nil)?.isDescendant(of: first) == true }
            tap("trip-0")
            try await eventually { window.hitTest(point, with: nil)?.isDescendant(of: first) != true }
            #expect(map(in: host.view) === first)
            tap("trip-3")
            try await eventually { abs(first.centerCoordinate.latitude - 43.03) < 0.001 }
            #expect(map(in: host.view) === first)
            try await eventually { abs(first.bounds.height - 190) < 1 }
        }
    }
#endif

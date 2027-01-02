import MapKit
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing

@MainActor
struct WeekMapIntegrationTests {
    let day = "2026-12-31"

    #if DEBUG
        @Test func fourDrivesFitInTheDefaultMapPanel() throws {
            let titles = ["Lunch break", "Community Software Meetup"]
            let trips = titles.enumerated().map { index, title in
                EvTripForecast(id: index, subscriptionId: "mine", vehicleJobId: "car", eventUidHash: String(index),
                               date: day, startAt: "\(day)T1\(index):00:00Z", endAt: "\(day)T1\(index):30:00Z",
                               displayTitle: title, distanceMiles: 45.3, estimatedWallKwh: 12,
                               chainedFromPrevious: false, excluded: false)
            }
            let now = try #require(EvTimeline.instant(day + "T06:00:00Z"))
            let data = SmartShiftWeek(now: now, zone: .gmt, trips: trips, map: weekMap(trips, now: now), day: day)
            let itinerary = WeekItinerary(week: data, day: day, selected: nil)
            #expect(itinerary.drives.count == 4)
            let lines = Dictionary(uniqueKeysWithValues: itinerary.requests.map { ($0, MKPolyline()) })
            let panel = WeekTripPanel(size: .constant(.card), available: 670) {
                WeekTripCards(ready: TimelineExample.busy.ready, data: data, itinerary: itinerary, lines: lines,
                              loading: false, day: day, selected: .constant(nil), size: .card, showTrips: {})
            }
            let host = UIHostingController(rootView: panel.dynamicTypeSize(.large))
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 378, height: 600))
            window.rootViewController = host
            window.isHidden = false
            defer { window.isHidden = true }
            host.view.frame = window.bounds
            host.view.layoutIfNeeded()
            let list = try #require(driveScroll(in: host.view))
            #expect(list.contentSize.height > 170)
            #expect(list.contentSize.height <= list.bounds.height + 1)
        }

        private func driveScroll(in view: UIView) -> UIScrollView? {
            if let scroll = view as? UIScrollView, scroll.alwaysBounceHorizontal == false,
               scroll.contentSize.width <= scroll.bounds.width + 1, scroll.contentSize.height > 0 { return scroll }
            for child in view.subviews {
                if let scroll = driveScroll(in: child) { return scroll }
            }
            return nil
        }

        private func weekMap(_ trips: [EvTripForecast], now: Date) -> EvMapStops {
            let stops = trips.map { trip in
                EvTransientMapStop(eventUidHash: trip.eventUidHash, vehicleJobId: "car", date: day,
                                   title: trip.displayTitle, latitude: 43.75, longitude: -87.71)
            }
            return EvMapStops(home: .init(latitude: 43.5, longitude: -87.7), stops: stops,
                              fetchedAt: now, plannedKeys: [])
        }
    #endif

    @Test func overlappingRoadsHaveSeparateOpposingArrows() throws {
        let start = CLLocationCoordinate2D(latitude: 43, longitude: -88)
        let end = CLLocationCoordinate2D(latitude: 43, longitude: -87)
        let outward = try #require(DriveMarker(line: MKPolyline(coordinates: [start, start, end], count: 3)))
        let back = try #require(DriveMarker(line: MKPolyline(coordinates: [end, start], count: 2)))
        #expect(outward.coordinate.longitude < back.coordinate.longitude)
        #expect(abs(outward.degrees - back.degrees) == 180)
        #expect(DriveMarker(line: MKPolyline()) == nil)
    }
}

import MapKit
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing

@MainActor
struct WeekItineraryTests {
    let day = "2026-12-31"

    private func week(missing: Int? = nil) throws -> SmartShiftWeek {
        let now = try #require(EvTimeline.instant("2026-12-31T06:00:00Z"))
        let trips = (1 ... 3).map { index in
            EvTripForecast(id: index, subscriptionId: "mine", vehicleJobId: "car", eventUidHash: String(index),
                           date: day, startAt: "\(day)T1\(index):00:00Z", endAt: "\(day)T1\(index):30:00Z",
                           displayTitle: "Trip \(index)", distanceMiles: 10, estimatedWallKwh: 4,
                           chainedFromPrevious: index == 2, excluded: false)
        }
        let stops = trips.filter { $0.id != missing }.map { trip in
            EvTransientMapStop(eventUidHash: trip.eventUidHash, vehicleJobId: "car", date: day,
                               title: trip.displayTitle, latitude: trip.id == 2 ? 43.752 : 43.75, longitude: -87.71)
        }
        let map = EvMapStops(home: .init(latitude: 43.5, longitude: -87.7), stops: stops,
                             fetchedAt: now, plannedKeys: [])
        return SmartShiftWeek(now: now, zone: .gmt, trips: trips, map: map, day: nil)
    }

    @Test func numberDrivesAcrossOutingsWithoutRepeatingRouteRequests() throws {
        let data = try week()
        try #require(data.trips.count == 3)
        #expect(WeekItinerary(week: data, day: nil, selected: nil).requests.isEmpty)
        let itinerary = WeekItinerary(week: data, day: day, selected: nil)
        #expect(itinerary.drives.map(\.id) == [1, 2, 3, 4, 5])
        #expect(itinerary.drives.map(\.title) == ["Home → Trip 1", "Trip 1 → Trip 2", "Trip 2 → Home",
                                                  "Home → Trip 3", "Trip 3 → Home"])
        #expect(itinerary.requests.count == 4)
        #expect(itinerary.summary(points: []) == "5 drives · 30 mi")
        for key in data.keys.prefix(2) {
            let focused = WeekItinerary(week: data, day: day, selected: key)
            #expect(focused.drives.filter(\.highlighted).map(\.id) == [1, 2, 3])
            try #require(data.trips.count == 3)
            #expect(WeekItinerary(week: data, day: nil, selected: key).drives.map(\.id) == [1, 2, 3])
        }
    }

    @Test("Panel snaps in both directions and stays in bounds", arguments: [false, true])
    func panel(accessible: Bool) {
        let compact = WeekPanelSize.compact
        let card = WeekPanelSize.card
        let details = WeekPanelSize.details
        for height: CGFloat in [230, 600, 850] {
            let middle = card.height(available: height, accessible: accessible)
            let low = compact.height(available: height, accessible: accessible)
            let high = details.height(available: height, accessible: accessible)
            #expect(low < middle && middle < high && high <= height)
            #expect(compact.snap(translation: low - middle, available: height, accessible: accessible) == card)
            #expect(details.snap(translation: high - middle, available: height, accessible: accessible) == card)
            #expect(card.snap(translation: 900, available: height, accessible: accessible) == compact)
            #expect(card.snap(translation: -900, available: height, accessible: accessible) == details)
        }
    }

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

    @Test func missingCoordinateNeverCreatesAShortcut() throws {
        let itinerary = try WeekItinerary(week: week(missing: 2), day: day, selected: nil)
        #expect(itinerary.drives.filter { $0.leg == nil }.map(\.id) == [2, 3])
        #expect(itinerary.drives.last?.id == 5)
    }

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

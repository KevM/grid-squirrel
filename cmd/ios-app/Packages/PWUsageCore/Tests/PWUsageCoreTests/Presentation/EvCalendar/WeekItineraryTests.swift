import Foundation
import PWUsageCore
@testable import PWUsagePresentation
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

    @Test func missingCoordinateNeverCreatesAShortcut() throws {
        let itinerary = try WeekItinerary(week: week(missing: 2), day: day, selected: nil)
        #expect(itinerary.drives.filter { $0.leg == nil }.map(\.id) == [2, 3])
        #expect(itinerary.drives.last?.id == 5)
    }

    @Test("Only the focused outing contributes route corners, with room left for the panel")
    func mapFit() throws {
        let data = try week()
        let key = try #require(data.keys.first)
        let itinerary = WeekItinerary(week: data, day: day, selected: key)
        let detour = EvLatLng(latitude: 44, longitude: -88)
        let viewport = CGSize(width: 800, height: 700)
        var requested: [EvRouteLeg] = []
        let fit = WeekMapFit(week: data, itinerary: itinerary, day: day, selected: key,
                             refits: 0, wide: false, viewport: viewport, inset: 210) { leg in
            requested.append(leg)
            return [detour]
        }
        #expect(requested == itinerary.drives.filter(\.highlighted).compactMap(\.leg))
        #expect(fit.size == CGSize(width: 800, height: 490))
        let region = try #require(fit.region)
        #expect(abs(region.center.latitude - detour.latitude) <= region.latitudeDelta / 2)
        let wide = WeekMapFit(week: data, itinerary: itinerary, day: day, selected: key,
                              refits: 1, wide: true, viewport: viewport, inset: 210) { _ in [] }
        #expect(wide.size == CGSize(width: 590, height: 700))
        #expect(fit.key != wide.key)
    }

    @Test("A selection without a mapped stop leaves the camera in place")
    func missingSelection() throws {
        let data = try week(missing: 3)
        let key = try #require(data.keys.last)
        let itinerary = WeekItinerary(week: data, day: day, selected: key)
        let fit = WeekMapFit(week: data, itinerary: itinerary, day: day, selected: key,
                             refits: 0, wide: true, viewport: .zero, inset: 0) { _ in [] }
        #expect(fit.region == nil)
    }

    @Test("Accessibility adjustments stop at both ends")
    func adjustment() {
        #expect(WeekPanelSize.compact.increased == .card)
        #expect(WeekPanelSize.card.increased == .details)
        #expect(WeekPanelSize.details.increased == .details)
        #expect(WeekPanelSize.details.decreased == .card)
        #expect(WeekPanelSize.card.decreased == .compact)
        #expect(WeekPanelSize.compact.decreased == .compact)
    }
}

import MapKit
@testable import PWUsage
import PWUsageCore
import Testing

struct SmartShiftTimelineTests {
    @Test func oneSelection() {
        var state = SmartShiftTimelineState()
        state.select("trip")
        state.select("charge")
        #expect(state.selected == "charge")
        state.fold("today", keys: ["charge"])
        #expect(state.selected == nil)
        #expect(state.folded.contains("today"))
        state.select("trip")
        state.reconcile(keys: ["new"])
        #expect(state.selected == nil)
    }

    @Test func gauge() {
        #expect(SmartShiftGauge.tone(19, floor: 20) == .low)
        #expect(SmartShiftGauge.tone(20, floor: 20) == .near)
        #expect(SmartShiftGauge.tone(25, floor: 20) == .near)
        #expect(SmartShiftGauge.tone(26, floor: 20) == .normal)
        #expect(SmartShiftGauge.position(0, width: 70) == 5)
        #expect(SmartShiftGauge.position(25, width: 70) == 20)
        #expect(SmartShiftGauge.position(120, width: 70) == 65)
    }

    @MainActor @Test func swipeLeavesScrollingAlone() {
        #expect(SmartShiftTripCard.isSwipe(.init(width: -75, height: 9)))
        #expect(!SmartShiftTripCard.isSwipe(.init(width: -40, height: 70)))
        #expect(!SmartShiftTripCard.isSwipe(.init(width: 20, height: 5)))
    }
}

@MainActor
struct TimelineTripChainTests {
    private func trip(_ id: Int, linked: Bool = false, car: String = "car", excluded: Bool = false) -> EvTripForecast {
        .init(id: id, subscriptionId: "calendar", vehicleJobId: car, eventUidHash: String(id), date: "2026-12-31",
              startAt: "2026-12-31T1\(id):00Z", endAt: "2026-12-31T1\(id):30Z", displayTitle: String(id),
              distanceMiles: 26.7, estimatedWallKwh: 10, chainedFromPrevious: linked, excluded: excluded)
    }

    private func stop(_ id: Int, latitude: Double) -> EvTransientMapStop {
        .init(eventUidHash: String(id), vehicleJobId: "car", date: "2026-12-31", title: String(id),
              latitude: latitude, longitude: -87.71)
    }

    @Test func eitherCardShowsTheSameOuting() throws {
        let first = trip(1)
        let second = trip(4, linked: true)
        let ordered = [first, trip(2, car: "other"), trip(3, excluded: true), second, trip(5)]
        let outbound = TimelineTripChain(trip: first, ordered: ordered)
        let returning = TimelineTripChain(trip: second, ordered: ordered)
        #expect(outbound.trips.map(\.id) == [1, 4])
        #expect(outbound.trips == returning.trips)
        #expect(outbound.position == "Stop 1 of 2")
        #expect(returning.position == "Stop 2 of 2")
        #expect(returning.distance(returnsHome: true)?.contains("including the drive home") == true)
        let pins = returning.pins(in: [stop(1, latitude: 43.750), stop(4, latitude: 43.752)])
        #expect(pins.count == 2)
        let region = try #require(SmartShiftStopMap.region(pins))
        #expect(region.span.latitudeDelta > 0.014)
        #expect(region.span.latitudeDelta < 0.02)
        let markers = SmartShiftStopMap.markers(pins, in: region)
        #expect(markers.count == 1)
        #expect(markers.first?.visits.map(\.number) == [1, 2])
        let far = returning.pins(in: [stop(1, latitude: 43.75), stop(4, latitude: 43.81)])
        let wide = try #require(SmartShiftStopMap.region(far))
        #expect(wide.span.latitudeDelta > 0.06)
        #expect(SmartShiftStopMap.markers(far, in: wide).count == 2)
    }

    @Test func proximityAloneNeverCreatesALink() throws {
        let first = trip(1)
        let second = trip(2)
        let stops = [stop(1, latitude: 43.750), stop(2, latitude: 43.7501)]
        let solo = TimelineTripChain(trip: first, ordered: [first, second])
        #expect(!solo.linked)
        let region = try #require(SmartShiftStopMap.region(solo.pins(in: stops)))
        #expect(region.span.latitudeDelta > 0.014)
        let grouped = TimelineTripChain(trip: first, ordered: [first, trip(2, linked: true)])
        let pins = grouped.pins(in: stops)
        #expect(pins.count == 1)
        #expect(pins.first?.visits.map(\.number) == [1, 2])
        #expect(grouped.pins(in: [stops[1]]).first?.visits.first?.number == 2)
    }
}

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

    @Test func batteryChanges() {
        let drive = TimelineLevel.Change(before: 68, after: 62)
        #expect(drive.symbol == "arrow.down")
        #expect(drive.spoken == "Down 6 percent")
        let charge = TimelineLevel.Change(before: 62, after: 63.1)
        #expect(charge.symbol == "arrow.up")
        #expect(charge.spoken == "Up 1 percent")
        let steady = TimelineLevel.Change(before: 50, after: 49.9)
        #expect(steady.symbol == "equal")
        #expect(steady.spoken == "No change")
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

    @MainActor @Test func leaveByUsesOnlyTheCurrentDriveAndRoundsEarlier() {
        let start = Date(timeIntervalSince1970: 3600)
        func leave(_ seconds: Double, linked: Bool, travel: Double? = nil) -> TimeInterval? {
            TripEventSummary.leaveBy(start: start, departure: start.addingTimeInterval(-seconds),
                                     chained: linked, travelTime: travel)?.timeIntervalSince1970
        }
        #expect(leave(600, linked: false) == 2700)
        #expect(leave(601, linked: false) == 2640)
        #expect(leave(0, linked: false) == nil)
        #expect(leave(7200, linked: false) == -3900)
        #expect(leave(7200, linked: true) == nil)
        #expect(leave(7200, linked: true, travel: 900) == 2400)
    }

    @Test func eitherCardShowsTheSameOuting() throws {
        let first = trip(1)
        let second = trip(4, linked: true)
        let ordered = [first, trip(2, car: "other"), trip(3, excluded: true), second, trip(5)]
        let outbound = TimelineTripChain(trip: first, ordered: ordered)
        let returning = TimelineTripChain(trip: second, ordered: ordered)
        #expect(outbound.trips.map(\.id) == [1, 4])
        #expect(outbound.trips == returning.trips)
        let places = [stop(1, latitude: 43.750), stop(4, latitude: 43.752)]
        #expect(outbound.incomingLeg(in: places) == nil)
        #expect(returning.incomingLeg(in: places)?.fromLatitude == 43.750)
        #expect(returning.incomingLeg(in: [places[1]]) == nil)
        #expect(outbound.position == "Stop 1 of 2")
        #expect(returning.position == "Stop 2 of 2")
        #expect(returning.distance(returnsHome: true)?.contains("including the drive home") == true)
        let pins = returning.pins(in: [stop(1, latitude: 43.750), stop(4, latitude: 43.752)])
        #expect(pins.count == 2)
        let region = try #require(SmartShiftStopMap.region(pins))
        #expect(region.span.latitudeDelta > 0.014)
        #expect(region.span.latitudeDelta < 0.02)
        let far = returning.pins(in: [stop(1, latitude: 43.75), stop(4, latitude: 43.81)])
        let wide = try #require(SmartShiftStopMap.region(far))
        #expect(wide.span.latitudeDelta > 0.06)
        #expect(far.count == 2)
    }

    @Test func chainedRouteFitsDetoursAndNeverBridgesMissingStops() throws {
        let trips = [trip(1), trip(2, linked: true), trip(3, linked: true)]
        let chain = TimelineTripChain(trip: trips[1], ordered: trips)
        let ends = [stop(1, latitude: 43.750), stop(3, latitude: 43.752)]
        #expect(TimelineTripChain.legs(chain.pins(in: ends)).isEmpty)
        let pins = chain.pins(in: ends + [stop(2, latitude: 43.751)])
        let legs = TimelineTripChain.legs(pins)
        #expect(legs == [EvRouteLeg(from: pins[0].location, to: pins[1].location),
                         EvRouteLeg(from: pins[1].location, to: pins[2].location)])
        let bend = CLLocationCoordinate2D(latitude: 43.76, longitude: -87.65)
        let points = [CLLocationCoordinate2D(latitude: 43.750, longitude: -87.71), bend,
                      CLLocationCoordinate2D(latitude: 43.751, longitude: -87.71)]
        let line = MKPolyline(coordinates: points, count: points.count)
        let fitted = try #require(SmartShiftStopMap.region(pins, lines: [line]))
        #expect(abs(fitted.center.longitude - bend.longitude) < fitted.span.longitudeDelta / 2)
        #expect(abs(fitted.center.latitude - bend.latitude) < fitted.span.latitudeDelta / 2)
        let samePlace = chain.pins(in: ends + [stop(2, latitude: 43.750)])
        #expect(TimelineTripChain.legs(samePlace).count == 1)
    }

    @Test func nearbyStopsSpreadOutFromTheirAddresses() {
        let anchors = [CGPoint(x: 110, y: 100), CGPoint(x: 125, y: 90)]
        let size = CGSize(width: 260, height: 190)
        let layout = StopPinLayout(anchors: anchors, widths: [32, 32], size: size)
        #expect(layout.centers[0].x < anchors[0].x)
        #expect(layout.centers[1].x > anchors[1].x)
        #expect(layout.centers[1].x - layout.centers[0].x > 36)
        let far = [CGPoint(x: 60, y: 90), CGPoint(x: 190, y: 90)]
        #expect(StopPinLayout(anchors: far, widths: [32, 32], size: size).centers == far)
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
        #expect(pins.count == 2)
        let shared = grouped.pins(in: [stops[0], stop(2, latitude: 43.750)])
        #expect(shared.count == 1)
        #expect(shared.first?.visits.map(\.number) == [1, 2])
        #expect(grouped.pins(in: [stops[1]]).first?.visits.first?.number == 2)
    }
}

#if DEBUG
    @MainActor
    struct TimelineDaySectionTests {
        @Test func noDrivingIsDistinctFromUnavailableOrOtherDriving() throws {
            let plan = TimelineExample.covered.ready.request.plan
            let wire = EvTimeline.demo(plan: plan, trips: [], efficiency: 0.8, zone: .gmt,
                                       now: TimelineExample.now.addingTimeInterval(6 * 3600))
            let days = try #require(wire.outlook)
            #expect(SmartShiftTimeline.hasNoDriving(days))
            #expect(!SmartShiftTimeline.hasNoDriving([]))
            #expect(!SmartShiftTimeline.hasNoDriving(TimelineExample.busy.ready.days))
        }

        @Test func todayAndSharedDrivingRemainWithoutEmptyFutureDays() throws {
            let plan = TimelineExample.covered.ready.request.plan
            let now = TimelineExample.now.addingTimeInterval(6 * 3600)
            let wire = EvTimeline.demo(plan: plan, trips: [], efficiency: 0.8, zone: .gmt, now: now,
                                       sharedDrive: (now.addingTimeInterval(48 * 3600), 6))
            let days = try #require(wire.outlook)
            let visible = TimelineDaySection.visible(days) { $0.events.map(ChargeRow.event) }
            #expect(days.count == 3)
            #expect(!SmartShiftTimeline.hasNoDriving(days))
            #expect(visible.map(\.id) == [days[0].id, days[2].id])
            #expect(visible.map(\.compact) == [true, true])
            #expect(visible.last?.day.end == 62)
        }

        @Test func chargesAndUndoKeepOtherwiseEmptyDaysExpandable() throws {
            let plan = TimelineExample.busy.ready.request.plan
            let wire = EvTimeline.demo(plan: plan, trips: [], efficiency: 0.8, zone: .gmt,
                                       now: TimelineExample.now.addingTimeInterval(6 * 3600))
            let days = try #require(wire.outlook)
            let charge = try #require(days.first?.events.first)
            let visible = TimelineDaySection.visible(days) { day in
                day.id == days.last?.id ? [.skipped(charge)] : day.events.map(ChargeRow.event)
            }
            #expect(visible.count == 3)
            #expect(visible.allSatisfy { !$0.compact })
        }
    }
#endif

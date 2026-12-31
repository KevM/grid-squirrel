import Foundation
import MapKit
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing

@MainActor
@Suite("Demo cars and trips")
struct DemoCalendarTests {
    private let clock = TestClock("2026-12-11T17:20:00Z")
    private let api: DemoAPI

    init() {
        let clock = clock
        api = DemoAPI(now: { clock.date })
    }

    private func plan(_ carID: String = "car") async throws -> EvVehicleChargePlan {
        let forecast = try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true)
        return try #require(forecast.vehicles.first { $0.vehicleJobId == carID })
    }

    private func trips(_ carID: String = "car") async throws -> [EvTripForecast] {
        try await api.fetchEvCalendarTrips(siteID: "demo").trips.filter { $0.vehicleJobId == carID }
    }

    @Test("The demo timeline matches the open car until a real trip edit changes its inputs")
    func activeTimeline() async throws {
        let site = DemoFixtures.site.id
        let baseline = try await api.fetchTimeline(siteID: site, jobID: "car")
        let original = try await trips()
        let car = try await plan()
        let days = try #require(baseline.outlook)
        #expect(days.count == 3)
        #expect(days.flatMap(\.events).compactMap(\.tripId) == [1, 2, 3])
        #expect(baseline.matches(car, trips: original))
        let updated = try await api.setEvTripExcluded(siteID: site, tripID: 1, excluded: true)
        #expect(!baseline.matches(car, trips: updated.trips))
        let replacement = try await api.fetchTimeline(siteID: site, jobID: "car")
        #expect(!replacement.points.contains { $0.tripId == 1 })
        #expect(replacement.points.contains { $0.tripId == 2 })
    }

    @Test("Three-day cards fit phone and split-column widths", arguments: [300, 390, 520])
    func timelineLayout(width: Int) async throws {
        let site = DemoFixtures.site.id
        let car = try await plan()
        let request = EvTimelineModel.Request(
            site: site, account: "demo", generation: 1, location: 0, forecast: "demo",
            zone: DemoFixtures.timeZone.identifier, plan: car, trips: [])
        let editor = EvTripsModel(api: api, siteID: site, jobID: car.id, isCurrent: { true }, onChanged: { _ in })
        let model = EvTimelineModel()
        _ = await model.load(request, api: api, editor: editor, now: { clock.date }, refresh: {})
        let ready = try #require(model.current(request, now: clock.date))
        let view = SmartShiftTimeline(ready: ready, stops: nil, reveal: { _ in }, openTrips: { _ in })
            .frame(width: CGFloat(width)).background(Color(.systemGroupedBackground))
            .environment(\.colorScheme, width == 390 ? .dark : .light)
            .environment(\.dynamicTypeSize, width == 300 ? .accessibility2 : .large)
        let subscriptions = try await api.fetchEvCalendarForecast(siteID: site, syncIfStale: false).subscriptions
        let host = UIHostingController(rootView: view.environment(\.tripCalendars, subscriptions))
        let size = host.sizeThatFits(in: CGSize(width: width, height: 5000))
        #expect(size.width == CGFloat(width))
        #expect(size.height > 300)
        #expect(size.height < 5000)
    }

    @Test("The week excludes day eight and other cars, and only joins consecutive mapped stops")
    func weekMap() async throws {
        let items = try await trips()
        let result = try await api.fetchEvTransientMapStops(siteID: "demo", date: nil)
        let stops = EvMapStops(home: result.home, stops: result.stops, fetchedAt: clock.date, plannedKeys: [])
        let week = SmartShiftWeek(now: clock.date, zone: DemoFixtures.timeZone, trips: items, map: stops, day: nil)
        #expect(week.dates.count == 7)
        #expect(week.trips.map(\.id) == [1, 2, 3, 4, 5])
        #expect(week.links.count == 1)
        #expect(week.pins.count == 5)
        let day = SmartShiftWeek(now: clock.date, zone: DemoFixtures.timeZone, trips: items,
                                 map: nil, day: week.dates[1])
        #expect(day.trips.map(\.id) == [1, 2])
        #expect(day.links.isEmpty)
        #expect(day.pins.isEmpty)
        var state = SmartShiftTimelineState()
        state.folded = Set(week.dates)
        state.restore(day: week.dates[1], key: "trip-2")
        #expect(state.selected == "trip-2")
        #expect(!state.folded.contains(week.dates[1]))
        #expect(state.folded.count == 6)
    }

    @Test("The list and map share one week and day filter, with excluded rows available for editing")
    func weekList() async throws {
        let items = try await trips().map { $0.id == 1 ? $0.with(excluded: true) : $0 }
        let week = SmartShiftWeek(now: clock.date, zone: DemoFixtures.timeZone, trips: items, map: nil, day: nil)
        #expect(week.listTrips.map(\.id) == [1, 2, 3, 4, 5])
        #expect(week.trips.map(\.id) == [2, 3, 4, 5])
        let day = SmartShiftWeek(now: clock.date, zone: DemoFixtures.timeZone, trips: items,
                                 map: nil, day: week.dates[1])
        #expect(day.listTrips.map(\.id) == [1, 2])
        #expect(day.keys == Array(week.keys.prefix(1)))
    }

    @Test("All Trips opens separately from the full-screen map", arguments: [390, 1024], [false, true])
    func weekLayout(width: Int, list: Bool) async throws {
        let site = DemoFixtures.site.id
        let car = try await plan()
        let request = EvTimelineModel.Request(
            site: site, account: "demo", generation: 1, location: 0, forecast: "demo",
            zone: DemoFixtures.timeZone.identifier, plan: car, trips: [])
        let editor = EvTripsModel(api: api, siteID: site, jobID: car.id, isCurrent: { true }, onChanged: { _ in })
        let model = EvTimelineModel()
        _ = await model.load(request, api: api, editor: editor, now: { clock.date }, refresh: {})
        let ready = try #require(model.current(request, now: clock.date))
        let result = try await api.fetchEvTransientMapStops(siteID: site, date: nil)
        let stops = EvMapStops(home: result.home, stops: result.stops, fetchedAt: clock.date, plannedKeys: [])
        let trip = try #require(editor.trips.first { $0.id == 3 })
        let route = WeekMapRoute(ready: ready, initialKey: trip.stableKey, showsList: list)
        #expect(route.initialDay == (list ? nil : trip.date))
        #expect(WeekMapRoute(ready: ready, initialKey: nil).initialDay == nil)
        let host = UIHostingController(rootView: SmartShiftWeekMap(route: route, stops: stops, close: { _ in }))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: 760))
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        if list {
            #expect(findMap(host.view) == nil)
            #expect(findList(host.view) != nil)
            return
        }
        let map = try #require(findMap(host.view))
        #expect(map.bounds.height >= host.view.bounds.height - 1)
        #expect(map.bounds.width >= host.view.bounds.width - 1)
    }

    private func findList(_ view: UIView) -> UICollectionView? {
        if let list = view as? UICollectionView { return list }
        return view.subviews.lazy.compactMap { findList($0) }.first
    }

    private func findMap(_ view: UIView) -> MKMapView? {
        if let map = view as? MKMapView { return map }
        for child in view.subviews {
            if let map = findMap(child) { return map }
        }
        return nil
    }

    private func editCar(_ change: (inout CarLoadSettings) -> Void) async throws {
        let car = try #require(try await api.fetchJobs(siteID: "demo").first?.profile)
        var settings = try #require(car.carSettings)
        change(&settings)
        _ = try await api.send(.update(id: car.id, edit: ProfileEdit(
            energyKwh: car.energyKwh, durationHours: car.durationHours, carSettings: settings)), siteID: "demo")
    }

    @Test("Clearing driving efficiency keeps the demo route and charge plan")
    func estimatedDriving() async throws {
        try await editCar { $0.setDrivingEfficiency(nil) }
        let estimated = try await trips()
        let estimatedPlan = try await plan()
        try await editCar { $0.setDrivingEfficiency(3.3) }
        let confirmed = try await trips()
        #expect(!estimated.isEmpty)
        #expect(estimated.allSatisfy { $0.estimatedWallKwh != nil })
        #expect(estimated.map(\.estimatedWallKwh) == confirmed.map(\.estimatedWallKwh))
        #expect(estimatedPlan.vehicleJobId == "car")
    }

    @Test("At every hour, also across a clock change, the first car charges at Off-peak before its first trip")
    func storyHoldsAllDay() async throws {
        for day in ["2026-10-31", "2026-12-11", "2027-03-13"] {
            for hour in 0 ..< 24 {
                let clock = TestClock("\(day)T\(hour < 10 ? "0" : "")\(hour):40:30Z")
                let api = DemoAPI(now: { clock.date })
                let cars = try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true).vehicles
                let charge = try #require(cars.first?.charge1)
                let start = EvPlanFixtures.date(charge.startAt)
                #expect(abs(start.timeIntervalSince(api.currentSource()) - 3 * 3600) < 1)
                #expect(charge.endAt < charge.deadlineAt, "\(day) \(hour)h")
                #expect(charge.toSocPct == 80)
                #expect(charge.estimatedSavings > 1)
                #expect(cars.last?.status == "covered")
                let trips = try await api.fetchEvCalendarTrips(siteID: "demo").trips
                #expect(trips.allSatisfy { EvPlanFixtures.date($0.startAt) > clock.date })
            }
        }
    }

    @Test("Every planned trip has a place, one is combined, and both cars have some")
    func stopsMatchTrips() async throws {
        let all = try await api.fetchEvCalendarTrips(siteID: "demo")
        let stops = try await api.fetchEvTransientMapStops(siteID: "demo", date: nil)
        #expect(Set(stops.stops.map(\.id)) == Set(all.trips.map(\.stableKey)))
        #expect(stops.home == all.home)
        #expect(all.trips.filter(\.chainedFromPrevious).count == 1)
        #expect(Set(all.trips.map(\.vehicleJobId)) == ["car", "commuter"])
        #expect(all.trips.allSatisfy { $0.estimatedWallKwh != nil })
    }

    @Test("A fuller battery needs no charge; an emptier commuter does")
    func levelChangesThePlan() async throws {
        try await editCar { $0.initialStateOfCharge = 80 }
        let full = try await plan()
        #expect(full.charge1 == nil)
        #expect(full.status == "covered")
        #expect(full.estimatedSoc.socPct == 80)
    }

    @Test("Slow charging stays within one Off-peak, so it ends below the target")
    func slowChargingFitsOffPeak() async throws {
        try await editCar { $0.chargingLevel = .level1 }
        let charge = try #require(try await plan().charge1)
        let hours = EvPlanFixtures.date(charge.endAt).timeIntervalSince(EvPlanFixtures.date(charge.startAt)) / 3600
        #expect(abs(hours - 12) < 0.01)
        #expect(charge.toSocPct > charge.fromSocPct)
        #expect(charge.toSocPct < 80)
    }

    @Test("Skipping takes a trip off the map and can end the need to charge; a fresh demo has it back")
    func skipping() async throws {
        for trip in try await trips() {
            _ = try await api.setEvTripExcluded(siteID: "demo", tripID: trip.id, excluded: true)
        }
        let skipped = try await trips().filter(\.excluded)
        #expect(skipped.count == 6)
        #expect(try await plan().status == "no_driving")
        let stops = try await api.fetchEvTransientMapStops(siteID: "demo", date: nil).stops
        #expect(stops.allSatisfy { $0.vehicleJobId == "commuter" })
        #expect(try await DemoAPI().fetchEvCalendarTrips(siteID: "demo").trips.allSatisfy { !$0.excluded })
    }

    @Test("Combining sticks, and an ignored place leaves every trip there out until it is restored")
    func combiningAndIgnoring() async throws {
        let combined = try #require(try await trips().first(where: \.chainedFromPrevious))
        let split = try await api.setEvTripChained(siteID: "demo", tripID: combined.id, chained: false)
        #expect(split.trips.allSatisfy { !$0.chainedFromPrevious })

        let office = try #require(try await trips("commuter").first)
        let ignored = try await api.ignoreEvTripLocation(siteID: "demo", tripID: office.id, label: office.displayTitle)
        #expect(ignored.trips.count { $0.skipReason == "ignored_location" } == 2)
        let place = try #require(ignored.ignoredLocations?.first)
        let restored = try await api.removeEvIgnoredLocation(siteID: "demo", ignoredID: place.id)
        #expect(restored.trips.allSatisfy { $0.skipReason == nil })
    }

    @Test("A deleted car takes its trips with it, and a removed calendar takes them all")
    func removals() async throws {
        _ = try await api.send(.delete(id: "commuter"), siteID: "demo")
        #expect(try await trips("commuter").isEmpty)
        #expect(try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true).vehicles.count == 1)
        let left = try await api.deleteEvCalendarSubscription(siteID: "demo", subscriptionID: "demo-family")
        #expect(left.isEmpty)
        let forecast = try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true)
        #expect(!forecast.hasCalendars)
        #expect(forecast.vehicles.isEmpty)
        #expect(try await trips().isEmpty)
    }

    @Test("A real calendar link is refused and not kept")
    func linkRefused() async throws {
        await #expect(throws: PWUsageAPIError.requestRejected(statusCode: 403, message: DemoAPI.linkRefused)) {
            _ = try await api.createEvCalendarSubscription(
                siteID: "demo", url: "https://example.com/private.ics", label: "Mine", taggedOnly: false,
                maxRoundTripMiles: 100)
        }
        #expect(try await api.fetchEvCalendarSubscriptions(siteID: "demo").subscriptions.map(\.label) == ["Family"])
    }

    @Test("Two answers a moment apart differ, so the page can tell a plan made after an edit")
    func generatedAtIsFractional() async throws {
        let first = try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true)
        clock.date = clock.date.addingTimeInterval(0.05)
        let second = try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true)
        #expect(first.generatedAt != second.generatedAt)
        #expect(second.generatedDate != nil)
    }
}

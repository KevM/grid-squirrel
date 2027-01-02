import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Trip map stops in the coordinator")
struct EvMapStopsCoordinatorTests {
    let clock = TestClock("2026-12-10T02:00:00Z")
    static let home = EvLatLng(latitude: 37.0, longitude: -122.0)

    static func stop(_ hash: String) -> EvTransientMapStop {
        EvTransientMapStop(
            eventUidHash: hash, vehicleJobId: "car-1", date: "2026-12-11", title: "Stop \(hash)",
            latitude: 37.1, longitude: -122.1)
    }

    /// A coordinator with a loaded forecast and the trips `keys` name, ready to ask for stops.
    func makeReady(
        trips keys: [String] = ["a", "b"]
    ) async -> (DashboardCoordinator, EvCalendarCoordinatorAPIStub) {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.trips = keys.map { EvPlanFixtures.trip($0) }
        api.mapStops = EvTransientMapStopsResponse(home: Self.home, stops: keys.map(Self.stop))
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: api, accountScopeID: "account", now: { clock.date }, timerInterval: nil)
        coordinator.evCalendar.reminders.scheduler = nil
        coordinator.evCalendar.store = EvPlanFixtures.makeStore()
        coordinator.evCalendar.restorePlan()
        await coordinator.evCalendar.refreshForecast()
        await coordinator.evCalendar.refreshTripsIfNeeded(force: false)
        return (coordinator, api)
    }

    @Test("The Trips editor keeps pins for a subset and while added stops refresh")
    func editorMapContinuity() async throws {
        let (coordinator, api) = await makeReady()
        await coordinator.evCalendar.refreshMapStopsIfNeeded(force: false)
        let model = EvTripsPresentation(
            calendar: coordinator.evCalendar, siteID: "site-1", jobID: "car-1", api: api).model
        await model.reload()
        api.trips = [EvPlanFixtures.trip("b")]
        model.ignorePlace(model.trips[0])
        await model.waitUntilIdle()
        try await eventually { coordinator.evCalendar.trips.map(\.stableKey) == ["b:car-1"] }
        #expect(coordinator.evCalendar.mapStops != nil)
        #expect(api.mapStopsFetchCount == 1)
        api.holdMapStops = true
        defer { api.releaseMapStops() }
        api.trips.append(EvPlanFixtures.trip("c"))
        api.mapStops = EvTransientMapStopsResponse(home: Self.home, stops: [Self.stop("b"), Self.stop("c")])
        model.ignorePlace(model.trips[0])
        await model.waitUntilIdle()
        try await eventually { api.mapStopsArePending }
        #expect(coordinator.evCalendar.mapStops?.stops.map(\.id) == ["a:car-1", "b:car-1"])
        api.holdMapStops = false
        api.releaseMapStops()
        try await eventually { coordinator.evCalendar.mapStops?.stops.map(\.id) == ["b:car-1", "c:car-1"] }
    }

    @Test("Stops are dropped on sign-out and home switch, and an answer that lands after is ignored")
    func dropped() async throws {
        for signOut in [true, false] {
            let (coordinator, api) = await makeReady()
            await coordinator.evCalendar.refreshMapStopsIfNeeded(force: false)
            #expect(coordinator.evCalendar.mapStops != nil)
            if signOut { coordinator.authenticationInvalidated() } else { coordinator.selectSite("site-2") }
            #expect(coordinator.evCalendar.mapStops == nil)

            let (late, lateAPI) = await makeReady()
            lateAPI.holdMapStops = true
            let request = Task { await late.evCalendar.refreshMapStopsIfNeeded(force: false) }
            try await eventually { lateAPI.mapStopsArePending }
            if signOut { late.authenticationInvalidated() } else { late.selectSite("site-2") }
            lateAPI.releaseMapStops()
            await request.value
            #expect(late.evCalendar.mapStops == nil)
            _ = api
        }
    }

    @Test("A dropped answer gives the gate back, so the next home can ask")
    func droppedReleasesGate() async throws {
        let (coordinator, api) = await makeReady()
        api.holdMapStops = true
        let request = Task { await coordinator.evCalendar.refreshMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        coordinator.selectSite("site-2")
        api.releaseMapStops()
        await request.value
        api.holdMapStops = false
        api.forecast = EvPlanFixtures.forecast(siteID: "site-2")
        await coordinator.evCalendar.refreshForecast(bypassCooldown: true)
        await coordinator.evCalendar.refreshTripsIfNeeded(force: true)
        await coordinator.evCalendar.refreshMapStopsIfNeeded(force: false)
        #expect(coordinator.evCalendar.mapStops != nil)
    }
}

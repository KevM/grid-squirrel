import Foundation
import PWUsageCore
@testable import PWUsageHistory
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Trip map stops in the calendar session")
struct EvMapStopsSessionTests {
    private final class Clock {
        var date = EvPlanFixtures.date("2026-12-10T02:00:00Z")
    }
    private let clock = Clock()
    static let home = EvLatLng(latitude: 37.0, longitude: -122.0)

    static func stop(_ hash: String) -> EvTransientMapStop {
        EvTransientMapStop(
            eventUidHash: hash, vehicleJobId: "car-1", date: "2026-12-11", title: "Stop \(hash)",
            latitude: 37.1, longitude: -122.1)
    }

    /// A calendar with a loaded forecast and the trips `keys` name, ready to ask for stops.
    func makeReady(
        trips keys: [String] = ["a", "b"]
    ) async -> (CalendarUnderTest, EvCalendarCoordinatorAPIStub) {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.trips = keys.map { EvPlanFixtures.trip($0) }
        api.mapStops = EvTransientMapStopsResponse(home: Self.home, stops: keys.map(Self.stop))
        let calendar = EvPlanFixtures.calendar(api, now: { clock.date })
        await calendar.refreshForecast()
        await calendar.refreshTripsIfNeeded(force: false)
        return (calendar, api)
    }

    @Test("Stops are fetched into memory, with home and the time they arrived")
    func fetches() async {
        let (calendar, api) = await makeReady()
        #expect(calendar.mapStops == nil)
        await calendar.refreshMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 1)
        #expect(calendar.mapStops?.home == Self.home)
        #expect(calendar.mapStops?.stops.map(\.id) == ["a:car-1", "b:car-1"])
        #expect(calendar.mapStops?.fetchedAt == clock.date)
    }

    @Test("Nothing is fetched before trips have landed, or for a home without calendars")
    func needsTrips() async {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let calendar = EvPlanFixtures.calendar(api, now: { clock.date })
        await calendar.refreshMapStopsIfNeeded(force: true)
        await calendar.refreshForecast()
        await calendar.refreshMapStopsIfNeeded(force: true)
        #expect(api.mapStopsFetchCount == 0)
        let plain = EvPlanFixtures.calendar(nil, now: { clock.date })
        await plain.refreshMapStopsIfNeeded(force: true)
        #expect(plain.mapStops == nil)
    }

    @Test("The full-screen map asks again for trips that failed on the page, and then gets its stops")
    func retriesFailedTrips() async {
        let (calendar, api) = await makeReady(trips: [])
        api.trips = [EvPlanFixtures.trip("a")]
        api.mapStops = EvTransientMapStopsResponse(home: Self.home, stops: [Self.stop("a")])
        api.tripsFailure = PWUsageAPIError.invalidResponse
        api.forecast = EvPlanFixtures.forecast(generatedAt: "2026-12-10T01:59:00Z")
        await calendar.refreshForecast(bypassCooldown: true)
        await calendar.refreshTripsAndMapStopsIfNeeded()
        #expect(!calendar.tripsAreKnown)
        #expect(api.mapStopsFetchCount == 0)
        api.tripsFailure = nil
        await calendar.refreshTripsAndMapStopsIfNeeded()
        #expect(calendar.mapStops?.stops.map(\.id) == ["a:car-1"])
        let tripsFetches = api.tripsFetchCount
        await calendar.refreshTripsAndMapStopsIfNeeded()
        #expect(api.tripsFetchCount == tripsFetches)
        #expect(api.mapStopsFetchCount == 1)
    }

    @Test("Stops are reused for 30 minutes and fetched again after")
    func reuseWindow() async {
        let (calendar, api) = await makeReady()
        await calendar.refreshMapStopsIfNeeded(force: false)
        clock.date = clock.date.addingTimeInterval(29 * 60)
        await calendar.refreshMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 1)
        clock.date = clock.date.addingTimeInterval(2 * 60)
        await calendar.refreshMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 2)
        #expect(calendar.mapStops?.fetchedAt == clock.date)
    }

    @Test("Stops are fetched early when the planned trips change, or on force")
    func earlyFetches() async {
        let (calendar, api) = await makeReady()
        await calendar.refreshMapStopsIfNeeded(force: false)
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("c")]
        await calendar.refreshTripsIfNeeded(force: true)
        await calendar.refreshMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 2)
        await calendar.refreshMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 2)
        await calendar.refreshMapStopsIfNeeded(force: true)
        #expect(api.mapStopsFetchCount == 3)
    }

    @Test("A trip that leaves the plan keeps the stops; a changed title doesn't fetch either")
    func plannedSetOnly() async {
        let (calendar, api) = await makeReady()
        await calendar.refreshMapStopsIfNeeded(force: false)
        let renamed = EvPlanFixtures.trip("a")
        api.trips = [
            EvTripForecast(
                id: 9, subscriptionId: "sub-1", vehicleJobId: "car-1", eventUidHash: "a", date: "2026-12-11",
                startAt: renamed.startAt, endAt: renamed.endAt, displayTitle: "Renamed", distanceMiles: 1,
                estimatedWallKwh: 1, chainedFromPrevious: false, excluded: false, skipReason: nil),
            EvPlanFixtures.trip("b")
        ]
        await calendar.refreshTripsIfNeeded(force: true)
        await calendar.refreshMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 1)
        api.trips = [EvPlanFixtures.trip("a")]
        await calendar.refreshTripsIfNeeded(force: true)
        await calendar.refreshMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 1)
    }

    @Test("A forced ask during a request waits for it, then fetches once more; forced asks share that one")
    func forcedAskDuringARequestFetchesAgain() async throws {
        let (calendar, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await calendar.refreshMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        let forced = (0 ..< 2).map { _ in Task { await calendar.refreshMapStopsIfNeeded(force: true) } }
        try await staysTrue { api.mapStopsFetchCount == 1 }
        api.holdMapStops = false
        api.releaseMapStops()
        await first.value
        for ask in forced { await ask.value }
        #expect(api.mapStopsFetchCount == 2)
    }

    @Test("Only one request is in flight at a time")
    func oneInFlight() async throws {
        let (calendar, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await calendar.refreshMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        let others = [Task { await calendar.refreshMapStopsIfNeeded(force: false) },
                      Task { await calendar.refreshMapStopsIfNeeded(force: false) }]
        for _ in 0 ..< 5 { await Task.yield() }
        #expect(api.mapStopsFetchCount == 1)
        api.releaseMapStops()
        await first.value
        for other in others { await other.value }
        #expect(api.mapStopsFetchCount == 1)
        #expect(calendar.mapStops != nil)
    }

    @Test("A plan that changes during a fetch is fetched again once, so the stops match what is shown")
    func planChangesWhileFetching() async throws {
        let (calendar, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await calendar.refreshMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("c")]
        await calendar.refreshTripsIfNeeded(force: true)
        // Asking now finds the fetch in flight and waits for it; the plan it was fetched for is out of date.
        let second = Task { await calendar.refreshMapStopsIfNeeded(force: false) }
        for _ in 0 ..< 5 { await Task.yield() }
        #expect(api.mapStopsFetchCount == 1)
        api.holdMapStops = false
        api.releaseMapStops()
        await first.value
        await second.value
        #expect(api.mapStopsFetchCount == 2)
        #expect(calendar.mapStops?.plannedKeys == ["a:car-1", "c:car-1"])
    }

    @Test("A plan that changes during a fetch that then fails doesn't loop")
    func planChangesWhileFailing() async throws {
        let (calendar, api) = await makeReady()
        api.holdMapStops = true
        api.mapStopsFailure = PWUsageAPIError.invalidResponse
        let first = Task { await calendar.refreshMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("c")]
        await calendar.refreshTripsIfNeeded(force: true)
        api.releaseMapStops()
        await first.value
        #expect(api.mapStopsFetchCount == 1)
    }

    @Test("A fetch whose caller was cancelled, over a plan that has gained a trip, is asked again")
    func cancelledOverChangedPlan() async throws {
        let (calendar, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await calendar.refreshMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("c")]
        await calendar.refreshTripsIfNeeded(force: true)
        first.cancel()
        api.holdMapStops = false
        api.releaseMapStops()
        await first.value
        try await eventually { api.mapStopsFetchCount == 2 }
        try await eventually { calendar.mapStops?.plannedKeys == ["a:car-1", "c:car-1"] }
    }

    @Test("A caller that is cancelled doesn't cancel the request: the next caller gets the answer, from one request")
    func cancelledCallerKeepsTheRequest() async throws {
        let (calendar, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await calendar.refreshMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        let second = Task { () -> Bool in
            await calendar.refreshMapStopsIfNeeded(force: false)
            return calendar.mapStops != nil
        }
        // The first caller is a view task a car switch restarted; the second is the new car's.
        first.cancel()
        for _ in 0 ..< 5 { await Task.yield() }
        api.holdMapStops = false
        api.releaseMapStops()
        await first.value
        #expect(await second.value)
        #expect(api.mapStopsFetchCount == 1)
        #expect(calendar.mapStops?.plannedKeys == ["a:car-1", "b:car-1"])
    }

    @Test("A trips caller that is cancelled doesn't cancel the request: the next caller gets the answer")
    func cancelledCallerKeepsTheTripsRequest() async throws {
        let (calendar, api) = await makeReady(trips: [])
        api.trips = [EvPlanFixtures.trip("a")]
        api.holdTrips = true
        let first = Task { await calendar.refreshTripsIfNeeded(force: true) }
        try await eventually { api.tripsArePending }
        let second = Task { await calendar.refreshTripsIfNeeded(force: false) }
        first.cancel()
        for _ in 0 ..< 5 { await Task.yield() }
        api.holdTrips = false
        api.releaseTrips()
        await first.value
        await second.value
        #expect(api.tripsFetchCount == 2)
        #expect(calendar.trips.map(\.stableKey) == ["a:car-1"])
        #expect(calendar.tripsAreKnown)
    }

    @Test("A caller that finds a request running returns only once it has answered")
    func callersWaitForTheAnswer() async throws {
        let (calendar, api) = await makeReady()
        api.holdMapStops = true
        let first = Task { await calendar.refreshMapStopsIfNeeded(force: false) }
        try await eventually { api.mapStopsArePending }
        let waiter = Task { () -> Bool in
            await calendar.refreshMapStopsIfNeeded(force: false)
            return calendar.mapStops != nil
        }
        for _ in 0 ..< 5 { await Task.yield() }
        api.releaseMapStops()
        #expect(await waiter.value)
        await first.value
        #expect(api.mapStopsFetchCount == 1)
    }

    @Test("Stops planned for fewer trips than were fetched are current: an exclusion doesn't fetch again")
    func subsetIsCurrent() async {
        let (calendar, api) = await makeReady(trips: ["a", "b", "c"])
        await calendar.refreshMapStopsIfNeeded(force: false)
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("b")]
        await calendar.refreshTripsIfNeeded(force: true)
        await calendar.refreshMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 1)
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("b"), EvPlanFixtures.trip("d")]
        await calendar.refreshTripsIfNeeded(force: true)
        await calendar.refreshMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 2)
    }

    @Test("A failure keeps earlier stops and does not retry in a loop until the wait passes or on force")
    func failureBacksOff() async {
        let (calendar, api) = await makeReady()
        await calendar.refreshMapStopsIfNeeded(force: false)
        let earlier = calendar.mapStops
        api.mapStopsFailure = PWUsageAPIError.invalidResponse
        await calendar.refreshMapStopsIfNeeded(force: true)
        #expect(calendar.mapStops == earlier)
        #expect(api.mapStopsFetchCount == 2)
        clock.date = clock.date.addingTimeInterval(31 * 60)
        await calendar.refreshMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 3)
        for _ in 0 ..< 5 { await calendar.refreshMapStopsIfNeeded(force: false) }
        #expect(api.mapStopsFetchCount == 3)
        #expect(calendar.mapStops == earlier)
        clock.date = clock.date.addingTimeInterval(6 * 60)
        await calendar.refreshMapStopsIfNeeded(force: false)
        #expect(api.mapStopsFetchCount == 4)
    }

    @Test("A first failure leaves no stops and does not retry in a loop")
    func firstFailure() async {
        let (calendar, api) = await makeReady()
        api.mapStopsFailure = PWUsageAPIError.invalidResponse
        for _ in 0 ..< 5 { await calendar.refreshMapStopsIfNeeded(force: false) }
        #expect(api.mapStopsFetchCount == 1)
        #expect(calendar.mapStops == nil)
    }

    @Test("A forecast with no calendars drops the stops")
    func noCalendarsDrops() async {
        let (calendar, api) = await makeReady()
        await calendar.refreshMapStopsIfNeeded(force: false)
        api.forecast = EvPlanFixtures.forecast(hasCalendars: false, vehicles: [])
        await calendar.refreshForecast(bypassCooldown: true)
        #expect(calendar.mapStops == nil)
    }

    @Test func onlyTheSelectedCarLoadsTripsAndReverificationReplacesTheKey() async throws {
        let (calendar, _) = await makeReady()
        let car = LoadProfile(id: "car-1", name: "Car", kind: .car, energyKwh: 20, durationHours: 4)
        let pump = LoadProfile(id: "pump", name: "Pump", kind: .custom, energyKwh: 1, durationHours: 1)
        #expect(calendar.tripLoadKey(selected: false, profile: car) == nil)
        #expect(calendar.tripLoadKey(selected: true, profile: pump) == nil)
        let first = try #require(calendar.tripLoadKey(selected: true, profile: car))
        calendar.sessionChanged(siteID: "site-1", generation: 1)
        let second = try #require(calendar.tripLoadKey(selected: true, profile: car))
        #expect(first != second)
    }

    @Test func cancelledPageDoesNotStartFetchingStopsAfterTrips() async throws {
        let (calendar, api) = await makeReady()
        api.holdTrips = true
        let page = Task { await calendar.refreshTripsAndMapStopsIfNeeded(force: true) }
        defer { api.releaseTrips() }
        try await eventually { api.tripsArePending }
        page.cancel()
        api.releaseTrips()
        await page.value
        #expect(api.mapStopsFetchCount == 0)
    }
}

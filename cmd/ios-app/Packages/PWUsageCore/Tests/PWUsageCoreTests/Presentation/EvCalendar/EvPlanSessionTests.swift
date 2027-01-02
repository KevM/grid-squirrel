import Foundation
import PWUsageCore
@testable import PWUsageHistory
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Saved charging plan in the calendar session")
struct EvPlanSessionTests {
    let scope = EvPlanFixtures.scope
    var launch: Date { EvPlanFixtures.date("2026-12-10T02:00:00Z") }

    private func makeCalendar(_ api: EvCalendarCoordinatorAPIStub, store: EvPlanStore) -> CalendarUnderTest {
        EvPlanFixtures.calendar(api, store: store, now: { launch })
    }

    private func savedSnapshot(
        _ forecast: EvCalendarForecast = EvPlanFixtures.forecast(), trips: [EvTripForecast] = []
    ) -> EvPlanSnapshot {
        EvPlanSnapshot(forecast: forecast, trips: trips.map(EvSavedTrip.init), savedAt: launch)
    }

    @Test("Only a failed forecast refresh marks a loaded plan out of date")
    func refreshFailureFlagIsSeparateFromChargeErrors() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let calendar = makeCalendar(api, store: EvPlanFixtures.makeStore())
        await calendar.refreshForecast()
        #expect(!calendar.forecast.refreshFailed)
        api.failure = PWUsageAPIError.invalidResponse
        await calendar.refreshForecast(bypassCooldown: true)
        #expect(calendar.forecast.refreshFailed)
        api.failure = nil
        await calendar.refreshForecast(bypassCooldown: true)
        #expect(!calendar.forecast.refreshFailed)
    }

    @Test("A saved plan is published before any request returns")
    func savedPlanIsPublishedAtOnce() async throws {
        let store = EvPlanFixtures.makeStore()
        let saved = savedSnapshot(trips: [EvPlanFixtures.trip("a")])
        try store.save(saved, for: scope)
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(generatedAt: "2026-12-10T02:00:00Z"))
        api.holdForecast = true
        let calendar = makeCalendar(api, store: store)
        #expect(calendar.forecast.state == .waiting(saved: saved))
        #expect(calendar.trips == saved.trips)
        #expect(calendar.displayedForecast == saved.forecast)

        let refresh = Task { await calendar.refreshForecast() }
        try await eventually { api.forecastIsPending }
        #expect(calendar.forecast.state == .waiting(saved: saved))
        api.releaseForecast()
        _ = await refresh.value
        #expect(calendar.forecast.state == .loaded(api.forecast))
    }

    @Test("A request failure keeps the saved plan as .failed(saved:)")
    func failureKeepsSavedPlan() async throws {
        let store = EvPlanFixtures.makeStore()
        let saved = savedSnapshot()
        try store.save(saved, for: scope)
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.failure = PWUsageAPIError.invalidResponse
        let calendar = makeCalendar(api, store: store)
        await calendar.refreshForecast()
        #expect(calendar.forecast.state == .failed(saved: saved))
        #expect(calendar.forecast.errorMessage != nil)
        #expect(store.snapshot(for: scope) == saved)

        let empty = makeCalendar(api, store: EvPlanFixtures.makeStore())
        await empty.refreshForecast()
        #expect(empty.forecast.state == .failed(saved: nil))
    }

    @Test("A success saves, without the detected-charge prompt, and a prompt still shows while loaded")
    func successSaves() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(withDetectedCharge: true))
        let calendar = makeCalendar(api, store: store)
        await calendar.refreshForecast()
        #expect(calendar.displayedForecast?.detectedCharge != nil)
        let saved = try #require(store.snapshot(for: scope))
        #expect(saved.forecast.detectedCharge == nil)
        #expect(saved.forecast.vehicles == api.forecast.vehicles)
        #expect(saved.savedAt == launch)
        #expect(makeCalendar(api, store: store).displayedForecast?.detectedCharge == nil)
    }

    @Test("A result with no calendars replaces the saved trips with none")
    func noCalendarsClearsSavedTrips() async throws {
        let store = EvPlanFixtures.makeStore()
        try store.save(savedSnapshot(trips: [EvPlanFixtures.trip("a")]), for: scope)
        let api = EvCalendarCoordinatorAPIStub(
            forecast: EvPlanFixtures.forecast(hasCalendars: false, vehicles: [])
        )
        let calendar = makeCalendar(api, store: store)
        #expect(!calendar.trips.isEmpty)
        await calendar.refreshForecast()
        #expect(calendar.trips.isEmpty)
        let saved = try #require(store.snapshot(for: scope))
        #expect(saved.trips.isEmpty)
        #expect(!saved.forecast.hasCalendars)
    }

    @Test("Trips are fetched once per forecast generation, never without calendars, and again when forced")
    func tripsFetchOncePerForecast() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.trips = [EvPlanFixtures.trip("a"), EvPlanFixtures.trip("b", job: "car-2")]
        let calendar = makeCalendar(api, store: store)
        await calendar.refreshTripsIfNeeded(force: false)
        #expect(api.tripsFetchCount == 0)
        await calendar.refreshForecast()
        await calendar.refreshTripsIfNeeded(force: false)
        await calendar.refreshTripsIfNeeded(force: false)
        #expect(api.tripsFetchCount == 1)
        #expect(calendar.trips.map(\.stableKey) == ["a:car-1", "b:car-2"])
        #expect(store.snapshot(for: scope)?.trips == calendar.trips)
        await calendar.refreshTripsIfNeeded(force: true)
        #expect(api.tripsFetchCount == 2)

        api.forecast = EvPlanFixtures.forecast(generatedAt: "2026-12-10T02:00:00Z")
        await calendar.refreshForecast(bypassCooldown: true)
        await calendar.refreshTripsIfNeeded(force: false)
        #expect(api.tripsFetchCount == 3)
    }

    @Test("A forecast with no calendars fetches no trips")
    func noCalendarsNoTrips() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(hasCalendars: false, vehicles: []))
        let calendar = makeCalendar(api, store: EvPlanFixtures.makeStore())
        await calendar.refreshForecast()
        await calendar.refreshTripsIfNeeded(force: true)
        #expect(api.tripsFetchCount == 0)
    }

    @Test("Trips for a forecast that a no-calendars forecast replaced mid-flight are dropped")
    func lateTripsAfterNoCalendarsForecast() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.trips = [EvPlanFixtures.trip("a")]
        let calendar = makeCalendar(api, store: store)
        await calendar.refreshForecast()
        api.holdTrips = true
        let refresh = Task { await calendar.refreshTripsIfNeeded(force: false) }
        try await eventually { api.tripsArePending }
        await calendar.applyForecast(
            EvPlanFixtures.forecast(hasCalendars: false, generatedAt: "2026-12-10T03:00:00Z", vehicles: [])
        )
        api.releaseTrips()
        await refresh.value
        #expect(calendar.trips.isEmpty)
        #expect(store.snapshot(for: scope)?.trips.isEmpty == true)
    }

    @Test("A dropped trips answer does not make the gate think the current forecast has its trips")
    func droppedTripsLeaveTheGateOpen() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.trips = [EvPlanFixtures.trip("a")]
        let calendar = makeCalendar(api, store: store)
        await calendar.refreshForecast()
        api.holdTrips = true
        let refresh = Task { await calendar.refreshTripsIfNeeded(force: false) }
        try await eventually { api.tripsArePending }
        let newer = EvPlanFixtures.forecast(generatedAt: "2026-12-10T03:00:00Z")
        await calendar.applyForecast(newer)
        api.releaseTrips()
        await refresh.value
        #expect(calendar.trips.isEmpty)
        api.holdTrips = false
        await calendar.refreshTripsIfNeeded(force: false)
        #expect(api.tripsFetchCount == 2)
        #expect(calendar.trips.map(\.stableKey) == ["a:car-1"])
    }

    @Test("Of two overlapping trips requests, the newest wins even if the older lands last")
    func newestTripsRequestWins() async throws {
        let store = EvPlanFixtures.makeStore()
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        let calendar = makeCalendar(api, store: store)
        await calendar.refreshForecast()
        api.holdTrips = true
        api.trips = [EvPlanFixtures.trip("old")]
        let first = Task { await calendar.refreshTripsIfNeeded(force: true) }
        try await eventually { api.pendingTripsCount == 1 }
        api.trips = [EvPlanFixtures.trip("new")]
        let second = Task { await calendar.refreshTripsIfNeeded(force: true) }
        try await eventually { api.pendingTripsCount == 2 }
        api.releaseTrips(at: 1)
        await second.value
        api.releaseTrips(at: 0)
        await first.value
        #expect(calendar.trips.map(\.stableKey) == ["new:car-1"])
        #expect(store.snapshot(for: scope)?.trips.map(\.stableKey) == ["new:car-1"])
    }

    @Test("A failed charge confirm or dismiss does not mark the plan out of date")
    func chargeFailuresLeaveTheFlagAlone() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(withDetectedCharge: true))
        let calendar = makeCalendar(api, store: EvPlanFixtures.makeStore())
        await calendar.refreshForecast()
        api.failure = PWUsageAPIError.invalidResponse
        let confirmed = await calendar.confirmCharge(
            vehicleJobID: "car-1", socPct: 70, chargeEndedAt: "2026-12-10T01:00:00Z"
        )
        #expect(confirmed == false)
        #expect(calendar.forecast.errorMessage != nil)
        #expect(!calendar.forecast.refreshFailed)
        await calendar.dismissCharge(chargeEndedAt: "2026-12-10T01:00:00Z")
        #expect(!calendar.forecast.refreshFailed)
        #expect(api.dismissCalls == 1)
    }
}

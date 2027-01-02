import Foundation
import PWUsageCore
@testable import PWUsageHistory
@testable import PWUsagePresentation
import Testing

@MainActor
struct EvSessionExpiryTests {
    final class Clock {
        var date: Date
        init(_ iso: String) { date = EvPlanFixtures.date(iso) }
    }

    let ended = "2026-12-10T10:00:00Z"
    static let car = LoadProfile(id: "car-1", name: "Car", kind: .car, energyKwh: 20, durationHours: 4)

    func forecast(chargeEndAt: String?, generatedAt: String) -> EvCalendarForecast {
        EvPlanFixtures.forecast(
            generatedAt: generatedAt, vehicles: [EvPlanFixtures.plan(jobID: "car-1", chargeEndAt: chargeEndAt)])
    }

    /// A forecast whose one car has a charge ending at `chargeEndAt`, made at `madeAt`.
    func made(_ chargeEndAt: String?, at madeAt: String = "2026-12-10T01:00:00Z") -> EvCalendarForecast {
        forecast(chargeEndAt: chargeEndAt, generatedAt: madeAt)
    }

    func makeCalendar(_ api: EvCalendarCoordinatorAPIStub, clock: Clock) -> CalendarUnderTest {
        EvPlanFixtures.calendar(api, now: { clock.date })
    }

    func source(_ calendar: CalendarUnderTest, _ clock: Clock) -> SmartShiftAnswerSource {
        SmartShiftAnswerSource.resolve(
            job: Self.car, state: calendar.forecast.state, now: clock.date,
            refreshFailed: calendar.forecast.refreshFailed)
    }

    // MARK: - A loaded plan expires

    @Test("A charge that ended is fetched again once, and the new plan replaces it")
    func endedChargeRefetchesOnce() async throws {
        let clock = Clock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let calendar = makeCalendar(api, clock: clock)
        await calendar.refreshForecast()
        #expect(source(calendar, clock) != .waiting)
        await calendar.refreshExpiredForecast()
        #expect(api.fetchCount == 1, "nothing has expired yet")

        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        #expect(source(calendar, clock) == .waiting)
        let fresh = forecast(chargeEndAt: "2099-01-01T06:00:00Z", generatedAt: "2026-12-10T11:00:00Z")
        api.forecast = fresh
        await calendar.refreshExpiredForecast()
        #expect(api.fetchCount == 2)
        #expect(calendar.forecast.state == .loaded(fresh))
        #expect(!calendar.forecast.refreshFailed)
        await calendar.refreshExpiredForecast()
        #expect(api.fetchCount == 2)
    }

    @Test("Yesterday's covered plan is fetched again on the first look of a new day, in the site's zone")
    func yesterdaysCoveredPlanRefetches() async throws {
        let clock = Clock("2026-12-10T22:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil, at: "2026-12-10T21:00:00Z"))
        let calendar = makeCalendar(api, clock: clock)
        await calendar.refreshForecast()
        #expect(source(calendar, clock) != .waiting)
        clock.date = EvPlanFixtures.date("2026-12-11T00:30:00Z")
        #expect(source(calendar, clock) == .waiting)
        api.forecast = forecast(chargeEndAt: nil, generatedAt: "2026-12-11T00:30:00Z")
        await calendar.refreshExpiredForecast()
        #expect(api.fetchCount == 2)
        #expect(source(calendar, clock) != .waiting)
    }

    @Test("A new answer that is also expired is shown as the estimate and never asked for again")
    func stillExpiredStopsAsking() async throws {
        let clock = Clock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let calendar = makeCalendar(api, clock: clock)
        await calendar.refreshForecast()
        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        api.forecast = forecast(chargeEndAt: ended, generatedAt: "2026-12-10T10:59:00Z")
        await calendar.refreshExpiredForecast()
        #expect(api.fetchCount == 2)
        #expect(calendar.forecast.refreshFailed)
        #expect(source(calendar, clock) == .estimate)
        await calendar.refreshExpiredForecast()
        await calendar.refreshExpiredForecast()
        #expect(api.fetchCount == 2)
    }

    @Test("A failed refetch shows the estimate with the notice, and keeps the loaded forecast for the rest")
    func failedRefetchShowsTheEstimate() async throws {
        let clock = Clock("2026-12-10T02:00:00Z")
        let old = made(ended)
        let api = EvCalendarCoordinatorAPIStub(forecast: old)
        let calendar = makeCalendar(api, clock: clock)
        await calendar.refreshForecast()
        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        api.failure = PWUsageAPIError.invalidResponse
        await calendar.refreshExpiredForecast()
        #expect(calendar.forecast.refreshFailed)
        #expect(source(calendar, clock) == .estimate)
        #expect(SmartShiftNotice.isOutOfDate(
            state: calendar.forecast.state, refreshFailed: calendar.forecast.refreshFailed))
        // Notifications and Bill's planned-charge card read the loaded forecast, which expiry doesn't touch.
        #expect(calendar.forecast.live == old)
    }

    // MARK: - A fetch that was cancelled is not a handled one

    @Test("A refetch that was cancelled does not count, so the next one asks again")
    func cancelledRefetchIsNotHandled() async throws {
        let clock = Clock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let calendar = makeCalendar(api, clock: clock)
        await calendar.refreshForecast()
        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        api.holdForecast = true
        let first = Task { await calendar.refreshExpiredForecast() }
        try await eventually { api.forecastIsPending }
        first.cancel()
        api.releaseForecast()
        await first.value
        #expect(calendar.forecast.handledExpiry == nil)
        api.holdForecast = false
        api.forecast = made("2099-01-01T06:00:00Z", at: "2026-12-10T11:00:00Z")
        await calendar.refreshExpiredForecast()
        #expect(api.fetchCount == 3)
        #expect(calendar.forecast.state == .loaded(api.forecast))
    }

    // MARK: - Trips known

    @Test("Trips count as known only once they have landed for the forecast on screen")
    func tripsKnownOnlyAfterTheyLand() async throws {
        let clock = Clock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made("2099-01-01T06:00:00Z"))
        api.trips = [EvPlanFixtures.trip("a")]
        let calendar = makeCalendar(api, clock: clock)
        #expect(!calendar.tripsAreKnown)
        await calendar.refreshForecast()
        #expect(!calendar.tripsAreKnown, "the forecast is here but its trips are not")
        api.holdTrips = true
        let fetch = Task { await calendar.refreshTripsIfNeeded(force: false) }
        try await eventually { api.tripsArePending }
        #expect(!calendar.tripsAreKnown)
        api.releaseTrips()
        await fetch.value
        #expect(calendar.tripsAreKnown)
        api.forecast = made("2099-01-01T06:00:00Z", at: "2026-12-10T02:30:00Z")
        await calendar.refreshForecast(bypassCooldown: true)
        #expect(!calendar.tripsAreKnown, "a new forecast needs its trips again")
    }

    @Test("A calendar the forecast hasn't seen has no trip count, not zero")
    func newCalendarCountIsUnknown() async throws {
        let clock = Clock("2026-12-10T02:00:00Z")
        let first = EvCalendarSettingsAPIStub.subscription(id: "sub-1")
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(subscriptions: [first]))
        api.trips = [EvPlanFixtures.trip("a")]
        let calendar = makeCalendar(api, clock: clock)
        #expect(calendar.plannedTripCount(subscriptionID: "sub-1") == nil)
        await calendar.refreshForecast()
        await calendar.refreshTripsIfNeeded(force: false)
        #expect(calendar.plannedTripCount(subscriptionID: "sub-1") == 1)
        #expect(!calendar.covers(subscriptionID: "sub-2"))
        #expect(calendar.plannedTripCount(subscriptionID: "sub-2") == nil)

        api.forecast = EvPlanFixtures.forecast(
            generatedAt: "2026-12-10T02:00:00Z",
            subscriptions: [first, EvCalendarSettingsAPIStub.subscription(id: "sub-2")])
        await calendar.loadForecast(covering: [first])
        #expect(api.fetchCount == 1, "the forecast already covers it")
        await calendar.loadForecast(covering: api.forecast.subscriptions)
        #expect(api.fetchCount == 2)
        await calendar.refreshTripsIfNeeded(force: false)
        #expect(calendar.plannedTripCount(subscriptionID: "sub-2") == 0)
    }

    @Test("Looking for a missing calendar joins a running sync instead of cancelling it", arguments: [true, false])
    func missingCalendarJoinsSync(syncFindsIt: Bool) async throws {
        let clock = Clock("2026-12-10T02:00:00Z")
        let first = EvCalendarSettingsAPIStub.subscription(id: "sub-1")
        let both = [first, EvCalendarSettingsAPIStub.subscription(id: "sub-2")]
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(subscriptions: [first]))
        let calendar = makeCalendar(api, clock: clock)
        await calendar.refreshForecast()

        api.forecast = EvPlanFixtures.forecast(
            generatedAt: "2026-12-10T02:00:00Z", subscriptions: syncFindsIt ? both : [first])
        api.holdForecast = true
        let sync = Task { await calendar.refreshForecast(forceSync: true) }
        try await eventually { api.forecastIsPending }
        let running = try #require(calendar.forecast.task)
        let cover = Task { await calendar.loadForecast(covering: both) }
        for _ in 0 ..< 20 { await Task.yield() }
        #expect(!running.isCancelled)
        #expect(api.fetchCount == 2)

        api.holdForecast = false
        api.forecast = EvPlanFixtures.forecast(generatedAt: "2026-12-10T02:01:00Z", subscriptions: both)
        api.releaseForecast()
        #expect(await sync.value)
        await cover.value
        #expect(api.fetchCount == (syncFindsIt ? 2 : 3), "asks again only when the sync didn't find it")
        #expect(calendar.covers(subscriptionID: "sub-2"))
    }

    @Test("Looking for a missing calendar waits for a sync's trips too, so the sync succeeds")
    func missingCalendarWaitsForSyncedTrips() async throws {
        let clock = Clock("2026-12-10T02:00:00Z")
        let first = EvCalendarSettingsAPIStub.subscription(id: "sub-1")
        let both = [first, EvCalendarSettingsAPIStub.subscription(id: "sub-2")]
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(subscriptions: [first]))
        let calendar = makeCalendar(api, clock: clock)
        await calendar.refreshForecast()

        api.forecast = EvPlanFixtures.forecast(generatedAt: "2026-12-10T02:00:00Z", subscriptions: [first])
        api.holdForecast = true
        api.holdTrips = true
        let sync = Task { await calendar.syncLinkedCalendars() }
        try await eventually { api.forecastIsPending }
        let cover = Task { await calendar.loadForecast(covering: both) }
        for _ in 0 ..< 20 { await Task.yield() }
        api.holdForecast = false
        api.releaseForecast()
        try await eventually { api.tripsArePending }
        api.forecast = EvPlanFixtures.forecast(generatedAt: "2026-12-10T02:01:00Z", subscriptions: both)
        for _ in 0 ..< 20 { await Task.yield() }
        #expect(api.fetchCount == 2, "the sync still has trips to load")

        api.holdTrips = false
        api.releaseTrips()
        #expect(await sync.value)
        await cover.value
        #expect(api.fetchCount == 3)
        #expect(calendar.covers(subscriptionID: "sub-2"))
    }

    @Test("A failed trips request leaves them unknown")
    func failedTripsStayUnknown() async throws {
        let clock = Clock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made("2099-01-01T06:00:00Z"))
        api.tripsFailure = PWUsageAPIError.invalidResponse
        let calendar = makeCalendar(api, clock: clock)
        await calendar.refreshForecast()
        await calendar.refreshTripsIfNeeded(force: false)
        #expect(!calendar.tripsAreKnown)
    }

    // MARK: - Still expired and already asked

    @Test("A later refresh that is also expired counts as failed, so the car shows the estimate")
    func laterExpiredRefreshIsFailed() async throws {
        let clock = Clock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let calendar = makeCalendar(api, clock: clock)
        await calendar.refreshForecast()
        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        await calendar.refreshExpiredForecast()
        #expect(source(calendar, clock) == .estimate)
        await calendar.refreshForecast(bypassCooldown: true)
        #expect(calendar.forecast.refreshFailed)
        #expect(source(calendar, clock) == .estimate, "not waiting with nothing in flight")
    }

    @Test("A first expired answer is not failed yet: the one refetch is still to come")
    func firstExpiredAnswerWaitsForItsRefetch() async throws {
        let clock = Clock("2026-12-10T11:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let calendar = makeCalendar(api, clock: clock)
        await calendar.refreshForecast()
        #expect(!calendar.forecast.refreshFailed)
    }
}

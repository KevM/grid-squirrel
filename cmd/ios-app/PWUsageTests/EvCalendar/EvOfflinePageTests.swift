import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension EvForecastExpiryTests {
    // MARK: - Offline, the whole page answers

    typealias Menu = SmartShiftTitleMenuTests
    static let pump = LoadProfile(id: "pump", name: "Pool pump", kind: .custom, energyKwh: 14, durationHours: 5.9)

    /// What the page shows for `job` with the coordinator's own forecast state, the way the view builds it.
    func pageContent(_ job: LoadProfile, _ coordinator: DashboardCoordinator, now: Date) -> SmartShiftPageContent {
        let availability = LoadTimingForecastPresentation.forecastAvailability(
            .init(state: coordinator.solarForecastState, connection: coordinator.forecastConnectionForConsumers,
                  cause: coordinator.solarForecastUnavailableCause, reason: coordinator.solarForecastUnavailableReason,
                  forecastFetchedAt: coordinator.publishedForecastFetchedAt, now: now),
            usesAutomaticForecast: coordinator.usesAutomaticSolarForecast,
            automaticStatus: coordinator.solarLayoutStatus)
        let priced = Menu.pricing(
            state: coordinator.evCalendar.forecast.state, forecast: availability, now: now).price(job)
        return SmartShiftPageContent.resolve(
            priced, refreshSettled: coordinator.refreshSettled, billUnavailable: false)
    }

    @Test("Offline at launch, a car and any other job show their estimate, not gray blocks")
    func offlineLaunchPagesAnswer() {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        coordinator.sessionVerified = false
        #expect(pageContent(Self.car, coordinator, now: clock.date) == .loading)
        #expect(pageContent(Self.pump, coordinator, now: clock.date) == .loading)
        coordinator.launchSiteCheckFailed()
        for job in [Self.car, Self.pump] {
            guard case .answer = pageContent(job, coordinator, now: clock.date) else {
                Issue.record("expected an answer for \(job.name)")
                return
            }
        }
    }

    @Test("When the site check passes, the solar forecast is looked up again")
    func solarCheckRecovers() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        coordinator.sessionVerified = false
        coordinator.launchSiteCheckFailed()
        #expect(coordinator.solarForecastConnection == .notConnected)
        coordinator.authenticationRestored()
        #expect(coordinator.solarForecastConnection == .checking, "looked up again, not left as failed")
        try await eventually { !coordinator.forecastOperationPending && api.fetchCount == 1 }
    }

    @Test("Switching homes while the launch check is failing leaves the new home failed, not waiting")
    func homeSwitchWhileOffline() {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(nil))
        let coordinator = makeCoordinator(api, clock: clock)
        coordinator.sessionVerified = false
        coordinator.launchSiteCheckFailed()
        coordinator.selectSite("site-2")
        #expect(coordinator.evCalendar.forecast.state == .failed(saved: nil))
        #expect(coordinator.evCalendar.forecast.refreshFailed)
        #expect(coordinator.refreshSettled)
        #expect(coordinator.solarForecastConnection == .notConnected)
    }

    // MARK: - A fetch that was cancelled is not a handled one

    @Test("A refetch that was cancelled does not count, so the next one asks again")
    func cancelledRefetchIsNotHandled() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.evCalendar.refreshForecast()
        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        api.holdForecast = true
        let first = Task { await coordinator.evCalendar.refreshExpiredForecast() }
        try await eventually { api.forecastIsPending }
        first.cancel()
        api.releaseForecast()
        await first.value
        #expect(coordinator.evCalendar.forecast.handledExpiry == nil)
        api.holdForecast = false
        api.forecast = made("2099-01-01T06:00:00Z", at: "2026-12-10T11:00:00Z")
        await coordinator.evCalendar.refreshExpiredForecast()
        #expect(api.fetchCount == 3)
        #expect(coordinator.evCalendar.forecast.state == .loaded(api.forecast))
    }

    // MARK: - Trips known

    @Test("Trips count as known only once they have landed for the forecast on screen")
    func tripsKnownOnlyAfterTheyLand() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made("2099-01-01T06:00:00Z"))
        api.trips = [EvPlanFixtures.trip("a")]
        let coordinator = makeCoordinator(api, clock: clock)
        #expect(!coordinator.evCalendar.tripsAreKnown)
        await coordinator.evCalendar.refreshForecast()
        #expect(!coordinator.evCalendar.tripsAreKnown, "the forecast is here but its trips are not")
        api.holdTrips = true
        let fetch = Task { await coordinator.evCalendar.refreshTripsIfNeeded(force: false) }
        try await eventually { api.tripsArePending }
        #expect(!coordinator.evCalendar.tripsAreKnown)
        api.releaseTrips()
        await fetch.value
        #expect(coordinator.evCalendar.tripsAreKnown)
        api.forecast = made("2099-01-01T06:00:00Z", at: "2026-12-10T02:30:00Z")
        await coordinator.evCalendar.refreshForecast(bypassCooldown: true)
        #expect(!coordinator.evCalendar.tripsAreKnown, "a new forecast needs its trips again")
    }

    @Test("A calendar the forecast hasn't seen has no trip count, not zero")
    func newCalendarCountIsUnknown() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let first = EvCalendarSettingsAPIStub.subscription(id: "sub-1")
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(subscriptions: [first]))
        api.trips = [EvPlanFixtures.trip("a")]
        let coordinator = makeCoordinator(api, clock: clock)
        #expect(coordinator.evCalendar.plannedTripCount(subscriptionID: "sub-1") == nil)
        await coordinator.evCalendar.refreshForecast()
        await coordinator.evCalendar.refreshTripsIfNeeded(force: false)
        #expect(coordinator.evCalendar.plannedTripCount(subscriptionID: "sub-1") == 1)
        #expect(!coordinator.evCalendar.covers(subscriptionID: "sub-2"))
        #expect(coordinator.evCalendar.plannedTripCount(subscriptionID: "sub-2") == nil)

        api.forecast = EvPlanFixtures.forecast(
            generatedAt: "2026-12-10T02:00:00Z",
            subscriptions: [first, EvCalendarSettingsAPIStub.subscription(id: "sub-2")])
        await coordinator.evCalendar.loadForecast(covering: [first])
        #expect(api.fetchCount == 1, "the forecast already covers it")
        await coordinator.evCalendar.loadForecast(covering: api.forecast.subscriptions)
        #expect(api.fetchCount == 2)
        await coordinator.evCalendar.refreshTripsIfNeeded(force: false)
        #expect(coordinator.evCalendar.plannedTripCount(subscriptionID: "sub-2") == 0)
    }

    @Test("Looking for a missing calendar joins a running sync instead of cancelling it", arguments: [true, false])
    func missingCalendarJoinsSync(syncFindsIt: Bool) async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let first = EvCalendarSettingsAPIStub.subscription(id: "sub-1")
        let both = [first, EvCalendarSettingsAPIStub.subscription(id: "sub-2")]
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(subscriptions: [first]))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.evCalendar.refreshForecast()

        api.forecast = EvPlanFixtures.forecast(
            generatedAt: "2026-12-10T02:00:00Z", subscriptions: syncFindsIt ? both : [first])
        api.holdForecast = true
        let sync = Task { await coordinator.evCalendar.refreshForecast(forceSync: true) }
        try await eventually { api.forecastIsPending }
        let running = try #require(coordinator.evCalendar.forecast.task)
        let cover = Task { await coordinator.evCalendar.loadForecast(covering: both) }
        for _ in 0 ..< 20 { await Task.yield() }
        #expect(!running.isCancelled)
        #expect(api.fetchCount == 2)

        api.holdForecast = false
        api.forecast = EvPlanFixtures.forecast(generatedAt: "2026-12-10T02:01:00Z", subscriptions: both)
        api.releaseForecast()
        #expect(await sync.value)
        await cover.value
        #expect(api.fetchCount == (syncFindsIt ? 2 : 3), "asks again only when the sync didn't find it")
        #expect(coordinator.evCalendar.covers(subscriptionID: "sub-2"))
    }

    @Test("Looking for a missing calendar waits for a sync's trips too, so the sync succeeds")
    func missingCalendarWaitsForSyncedTrips() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let first = EvCalendarSettingsAPIStub.subscription(id: "sub-1")
        let both = [first, EvCalendarSettingsAPIStub.subscription(id: "sub-2")]
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast(subscriptions: [first]))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.evCalendar.refreshForecast()

        api.forecast = EvPlanFixtures.forecast(generatedAt: "2026-12-10T02:00:00Z", subscriptions: [first])
        api.holdForecast = true
        api.holdTrips = true
        let sync = Task { await coordinator.evCalendar.syncLinkedCalendars() }
        try await eventually { api.forecastIsPending }
        let cover = Task { await coordinator.evCalendar.loadForecast(covering: both) }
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
        #expect(coordinator.evCalendar.covers(subscriptionID: "sub-2"))
    }

    @Test("A failed trips request leaves them unknown")
    func failedTripsStayUnknown() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made("2099-01-01T06:00:00Z"))
        api.tripsFailure = PWUsageAPIError.invalidResponse
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.evCalendar.refreshForecast()
        await coordinator.evCalendar.refreshTripsIfNeeded(force: false)
        #expect(!coordinator.evCalendar.tripsAreKnown)
    }

    // MARK: - Offline with no saved bill

    func route(_ coordinator: DashboardCoordinator) -> SmartShiftScreenRoute {
        SmartShiftScreenRoute.resolve(
            jobsUnavailable: false, jobsLoading: false, hasJob: true,
            pass: coordinator.bill.response != nil ? .answered : .missing,
            billUnavailable: coordinator.bill.isUnavailable)
    }

    @Test("Offline with no saved bill, the screen shows the no-response page, not gray blocks")
    func offlineWithoutABillShowsTheNoResponsePage() {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let coordinator = makeCoordinator(EvCalendarCoordinatorAPIStub(forecast: made(nil)), clock: clock)
        coordinator.sessionVerified = false
        #expect(route(coordinator) == .loading)
        coordinator.launchSiteCheckFailed()
        #expect(route(coordinator) == .noResponse)
        coordinator.authenticationRestored()
        #expect(!coordinator.bill.isUnavailable, "recovery clears it, so the page loads again")
        #expect(route(coordinator) == .loading)
    }

    @Test("A home switched to while offline has no bill either, and shows the no-response page")
    func switchedHomeOfflineShowsTheNoResponsePage() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let coordinator = makeCoordinator(EvCalendarCoordinatorAPIStub(forecast: made(nil)), clock: clock)
        coordinator.bill.response = try await DemoAPI().fetchBill(siteID: "site-1")
        coordinator.sessionVerified = false
        coordinator.launchSiteCheckFailed()
        #expect(!coordinator.bill.isUnavailable, "a saved bill is still shown")
        coordinator.selectSite("site-2")
        #expect(coordinator.bill.response == nil)
        #expect(route(coordinator) == .noResponse)
    }

    // MARK: - Still expired and already asked

    @Test("A later refresh that is also expired counts as failed, so the car shows the estimate")
    func laterExpiredRefreshIsFailed() async throws {
        let clock = TestClock("2026-12-10T02:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.evCalendar.refreshForecast()
        clock.date = EvPlanFixtures.date("2026-12-10T11:00:00Z")
        await coordinator.evCalendar.refreshExpiredForecast()
        #expect(source(coordinator, clock) == .estimate)
        await coordinator.evCalendar.refreshForecast(bypassCooldown: true)
        #expect(coordinator.evCalendar.forecast.refreshFailed)
        #expect(source(coordinator, clock) == .estimate, "not waiting with nothing in flight")
    }

    @Test("A first expired answer is not failed yet: the one refetch is still to come")
    func firstExpiredAnswerWaitsForItsRefetch() async throws {
        let clock = TestClock("2026-12-10T11:00:00Z")
        let api = EvCalendarCoordinatorAPIStub(forecast: made(ended))
        let coordinator = makeCoordinator(api, clock: clock)
        await coordinator.evCalendar.refreshForecast()
        #expect(!coordinator.evCalendar.forecast.refreshFailed)
    }
}
